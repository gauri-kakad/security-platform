const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { computeTrust, behaviourDeviation } = require('../src/intelligence/scoring');
const { detect } = require('../src/intelligence/detection');
const { correlate } = require('../src/intelligence/correlation');
const { csv } = require('../src/utils/http');

let app, org;
before(async () => { app = await startApp('security'); org = await app.makeOrg('company', 2); });
after(() => app.close());

const now = Date.now();
const ev = (category, severity, ago = 0) => ({ category, severity, ts: now - ago, eventId: `${category}${ago}` });

test('trust scoring: explainable, mild for one harmless event, decays, capped while unresolved', () => {
  const clean = computeTrust({ now });
  assert.equal(clean.trust, 100);
  const one = computeTrust({ events: [ev('auth.login_failure', 'low')], now });
  assert.ok(one.trust > 95 && one.level === 'Normal');
  const many = computeTrust({ events: Array.from({ length: 12 }, (_, i) => ev('auth.login_failure', 'low', i)), now });
  assert.ok(many.trust < one.trust);
  assert.ok(Math.abs(100 - many.risk - many.uncapped) < 1e-9);
  assert.ok(Math.abs(Object.values(many.contributions).reduce((a, b) => a + b) - many.risk) < 1e-9);
  const later = computeTrust({ events: Array.from({ length: 12 }, () => ev('auth.login_failure', 'low')), now: now + 30 * 86400e3 });
  assert.ok(later.trust > 99);
  assert.equal(computeTrust({ events: [], now, unresolved: 'high' }).trust, 59);
  assert.equal(computeTrust({ events: [{ ...ev('access.restricted_resource', 'critical'), disposition: 'false_positive' }], now }).trust, 100);
  assert.equal(computeTrust({ weights: { B: 2, S: 2, A: 2, I: 2 }, now }).weights.B, 0.25);
});

test('behaviour anomaly: needs a baseline, flags a large deviation only', () => {
  const history = Array.from({ length: 20 }, (_, i) => ({ requests: 10 + (i % 4), logins: 0, connects: 1, denied: 0 }));
  assert.equal(behaviourDeviation(history.slice(0, 2), { requests: 999 }).sufficient, false);
  assert.equal(behaviourDeviation(history, { requests: 13 }).score, 0);
  assert.equal(behaviourDeviation(history, { requests: 300 }).score, 100);
});

test('detection rules: sequence detected, benign typos ignored', () => {
  assert.equal(detect([ev('auth.login_failure', 'low', 3000), ev('auth.login_failure', 'low', 2000), ev('auth.login_success', 'informational', 1000)], { now }).length, 0);
  const seq = [...[9, 8, 7, 6, 5].map(i => ev('auth.login_failure', 'low', i * 1000)), ev('auth.login_success', 'informational', 4000), ev('access.restricted_resource', 'medium', 1000)];
  const ids = detect(seq, { now }).map(m => m.ruleId);
  for (const id of ['BRUTE_FORCE', 'SUCCESS_AFTER_FAILURES', 'RESTRICTED_ACCESS', 'COMPROMISE_SEQUENCE']) assert.ok(ids.includes(id), id);
});

test('correlation groups related alerts, explains why, and leaves unrelated ones apart', () => {
  const at = new Date(now);
  const { groups, links } = correlate([
    { userId: 'a', ipHash: '1', ruleId: 'X', detectedAt: at },
    { userId: 'a', ipHash: '2', ruleId: 'Y', detectedAt: at },
    { userId: 'b', ipHash: '9', ruleId: 'Z', detectedAt: at },
    { userId: 'a', ruleId: 'X', detectedAt: new Date(now - 5 * 3600e3) },
  ]);
  assert.deepEqual(groups.map(g => g.length).sort(), [1, 1, 2]);
  assert.ok(links[0].reasons.includes('same account'));
});

test('CSV export neutralises spreadsheet formulas', () => {
  assert.equal(csv(['a'], [['=HYPERLINK("x")']]).split('\n')[1], '"\'=HYPERLINK(""x"")"');
});

test('real sign-ins feed detection, incidents, response actions and trust recovery', async () => {
  const victim = org.people[0];
  for (let i = 0; i < 5; i++) await app.api('POST', '/auth/login', { headers: { 'X-Device-Key': victim.device }, body: { email: victim.email, password: 'wrong' } });
  const ok = await app.api('POST', '/auth/login', { headers: { 'X-Device-Key': victim.device }, body: { email: victim.email, password: 'secret123' } });
  assert.equal(ok.status, 200);
  victim.token = ok.body.token;

  const as = org.admin;
  const list = (await app.api('GET', '/security/incidents', { as })).body.incidents;
  assert.equal(list.length, 1, 'related alerts are grouped into one incident');
  const id = list[0].id;
  let d = (await app.api('GET', `/security/incidents/${id}`, { as })).body;
  assert.ok(d.alerts.some(a => a.ruleId === 'SUCCESS_AFTER_FAILURES') && d.events.length >= 6 && d.incident.correlations.length >= 1);
  const deviceId = d.incident.deviceIds[0]._id;
  const trust = async () => (await app.api('GET', `/security/devices/${deviceId}`, { as })).body.device.trust;
  assert.ok((await trust()) <= 59);

  // permissions and mandatory reason
  assert.equal((await app.api('GET', '/security/incidents', { as: victim })).status, 403);
  assert.equal((await app.api('POST', '/security/actions', { as: victim, body: { type: 'suspend_account', userId: as.id, reason: 'because' } })).status, 403);
  assert.equal((await app.api('POST', '/security/actions', { as, body: { type: 'require_reauth', userId: victim.id } })).status, 400);
  assert.equal((await app.api('POST', '/security/actions', { as, body: { type: 'suspend_account', userId: as.id, reason: 'self suspend' } })).status, 400);

  await app.api('POST', '/security/actions', { as, body: { type: 'require_reauth', userId: victim.id, incidentId: id, reason: 'unusual sign-in' } });
  const s = (await app.api('POST', '/sessions', { as: org.creator, body: { class: 'T', subject: 'S' } })).body.session;
  assert.equal((await app.api('POST', '/sessions/join', { as: victim, body: { code: s.joinCode } })).body.code, 'REAUTH_REQUIRED');
  assert.equal((await app.api('POST', '/auth/reauth', { as: victim, body: { password: 'secret123' } })).status, 200);
  assert.equal((await app.api('POST', '/sessions/join', { as: victim, body: { code: s.joinCode } })).status, 201);
  assert.ok((await trust()) <= 59, 're-authentication alone does not clear an unresolved high alert');

  await app.api('POST', '/security/actions', { as, body: { type: 'revoke_session', userId: victim.id, incidentId: id, reason: 'sign out everywhere' } });
  assert.equal((await app.api('GET', '/auth/me', { as: victim })).status, 401);

  await app.api('POST', '/security/actions', { as, body: { type: 'suspend_account', userId: victim.id, incidentId: id, reason: 'pending review' } });
  const again = await app.api('POST', '/auth/login', { body: { email: victim.email, password: 'secret123' } });
  victim.token = again.body.token;
  assert.equal((await app.api('GET', '/sessions/mine', { as: victim })).status, 403);
  await app.api('POST', '/security/actions', { as, body: { type: 'restore_access', userId: victim.id, incidentId: id, reason: 'review complete' } });
  assert.equal((await app.api('GET', '/sessions/mine', { as: victim })).status, 200);

  assert.equal((await app.api('PATCH', `/security/incidents/${id}`, { as, body: { status: 'Resolved' } })).status, 400, 'resolution required');
  await app.api('PATCH', `/security/incidents/${id}`, { as, body: { status: 'Under Investigation', note: 'checking', assigneeId: as.id } });
  await app.api('PATCH', `/security/incidents/${id}`, { as, body: { status: 'Resolved', resolution: 'owner confirmed' } });
  d = (await app.api('GET', `/security/incidents/${id}`, { as })).body;
  assert.equal(d.incident.status, 'Resolved');
  assert.ok(d.actions.length === 4 && d.incident.notes.length === 1 && d.incident.timeline.length > 5);
  assert.ok((await trust()) > 59, 'trust recovers after remediation');
});

test('simulator uses the real pipeline, is labelled, isolated by organization and resettable', async () => {
  const as = org.admin;
  for (const scenario of ['failed_logins', 'suspicious_api', 'request_burst', 'reused_token', 'expired_token', 'unusual_device', 'compromise_sequence', 'correlated']) {
    const r = await app.api('POST', '/security/simulate', { as, body: { scenario } });
    assert.equal(r.status, 201, `${scenario}: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.eventsRecorded > 0 && r.body.synthetic, scenario);
    if (scenario === 'reused_token') assert.equal(r.body.detail.replayResponse, 'TOKEN_REUSED');
    if (scenario === 'expired_token') assert.deepEqual(r.body.detail.responses, ['EXPIRED', 'EXPIRED', 'EXPIRED']);
  }
  const sim = (await app.api('GET', '/security/alerts?data=simulated&limit=100', { as })).body.alerts;
  assert.ok(sim.length >= 5 && sim.every(a => a.synthetic));
  assert.ok((await app.api('GET', '/security/relationships', { as })).body.edges.length >= 1);
  const other = await app.makeOrg('college', 0);
  assert.equal((await app.api('GET', '/security/events?data=simulated', { as: other.admin })).body.total, 0);
  assert.equal((await app.api('POST', '/security/reset-demo', { as, body: {} })).status, 400);
  assert.equal((await app.api('POST', '/security/reset-demo', { as, body: { confirm: 'RESET' } })).status, 200);
  assert.equal((await app.api('GET', '/security/events?data=simulated', { as })).body.total, 0);
});

test('integration ingest requires a key and stays inside its organization', async () => {
  const as = org.admin;
  const made = (await app.api('POST', '/orgs/integrations', { as, body: { name: 'syslog', kind: 'server-logs' } })).body;
  const body = { events: [{ category: 'access.restricted_resource', severity: 'high', userEmail: org.people[1].email, resource: 'vpn' }, { category: 'nonsense', severity: 'low' }] };
  assert.equal((await app.api('POST', '/integrations/events', { body })).status, 401);
  const r = await app.api('POST', '/integrations/events', { body, headers: { 'X-Integration-Key': made.apiKey } });
  assert.deepEqual([r.body.accepted, r.body.rejected.length], [1, 1]);
  const evs = (await app.api('GET', '/security/events?q=vpn', { as })).body.events;
  assert.equal(evs[0].source, 'integration:syslog');
});

test('overview, reports and privacy respond for each role', async () => {
  for (const who of [org.admin, org.creator, org.people[1]]) assert.equal((await app.api('GET', '/reports/overview', { as: who })).status, 200);
  assert.equal((await app.api('GET', '/reports/security', { as: org.admin })).status, 200);
  assert.match((await app.api('GET', '/reports/security?format=csv', { as: org.admin })).body, /Number,Title/);
  assert.equal((await app.api('GET', '/me/privacy', { as: org.people[1] })).status, 200);
});

test('all six research experiments execute, persist and export', { timeout: 240000 }, async () => {
  const as = org.admin;
  const small = { signal: { trials: 3, frames: 60 }, replay: { repetitions: 2 }, anomaly: { cases: 60 }, correlation: {}, recovery: {}, threat: { repetitions: 1 } };
  assert.equal((await app.api('POST', '/research/replay/run', { as: org.people[1], body: {} })).status, 403);
  for (const [id, config] of Object.entries(small)) {
    const { runId } = (await app.api('POST', `/research/${id}/run`, { as, body: { config } })).body;
    let run;
    for (let i = 0; i < 400; i++) {
      run = (await app.api('GET', `/research/runs/${runId}`, { as })).body.run;
      if (run.status !== 'running') break;
      await new Promise(r => setTimeout(r, 300));
    }
    assert.equal(run.status, 'complete', `${id}: ${run.error}`);
    assert.ok(run.results.tables[0].rows.length > 0 && run.results.notes.length > 0);
    if (id === 'replay') assert.ok(run.results.tables[0].rows.every(r => r[3] === r[4]));
    assert.equal((await app.api('GET', `/research/runs/${runId}/export?format=csv`, { as })).status, 200);
  }
  assert.equal(await require('../src/models/platform').Organization.countDocuments({ name: 'Research sandbox' }), 0);
});
