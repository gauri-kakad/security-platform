const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startApp, wait } = require('./helpers');

let app, college, company, session;
before(async () => {
  app = await startApp('platform');
  college = await app.makeOrg('college', 3);
  company = await app.makeOrg('company', 1);
});
after(() => app.close());

const detail = async (as, id) => (await app.api('GET', `/sessions/${id}`, { as })).body;
const challenge = async (as, sessionId) => (await app.api('POST', '/attendance/challenge', { as, body: { sessionId } })).body.nonce;
const verify = (as, body) => app.api('POST', '/attendance/verify', { as, body });

test('original FFT hook and token generator are byte-identical to the supplied files', () => {
  const sha = p => crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, p))).digest('hex');
  const hook = 'f94861c2bf6b9a71917d254a38b18c48563792c265c0ad598ff2420b1fef899f';
  assert.equal(sha('../../frontend/src/hooks/useUltrasonic.js'), hook);
  assert.equal(sha('../src/research/vendor/useUltrasonic.original.js'), hook);
  assert.equal(sha('../src/utils/tokenGenerator.js'), '79c7bfe3dc322ff3731e4376c671051e5d949c41702777bb9b0d43aac413d06a');
});

test('authentication: hashed password, bad login, revoked token, no anonymous access', async () => {
  const u = await app.register();
  assert.notEqual((await require('../src/models/User').findById(u.id)).password, 'secret123');
  assert.equal((await app.api('POST', '/auth/login', { body: { email: u.email, password: 'nope' } })).status, 401);
  assert.equal((await app.api('POST', '/auth/login', { body: { email: { $ne: null }, password: 'x' } })).status, 400);
  assert.equal((await app.api('GET', '/auth/me', { as: u })).status, 200);
  await app.api('POST', '/auth/logout', { as: u });
  assert.equal((await app.api('GET', '/auth/me', { as: u })).status, 401);
  assert.equal((await app.api('GET', '/sessions/mine')).status, 401);
});

test('labels follow the organization type', async () => {
  const a = (await app.api('GET', '/orgs/current', { as: college.admin })).body;
  const b = (await app.api('GET', '/orgs/current', { as: company.admin })).body;
  assert.deepEqual([a.labels.creator, a.labels.participant, b.labels.creator, b.labels.participant], ['Teacher', 'Student', 'Manager', 'Employee']);
});

test('session creation is role protected and shows the real creator name', async () => {
  const body = { class: 'CS-3A', subject: 'Data Structures', title: 'Unit 3' };
  assert.equal((await app.api('POST', '/sessions', { as: college.people[0], body })).status, 403);
  const r = await app.api('POST', '/sessions', { as: college.creator, body });
  assert.equal(r.status, 201);
  session = r.body.session;
  assert.equal(session.creator.name, `Prof. ${college.creator.name}`);
  assert.equal(session.creator.roleLabel, 'Teacher');
  assert.equal(session.state, 'open');
  assert.equal((await detail(college.creator, session.sessionId)).participants.length, 0, 'nobody is enrolled automatically');
});

test('joining adds the person to the creator list in real time, without marking attendance', async () => {
  const feed = await app.connect(college.creator);
  assert.equal((await feed.emitWithAck('teacher:join-session', { sessionId: session.sessionId })).ok, true);
  const [p] = college.people;
  const r = await app.api('POST', '/sessions/join', { as: p, body: { code: session.joinCode.toLowerCase() } });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.registrationStatus, r.body.attendanceStatus], ['joined', 'not_verified']);
  await wait();
  const change = feed.log.find(e => e.event === 'participants:changed');
  assert.equal(change.data.participant.name, p.name);
  assert.equal(change.data.count, 1);
  const d = await detail(college.creator, session.sessionId);
  assert.equal(d.participants.length, 1);
  assert.equal(d.participants[0].attendanceStatus, 'not_verified');
});

test('duplicate enrollment is prevented, including concurrent requests', async () => {
  const p = college.people[1];
  const all = await Promise.all([1, 2, 3, 4].map(() => app.api('POST', '/sessions/join', { as: p, body: { code: session.joinCode } })));
  assert.ok(all.every(r => r.status < 300));
  assert.equal((await detail(college.creator, session.sessionId)).participants.filter(x => x.userId === p.id).length, 1);
});

test('organization and session isolation', async () => {
  const outsider = company.people[0];
  assert.equal((await app.api('POST', '/sessions/join', { as: outsider, body: { code: session.joinCode } })).body.code, 'NOT_MEMBER');
  assert.equal((await app.api('GET', `/sessions/${session.sessionId}`, { as: company.admin })).status, 404);
  assert.equal((await app.api('GET', `/sessions/${session.sessionId}`, { as: company.admin, org: college.admin.orgId })).status, 403);
  assert.equal((await app.api('GET', `/sessions/${session.sessionId}`, { as: college.people[0] })).status, 403);
  assert.equal((await app.api('GET', `/sessions/${session.sessionId}/attendance`, { as: college.people[0] })).status, 403, 'roster IDOR closed');
  const mine = (await app.api('GET', '/sessions/mine', { as: college.people[0] })).body;
  assert.ok(!JSON.stringify(mine).includes('correctId'));
});

test('socket rooms are authorized; participants never receive the answer or other names', async () => {
  const [p] = college.people;
  const mine = await app.connect(p);
  assert.equal((await mine.emitWithAck('teacher:join-session', { sessionId: session.sessionId })).ok, false);
  assert.equal((await mine.emitWithAck('teacher:end-session', { sessionId: session.sessionId })).ok, false);
  const out = await app.connect(company.people[0]);
  assert.equal((await out.emitWithAck('student:join-session', { sessionId: session.sessionId })).ok, false);
  assert.equal((await out.emitWithAck('security:subscribe', { orgId: college.admin.orgId })).ok, false);
  await assert.rejects(app.connect({ token: 'bad', device: 'x' }));

  assert.equal((await mine.emitWithAck('student:join-session', { sessionId: session.sessionId })).ok, true);
  await app.api('POST', `/sessions/${session.sessionId}/start`, { as: college.creator });
  await wait();
  const started = mine.log.find(e => e.event === 'session:new');
  assert.ok(started && started.data.pattern.options.length === 3 && started.data.pattern.correctId === undefined);
  assert.ok(!out.log.some(e => e.event === 'session:new'), 'not broadcast to other organizations');
  assert.ok(!mine.log.some(e => e.event === 'participants:changed'));
});

test('attendance verification persists, using the original checks', async () => {
  const [p, q] = college.people;
  const live = (await detail(college.creator, session.sessionId)).session;
  const good = async (who, extra = {}) => ({ sessionId: live.sessionId, nonce: await challenge(who, live.sessionId), detectedFrequency: live.tokenFrequency + 700, selectedOptionId: live.pattern.correctId, ...extra });

  assert.equal((await verify(p, { ...(await good(p)), detectedFrequency: undefined })).body.code, 'NO_DETECTION');
  assert.equal((await verify(p, { ...(await good(p)), detectedFrequency: live.tokenFrequency + 801 })).body.code, 'FREQ_MISMATCH');
  const wrong = live.pattern.options.find(o => o.id !== live.pattern.correctId).id;
  assert.equal((await verify(p, await good(p, { selectedOptionId: wrong }))).body.code, 'WRONG_SELECTION');

  const feed = await app.connect(college.creator);
  await feed.emitWithAck('teacher:join-session', { sessionId: live.sessionId });
  const body = await good(p);
  assert.equal((await verify(p, body)).status, 200);
  await wait();
  assert.ok(feed.log.some(e => e.event === 'session:attendance-update' && e.data.name === p.name));
  const row = await require('../src/models/Attendance').findOne({ sessionId: live.sessionId, studentId: p.id });
  assert.equal(row.status, 'present');
  assert.equal((await verify(p, body)).body.code, 'DUPLICATE');

  // reuse, cross-participant, expired, unjoined
  const spent = await good(q, { selectedOptionId: wrong });
  await verify(q, spent);
  assert.equal((await verify(q, { ...spent, selectedOptionId: live.pattern.correctId })).body.code, 'TOKEN_REUSED');
  const stolen = await challenge(q, live.sessionId);
  const third = college.people[2];
  assert.equal((await verify(third, { ...(await good(q)), nonce: stolen })).body.code, 'NOT_ENROLLED');
  await app.api('POST', '/sessions/join', { as: third, body: { code: live.joinCode } });
  assert.equal((await verify(third, { ...(await good(third)), nonce: stolen })).body.code, 'CROSS_SESSION');
  const old = await good(q);
  await require('../src/models/platform').Challenge.updateOne({ nonce: old.nonce }, { expiresAt: new Date(0) });
  assert.equal((await verify(q, old)).body.code, 'EXPIRED');
});

test('the token rotates through the original generator and old challenges stop working', async () => {
  const q = college.people[1];
  const Session = require('../src/models/Session');
  const nonce = await challenge(q, session.sessionId);
  await Session.updateOne({ sessionId: session.sessionId }, { $inc: { tokenEpoch: 1 } });
  const s = await Session.findOne({ sessionId: session.sessionId });
  assert.equal((await verify(q, { sessionId: s.sessionId, nonce, detectedFrequency: s.tokenFrequency, selectedOptionId: s.pattern.correctId })).body.code, 'EXPIRED');
  assert.ok(s.tokenFrequency >= 18000 && s.tokenFrequency <= 22000);
});

test('manual participant management: add, invite, remove, restore, correct, reassign, export, audit', async () => {
  const as = college.creator;
  const s = (await app.api('POST', '/sessions', { as, body: { class: 'CS-3B', subject: 'OS' } })).body.session;
  const url = `/sessions/${s.sessionId}`;
  const [p] = college.people;
  const added = await app.api('POST', `${url}/participants`, { as, body: { references: [p.email, 'newperson@later.test'] } });
  assert.deepEqual(added.body.results.map(r => r.result), ['added', 'invited']);
  assert.equal((await app.api('POST', `${url}/participants`, { as, body: { reference: p.email } })).body.results[0].result, 'duplicate');

  // the invited person registers with the code and appears automatically
  const code = added.body.results[1].code;
  const newcomer = await app.register({ email: 'newperson@later.test', mode: 'invite', inviteCode: code });
  let d = await detail(as, s.sessionId);
  assert.ok(d.participants.some(x => x.userId === newcomer.id));

  const row = d.participants.find(x => x.userId === p.id);
  await app.api('PATCH', `${url}/participants/${row.id}`, { as, body: { status: 'removed' } });
  assert.equal((await app.api('POST', '/sessions/join', { as: p, body: { code: s.joinCode } })).status, 403);
  await app.api('PATCH', `${url}/participants/${row.id}`, { as, body: { status: 'joined' } });
  await app.api('PATCH', `${url}/participants/${row.id}`, { as, body: { identifier: 'CORRECTED-1' } });
  d = await detail(as, s.sessionId);
  assert.equal(d.participants.find(x => x.userId === p.id).identifier, 'CORRECTED-1');

  const other = (await app.api('POST', '/sessions', { as, body: { class: 'CS-3B', subject: 'CN' } })).body.session;
  assert.equal((await app.api('POST', `${url}/participants/${row.id}/reassign`, { as, body: { targetSessionId: other.sessionId } })).status, 200);
  assert.equal((await detail(as, other.sessionId)).participants[0].source, 'reassigned');

  const csv = await app.api('GET', `${url}/export`, { as });
  assert.match(csv.body, /Student ID/);
  const audit = await app.api('GET', '/orgs/audit?q=participant&limit=50', { as: college.admin });
  assert.ok(['participant.add', 'participant.status', 'participant.correct_id', 'participant.reassign'].every(a => audit.body.entries.some(e => e.action === a)));
  assert.equal((await app.api('PATCH', `${url}/participants/${row.id}`, { as: college.people[1], body: { status: 'removed' } })).status, 403);
});

test('approval and invite-only join policies', async () => {
  const as = college.creator;
  const [p] = college.people;
  const a = (await app.api('POST', '/sessions', { as, body: { class: 'A', subject: 'B', joinPolicy: 'approval' } })).body.session;
  assert.equal((await app.api('POST', '/sessions/join', { as: p, body: { code: a.joinCode } })).body.registrationStatus, 'pending');
  const i = (await app.api('POST', '/sessions', { as, body: { class: 'A', subject: 'C', joinPolicy: 'invite_only' } })).body.session;
  assert.equal((await app.api('POST', '/sessions/join', { as: p, body: { code: i.joinCode } })).status, 403);
});

test('ending a session records absentees and closes joining', async () => {
  const [, q] = college.people;
  await app.api('PUT', `/sessions/${session.sessionId}/end`, { as: college.creator });
  const rows = await require('../src/models/Attendance').find({ sessionId: session.sessionId });
  assert.equal(rows.find(r => String(r.studentId) === q.id).status, 'absent');
  const late = await college.join();
  assert.equal((await app.api('POST', '/sessions/join', { as: late, body: { code: session.joinCode } })).body.code, 'SESSION_CLOSED');
  const my = await app.api('GET', '/attendance/my', { as: q });
  assert.equal(my.body.overall.percentage, 0);
  const report = await app.api('GET', '/reports/attendance?groupBy=participant', { as: college.creator });
  assert.equal(report.status, 200);
  assert.ok(report.body.rows.some(r => r.percentage === 100) && report.body.rows.some(r => r.percentage === 0));
});

test('original endpoints still answer: start, active, live list, roster, analytics, CSV', async () => {
  const as = college.creator;
  const started = await app.api('POST', '/sessions/start', { as, body: { class: 'L', subject: 'Legacy' } });
  assert.equal(started.status, 201);
  assert.ok(started.body.sessionId && started.body.tokenFrequency && started.body.pattern.correctId);
  assert.equal((await app.api('GET', '/sessions/active', { as })).body.session.sessionId, started.body.sessionId);
  assert.equal((await app.api('GET', `/sessions/${started.body.sessionId}/attendance`, { as })).body.totalCount, 0);
  assert.equal((await app.api('POST', '/teacher/students', { as, body: { name: 'R', rollNumber: 'R1', class: 'L' } })).status, 201);
  for (const p of ['/teacher/students', '/teacher/classes', '/teacher/analytics', '/attendance/export', '/student/profile']) {
    assert.equal((await app.api('GET', p, { as: p.startsWith('/student') ? college.people[0] : as })).status, 200, p);
  }
  assert.equal((await app.api('GET', '/health')).body.database, 'connected');
});

test('both organization types define the same terminology keys', () => {
  const { LABELS } = require('../src/config/labels');
  assert.deepStrictEqual(Object.keys(LABELS.company).sort(), Object.keys(LABELS.college).sort());
});
