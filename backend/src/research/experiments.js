/** Six experiments. Every number they report is computed during the run. */
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const { listen, rng, FRAME_MS } = require('./signalSim');
const { computeTrust, behaviourDeviation } = require('../intelligence/scoring');
const { detect } = require('../intelligence/detection');
const { correlate } = require('../intelligence/correlation');

const r3 = v => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const pct = (n, d) => (d ? r3(n / d) : null);
const breathe = () => new Promise(setImmediate);
const scores = (tp, fp, fn, tn) => {
  const precision = pct(tp, tp + fp);
  const recall = pct(tp, tp + fn);
  return { tp, fp, fn, tn, precision, recall, f1: precision && recall ? r3(2 * precision * recall / (precision + recall)) : 0, fpr: pct(fp, fp + tn) };
};
const table = (title, columns, rows) => ({ title, columns, rows });

// ---------- 1. Signal reliability ----------
async function signal(c) {
  const levels = [-10, -20, -30, -40];
  const methods = ['Existing FFT detector', 'Existing + quality gate', 'Gate + retransmission'];
  const stats = {};
  const classes = ['present', 'wrong frequency', 'no signal'];
  for (const snr of levels) {
    for (const cls of classes) {
      const s = (stats[`${snr}|${cls}`] = methods.map(() => ({ accepted: 0, ms: [], dev: [] })));
      for (let t = 0; t < c.trials; t++) {
        const seed = c.seed * 1000 + t * 37 + levels.indexOf(snr) * 7919 + classes.indexOf(cls) * 104729;
        const r = rng(seed);
        const expectedHz = 18800 + Math.floor(r() * 2200);
        const offset = (1000 + r() * 800) * (expectedHz > 20000 ? -1 : 1);
        const toneHz = cls === 'present' ? expectedHz : cls === 'wrong frequency' ? expectedHz + offset : 0;
        const attempt = n => listen({ toneHz, expectedHz, snrDb: snr, frames: c.frames, gateDb: c.gateDb, seed: seed + n * 15485863 });
        const first = await attempt(0);
        const record = (m, hit, ms) => {
          if (!hit) return;
          s[m].accepted++; s[m].ms.push(ms);
          if (cls === 'present') s[m].dev.push(Math.abs(hit.frequency - expectedHz));
        };
        record(0, first.baseline, first.baseline?.frame * FRAME_MS);
        record(1, first.gated, first.gated?.frame * FRAME_MS);
        let hit = first.gated;
        let framesUsed = hit ? hit.frame : first.framesRun;
        for (let n = 1; !hit && n <= c.retries; n++) {
          const again = await attempt(n);
          hit = again.gated;
          framesUsed += hit ? hit.frame : again.framesRun;
        }
        record(2, hit, framesUsed * FRAME_MS);
        await breathe();
      }
    }
  }
  const rows = [];
  for (const snr of levels) {
    methods.forEach((name, m) => {
      const p = stats[`${snr}|present`][m];
      rows.push([snr, name, pct(p.accepted, c.trials), pct(c.trials - p.accepted, c.trials),
        pct(stats[`${snr}|wrong frequency`][m].accepted, c.trials), pct(stats[`${snr}|no signal`][m].accepted, c.trials),
        r3(mean(p.ms)), r3(mean(p.dev))]);
    });
  }
  const chart = (title, col) => ({ title, type: 'bar', labels: levels.map(l => `${l} dB`), series: methods.map(n => ({ name: n, data: levels.map(l => rows.find(r => r[0] === l && r[1] === n)[col]) })) });
  const avg = (name, col) => r3(mean(rows.filter(r => r[1] === name).map(r => r[col])));
  return {
    headline: `Mean false acceptance with no signal: existing detector ${avg(methods[0], 5)}, with quality gate ${avg(methods[1], 5)} (simulation)`,
    tables: [table(`Rates over ${c.trials} trials per condition`, ['SNR (dB)', 'Method', 'Detection success', 'False rejection', 'False accept: wrong frequency', 'False accept: no signal', 'Mean time (ms, simulated)', 'Mean deviation (Hz)'], rows)],
    charts: [chart('Detection success by noise level', 2), chart('False acceptance when no signal is transmitted', 5)],
    notes: [
      'The detector is the original useUltrasonic.js, executed unchanged against a software model of the Web Audio analyser.',
      `A trial listens for at most ${c.frames} frames (about ${r3(c.frames * FRAME_MS / 1000)} s). The real page listens for up to 180 s, which gives noise far more chances to be accepted.`,
      'SNR is the broadband ratio of tone power to white-noise power. Real rooms, speakers and phone microphones behave differently.',
      'The quality gate and retransmission are advisory analysis; they do not change what the attendance server accepts.',
      'The default gate of 15 dB was chosen using this same simulator (checked on a second seed). A strict gate also rejects weak genuine signals; change it and re-run to see the trade-off.',
    ],
  };
}

// ---------- 2. Replay prevention (real service, temporary organization) ----------
async function replay(c, { sandbox }) {
  const attendance = require('../services/attendance');
  const participants = require('../services/participants');
  const sessions = require('../services/sessions');
  const { Challenge } = require('../models/platform');
  const rows = [];
  await sandbox(async ({ org, admin, member }) => {
    const live = async () => {
      const s = await sessions.create({ org, creator: admin, body: { class: 'Sandbox', subject: 'Replay', durationMinutes: 10 } });
      Object.assign(s, { state: 'live', isActive: true, startedAt: new Date(), expiresAt: new Date(Date.now() + 120e3) });
      return s.save();
    };
    for (let i = 0; i < c.repetitions; i++) {
      const { user } = await member();
      const a = await live();
      const b = await live();
      await participants.enroll(a, user._id);
      await participants.enroll(b, user._id);
      const challenge = async s => (await attendance.issueChallenge({ user, sessionId: s.sessionId })).body.nonce;
      const good = (s, nonce, extra) => ({ sessionId: s.sessionId, nonce, detectedFrequency: s.tokenFrequency, selectedOptionId: s.pattern.correctId, ...extra });
      const check = async (name, expected, body) => {
        const t = performance.now();
        const res = await attendance.verify({ user, body });
        rows.push({ name, expected, actual: res.body.code || 'ACCEPTED', ms: performance.now() - t });
      };
      const expired = await challenge(a);
      await Challenge.updateOne({ nonce: expired }, { expiresAt: new Date(Date.now() - 1000) });
      await check('Expired token', 'EXPIRED', good(a, expired));
      const used = await challenge(a);
      await attendance.verify({ user, body: good(a, used, { selectedOptionId: 'none' }) });
      await check('Reused token', 'TOKEN_REUSED', good(a, used));
      await check('Invalid session', 'INVALID_SESSION', good(a, await challenge(a), { sessionId: crypto.randomUUID() }));
      await check('Cross-session response', 'CROSS_SESSION', good(b, await challenge(a)));
      const valid = await challenge(a);
      await check('Valid token', 'ACCEPTED', good(a, valid));
      await check('Duplicate response', 'DUPLICATE', good(a, valid));
    }
  });
  const names = [...new Set(rows.map(r => r.name))];
  const summary = names.map(n => {
    const set = rows.filter(r => r.name === n);
    return [n, set[0].expected, [...new Set(set.map(r => r.actual))].join(', '), set.filter(r => r.actual === r.expected).length, set.length, r3(mean(set.map(r => r.ms)))];
  });
  const correct = rows.filter(r => r.actual === r.expected).length;
  return {
    headline: `${correct} of ${rows.length} submissions produced the expected outcome`,
    tables: [table('Outcome by case', ['Case', 'Expected', 'Observed', 'Correct', 'Runs', 'Mean processing (ms)'], summary)],
    charts: [{ title: 'Mean processing time (ms)', type: 'bar', labels: names, series: [{ name: 'ms', data: summary.map(r => r[5]) }] }],
    notes: ['Calls the same verification function the HTTP API uses, against the database, inside a temporary organization that is deleted afterwards.', 'Processing time excludes network latency.', 'Replay protection does not prove acoustic presence: a participant who knows the frequency can still report it.'],
  };
}

// ---------- 3. Behavioural anomaly detection ----------
const NOW = Date.UTC(2026, 0, 15, 12);
function makeCase(r, kind) {
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const history = Array.from({ length: 24 }, () => ({ requests: int(5, 25), denied: r() < 0.05 ? 1 : 0, logins: r() < 0.15 ? 1 : 0, connects: int(0, 2) }));
  const current = { requests: int(5, 25), denied: 0, logins: 0, connects: int(0, 2) };
  const events = [];
  let clock = NOW - 10 * 60e3;
  const add = (category, severity, n = 1) => { for (let i = 0; i < n; i++) events.push({ category, severity, ts: (clock += 5000), eventId: `${events.length}` }); };
  if (kind === 'normal') {
    if (r() < 0.25) add('auth.login_failure', 'low', int(1, 2));
    if (r() < 0.08) add('auth.login_failure', 'low', int(2, 3)); // forgetful but legitimate
    add('auth.login_success', 'informational');
    if (r() < 0.12) add('access.denied', 'low', int(1, 2));
    if (r() < 0.1) current.requests = int(40, 90); // legitimate heavy use
    if (r() < 0.05) add('session.token_expired', 'low', int(1, 3));
    if (r() < 0.05) add('session.duplicate_response', 'low');
  } else if (kind === 'password guessing') {
    add('auth.login_failure', 'low', int(4, 12)); current.logins = int(2, 8);
  } else if (kind === 'account takeover') {
    add('auth.login_failure', 'low', int(3, 6)); add('auth.login_success', 'informational'); add('access.restricted_resource', 'medium', int(1, 3));
  } else if (kind === 'token replay') {
    add('session.token_reuse', 'medium', int(1, 4));
  } else if (kind === 'API abuse') {
    current.requests = int(120, 700); add('api.request_burst', 'medium', int(0, 2)); add('access.denied', 'low', int(0, 3));
  } else if (kind === 'slow probing') {
    add('access.denied', 'low', int(2, 4)); current.denied = int(1, 3);
  }
  const baseline = behaviourDeviation(history, current);
  if (baseline.maxZ >= 3) add('api.behaviour_deviation', 'low');
  return { kind, attack: kind !== 'normal', events, baseline };
}
const dataset = (seed, n) => {
  const r = rng(seed);
  const kinds = ['password guessing', 'account takeover', 'token replay', 'API abuse', 'slow probing'];
  return Array.from({ length: n }, (_, i) => makeCase(r, i % 2 === 0 ? 'normal' : kinds[(i >> 1) % kinds.length]));
};
const trustOf = (x, events, weights) => computeTrust({ events, baseline: x.baseline, weights, now: NOW }).trust;
const evaluate = (cases, flag) => {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const x of cases) {
    const hit = flag(x, x.events);
    if (x.attack) hit ? tp++ : fn++; else hit ? fp++ : tn++;
  }
  return scores(tp, fp, fn, tn);
};

async function anomaly(c) {
  const train = dataset(c.seed, c.cases);
  const test = dataset(c.seed + 1, c.cases);
  const equal = { B: 0.25, S: 0.25, A: 0.25, I: 0.25 };
  let best = null;
  for (let b = 1; b <= 7; b++) for (let s = 1; s <= 8 - b; s++) for (let a = 1; a <= 9 - b - s; a++) {
    const weights = { B: b / 10, S: s / 10, A: a / 10, I: (10 - b - s - a) / 10 };
    const values = train.map(x => ({ attack: x.attack, trust: trustOf(x, x.events, weights) }));
    for (let threshold = 80; threshold <= 98; threshold += 2) {
      let tp = 0, fp = 0, fn = 0;
      for (const v of values) { const hit = v.trust < threshold; if (hit && v.attack) tp++; else if (hit) fp++; else if (v.attack) fn++; }
      const f1 = tp ? 2 * tp / (2 * tp + fp + fn) : 0;
      if (!best || f1 > best.f1) best = { f1, weights, threshold };
    }
    await breathe();
  }
  const methods = [
    ['Baseline deviation only (z >= 3)', x => x.baseline.maxZ >= 3],
    ['Individual rules (any rule fires)', (x, ev) => detect(ev, { now: NOW }).length > 0],
    [`Combined trust, equal weights (< ${c.threshold})`, (x, ev) => trustOf(x, ev, equal) < c.threshold],
    [`Combined trust, calibrated (< ${best.threshold})`, (x, ev) => trustOf(x, ev, best.weights) < best.threshold],
  ];
  const rows = [];
  const kinds = [...new Set(test.map(x => x.kind))];
  const byKind = [];
  for (const [name, flag] of methods) {
    const s = evaluate(test, flag);
    const seen = [];
    const t = performance.now();
    for (const x of test.filter(y => y.attack)) {
      // Replay events one at a time to find how many were needed before the first flag.
      for (let i = 1; i <= x.events.length; i++) if (flag(x, x.events.slice(0, i))) { seen.push(i); break; }
    }
    rows.push([name, s.precision, s.recall, s.f1, s.fpr, r3(mean(seen)), r3((performance.now() - t) / test.length)]);
    byKind.push({ name, data: kinds.map(k => { const set = test.filter(x => x.kind === k); return pct(set.filter(x => flag(x, x.events)).length, set.length); }) });
  }
  return {
    headline: `Held-out F1: equal weights ${rows[2][3]}, calibrated weights ${rows[3][3]}, individual rules ${rows[1][3]} (synthetic data)`,
    tables: [
      table(`Held-out set of ${test.length} synthetic device cases`, ['Method', 'Precision', 'Recall', 'F1', 'False-positive rate', 'Events until detection', 'Replay compute (ms/case)'], rows),
      table('Weights chosen on the training set', ['B', 'S', 'A', 'I', 'Alert threshold', 'Training F1'], [[best.weights.B, best.weights.S, best.weights.A, best.weights.I, best.threshold, r3(best.f1)]]),
    ],
    charts: [{ title: 'Share of cases flagged, by behaviour type', type: 'bar', labels: kinds, series: byKind }],
    calibration: { weights: best.weights, threshold: best.threshold },
    notes: ['All cases are synthetic and generated by this program; the results describe the generator as much as the detector.', 'Weights were searched on one seed and reported on another. They are not validated on real users.', 'For the "normal" row of the chart, lower is better.'],
  };
}

// ---------- 4. Cross-device correlation ----------
async function correlation(c) {
  const r = rng(c.seed);
  const int = n => Math.floor(r() * n);
  const alerts = [];
  const add = a => alerts.push(a);
  const at = min => new Date(NOW + min * 60e3);
  for (let g = 0; g < c.campaigns; g++) {
    const start = int(600);
    const style = g % 3;
    const size = 2 + int(3);
    for (let i = 0; i < size; i++) {
      const base = { truth: `campaign-${g}`, detectedAt: at(start + int(15)), ruleId: ['BRUTE_FORCE', 'RESTRICTED_ACCESS', 'TOKEN_REPLAY'][int(3)] };
      if (style === 0) add({ ...base, userId: `u-c${g}`, deviceId: `d-c${g}-${i}`, ipHash: `ip-${int(1000)}` });           // one account, several devices
      if (style === 1) add({ ...base, userId: `u-c${g}-${i}`, deviceId: `d-c${g}-${i}`, ipHash: `ip-c${g}`, resource: `/restricted/${g}` }); // many accounts, one source and target
      if (style === 2) add({ ...base, userId: `u-c${g}-${i}`, deviceId: `d-c${g}-${i}`, ipHash: `ip-${int(1000)}`, ruleId: 'TOKEN_REPLAY' }); // distributed, little shared (hard)
    }
  }
  for (let i = 0; i < c.noise; i++) {
    const sharedNetwork = r() < 0.35; // a classroom or office behind one address
    add({ truth: `noise-${i}`, userId: `u-n${i}`, deviceId: `d-n${i}`, ipHash: sharedNetwork ? 'ip-campus' : `ip-n${i}`, ruleId: ['BRUTE_FORCE', 'REQUEST_BURST', 'EXPIRED_TOKENS'][int(3)], detectedAt: at(int(600)) });
  }
  const rows = [];
  for (const threshold of [2, 3, 4, 5]) {
    const t = performance.now();
    const { groups } = correlate(alerts, { threshold });
    const ms = performance.now() - t;
    const group = new Map();
    groups.forEach((g, i) => g.forEach(j => group.set(j, i)));
    let tp = 0, fp = 0, fn = 0, tn = 0;
    for (let i = 0; i < alerts.length; i++) for (let j = i + 1; j < alerts.length; j++) {
      const truth = alerts[i].truth === alerts[j].truth;
      const found = group.get(i) === group.get(j);
      if (truth) found ? tp++ : fn++; else found ? fp++ : tn++;
    }
    const s = scores(tp, fp, fn, tn);
    rows.push([threshold, s.precision, s.recall, s.f1, tp, fp, fn, r3(ms)]);
    await breathe();
  }
  return {
    headline: `At the live threshold (3): pair precision ${rows[1][1]}, recall ${rows[1][2]} (synthetic data)`,
    tables: [table(`${alerts.length} synthetic alerts, ${c.campaigns} related groups, ${c.noise} unrelated`, ['Link threshold', 'Precision', 'Recall', 'F1', 'Correct pairs', 'Incorrect pairs', 'Missed pairs', 'Processing (ms)'], rows)],
    charts: [{ title: 'Precision and recall by link threshold', type: 'line', labels: rows.map(x => x[0]), series: [{ name: 'Precision', data: rows.map(x => x[1]) }, { name: 'Recall', data: rows.map(x => x[2]) }] }],
    notes: ['Ground truth is defined by the generator. One third of related groups share almost nothing, so some misses are expected.', 'Union-find grouping is transitive: one wrong link can merge two groups.', 'A correlation is a lead for investigation, not proof of a coordinated attack.'],
  };
}

// ---------- 5. Trust degradation and recovery ----------
async function recovery(c) {
  const H = 3600e3;
  const events = [];
  const push = (h, category, severity, n) => { for (let i = 0; i < n; i++) events.push({ category, severity, ts: NOW + h * H + i * 1000 }); };
  push(1, 'auth.login_failure', 'low', 6);
  push(2, 'session.token_reuse', 'medium', 2);
  push(3, 'access.restricted_resource', 'medium', 3);
  const steps = [[0, 'Normal use'], [1.1, 'Repeated sign-in failures'], [2.1, 'Replayed tokens'], [3.1, 'Restricted access; high alert opens'], [24, 'One day later'], [168, 'One week later'], [169, 'Re-authentication succeeds'], [170, 'Incident resolved by administrator'], [240, 'Three days after resolution']];
  const series = steps.map(([h, label]) => {
    const resolved = h >= 170;
    const args = { events: events.map(e => ({ ...e, disposition: resolved ? 'resolved' : undefined })), now: NOW + h * H, halfLifeHours: c.halfLifeHours, reauthAt: h >= 169 ? NOW + 169 * H : null };
    const full = computeTrust({ ...args, unresolved: h >= 3 && !resolved ? 'high' : null });
    const decayOnly = computeTrust({ events, now: NOW + h * H, halfLifeHours: c.halfLifeHours });
    return { h, label, full, decayOnly };
  });
  return {
    headline: `After one week without remediation trust stays at ${series[5].full.trust}; time decay alone would give ${series[5].decayOnly.trust}`,
    tables: [table('Scripted timeline', ['Hour', 'Step', 'Trust', 'Level', 'B', 'S', 'A', 'I', 'Cap', 'Decay only (no cap)'],
      series.map(s => [s.h, s.label, s.full.trust, s.full.level, r3(s.full.components.B), r3(s.full.components.S), r3(s.full.components.A), r3(s.full.components.I), s.full.cap, s.decayOnly.trust]))],
    charts: [{ title: 'Trust over the scripted timeline', type: 'line', labels: series.map(s => `${s.h} h`), series: [{ name: 'Platform model', data: series.map(s => s.full.trust) }, { name: 'Time decay only', data: series.map(s => s.decayOnly.trust) }] }],
    notes: ['A scripted sequence run through the live scoring function; it demonstrates behaviour and does not measure accuracy.'],
  };
}

// ---------- 6. Enterprise threat detection (real pipeline, temporary organization) ----------
async function threat(c, { sandbox }) {
  const events = require('../services/events');
  const response = require('../services/response');
  const { Alert, DeviceProfile, Incident } = require('../models/platform');
  const f = n => Array(n).fill(['auth.login_failure', 'low']);
  const scenarios = [
    ['Failed sign-in sequence', f(6), ['BRUTE_FORCE']],
    ['Unauthorized API access', Array(6).fill(['access.denied', 'low']), ['AUTHZ_FAILURES']],
    ['Abnormal request burst', [['api.request_burst', 'medium']], ['REQUEST_BURST']],
    ['Session token reuse', [['session.token_reuse', 'medium']], ['TOKEN_REPLAY']],
    ['Restricted resource attempt', [['access.restricted_resource', 'medium']], ['RESTRICTED_ACCESS']],
    ['Correlated suspicious activity', [...f(5), ['auth.login_success', 'informational'], ['access.restricted_resource', 'medium']], ['BRUTE_FORCE', 'SUCCESS_AFTER_FAILURES', 'COMPROMISE_SEQUENCE']],
    ['Benign: two mistyped passwords', [...f(2), ['auth.login_success', 'informational']], []],
    ['Benign: one denied request', [['access.denied', 'low']], []],
    ['Benign: one double submission', [['session.duplicate_response', 'low']], []],
    ['Slow guessing, below threshold', f(4), []],
  ];
  const rows = [];
  await sandbox(async ({ org, admin, member }) => {
    for (let rep = 0; rep < c.repetitions; rep++) {
      for (const [name, seq, expected] of scenarios) {
        const { user, device } = await member();
        const t = performance.now();
        let firstAlert = null;
        for (const [category, severity] of seq) {
          const out = await events.recordEvent({ orgId: org._id, userId: user._id, deviceId: device._id, category, severity, resource: category.startsWith('access') ? 'sandbox/restricted' : 'sandbox', metadata: {}, synthetic: true, source: 'simulator' });
          if (out.alerts.length && firstAlert === null) firstAlert = performance.now() - t;
        }
        const fired = (await Alert.find({ orgId: org._id, userId: user._id }).lean()).map(a => a.ruleId);
        let responseMs = null;
        if (fired.length) {
          const s = performance.now();
          await response.perform({ orgId: org._id, actor: admin, actorRole: 'admin', body: { type: 'require_reauth', userId: String(user._id), reason: 'sandbox response test' } });
          if ((await DeviceProfile.findById(device._id)).reauthRequired) responseMs = performance.now() - s;
        }
        rows.push({ name, expected, fired, firstAlert, responseMs, incidents: await Incident.countDocuments({ orgId: org._id, userIds: user._id }), ok: expected.every(e => fired.includes(e)) && (expected.length > 0 || fired.length === 0) });
      }
    }
  });
  const summary = scenarios.map(([name, , expected]) => {
    const set = rows.filter(x => x.name === name);
    return [name, expected.join(', ') || 'none', [...new Set(set.flatMap(x => x.fired))].join(', ') || 'none', set.filter(x => x.ok).length, set.length,
      r3(mean(set.map(x => x.firstAlert).filter(v => v !== null))), r3(mean(set.map(x => x.responseMs).filter(v => v !== null))), r3(mean(set.map(x => x.incidents)))];
  });
  const hostile = rows.filter(x => x.expected.length);
  const benign = rows.filter(x => !x.expected.length);
  return {
    headline: `${hostile.filter(x => x.ok).length}/${hostile.length} hostile runs raised the expected rules; ${benign.filter(x => x.fired.length).length}/${benign.length} quiet runs raised an alert`,
    tables: [table('Scenario outcomes', ['Scenario', 'Expected rules', 'Raised rules', 'As expected', 'Runs', 'First event to first alert (ms)', 'Response action (ms)', 'Incidents per run'], summary)],
    charts: [{ title: 'First event to first alert (ms)', type: 'bar', labels: summary.filter(x => x[5] !== null).map(x => x[0]), series: [{ name: 'ms', data: summary.filter(x => x[5] !== null).map(x => x[5]) }] }],
    notes: ['Events go through the same ingestion, rule, alert, correlation and response code as live traffic, inside a temporary organization.', 'The scenarios were written to match the rules, so this is a functional test of the pipeline, not a measure of real-world detection accuracy.', 'The 4-failure case is deliberately missed: it is below the brute-force threshold of 5.'],
  };
}

const num = (key, label, def, min, max) => ({ key, label, default: def, min, max });
const EXPERIMENTS = {
  signal: { run: signal, title: 'Ultrasonic signal reliability', evidence: 'Software simulation', objective: 'Measure how the existing FFT detector behaves under noise, and whether advisory quality analysis and retransmission change that.', method: 'The original detector code processes synthesized tones with white noise at four signal-to-noise ratios, for matching, non-matching and absent transmissions.', config: [num('trials', 'Trials per condition', 8, 3, 40), num('frames', 'Frames per attempt', 90, 40, 300), num('gateDb', 'Quality gate (dB above band median)', 15, 6, 40), num('retries', 'Retransmissions allowed', 2, 0, 4), num('seed', 'Random seed', 7, 1, 100000)] },
  replay: { run: replay, title: 'Replay prevention', evidence: 'Automated software test', objective: 'Confirm that valid submissions are accepted and replayed, expired, duplicated or misdirected ones are rejected.', method: 'Six cases are submitted to the real verification service and database.', config: [num('repetitions', 'Repetitions', 5, 1, 25)] },
  anomaly: { run: anomaly, title: 'Behavioural anomaly detection', evidence: 'Software simulation (synthetic data)', objective: 'Compare a baseline-only detector, individual rules and the combined trust score.', method: 'Labelled synthetic cases; weights searched on a training seed and evaluated on a held-out seed.', config: [num('cases', 'Cases per set', 200, 40, 1000), num('threshold', 'Equal-weight alert threshold', 90, 50, 99), num('seed', 'Random seed', 11, 1, 100000)] },
  correlation: { run: correlation, title: 'Cross-device correlation', evidence: 'Software simulation (synthetic data)', objective: 'Check that related alerts are grouped and unrelated ones are not.', method: 'Synthetic alerts with known grouping run through the live correlation function; pairwise scoring.', config: [num('campaigns', 'Related groups', 12, 3, 60), num('noise', 'Unrelated alerts', 40, 0, 200), num('seed', 'Random seed', 5, 1, 100000)] },
  recovery: { run: recovery, title: 'Trust degradation and recovery', evidence: 'Software simulation (scripted)', objective: 'Show how trust falls with evidence and recovers after verification and remediation.', method: 'A scripted event timeline scored by the live model.', config: [num('halfLifeHours', 'Evidence half-life (hours)', 24, 1, 720)] },
  threat: { run: threat, title: 'Enterprise threat detection', evidence: 'Automated software test', objective: 'Verify detection and response through the full pipeline, including quiet scenarios.', method: 'Ten scripted scenarios run through the database-backed pipeline.', config: [num('repetitions', 'Repetitions', 2, 1, 10)] },
};

module.exports = { EXPERIMENTS };
