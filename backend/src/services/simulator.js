/**
 * Demo scenarios. Each one writes through the same pipeline as real traffic (or calls the real
 * verification service) using dedicated synthetic accounts, so real people's scores are untouched.
 */
const crypto = require('crypto');
const User = require('../models/User');
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const P = require('../models/platform');
const events = require('./events');
const attendance = require('./attendance');
const participants = require('./participants');
const sessions = require('./sessions');
const { fail } = require('../utils/http');

async function actor(org, letter) {
  const email = `sim-${letter}-${org._id}@simulated.invalid`;
  const user = await User.findOne({ email }) || await User.create({ name: `Simulated account ${letter.toUpperCase()}`, email, password: crypto.randomBytes(24).toString('hex'), isDemo: true, loginDisabled: true });
  if (!(await P.Membership.exists({ orgId: org._id, userId: user._id }))) await P.Membership.create({ orgId: org._id, userId: user._id, role: 'participant', identifier: `SIM-${letter.toUpperCase()}` });
  let device = await P.DeviceProfile.findOne({ orgId: org._id, userId: user._id });
  if (!device) {
    device = await P.DeviceProfile.create({ orgId: org._id, userId: user._id, deviceKey: `sim-${letter}`, label: `Simulated device ${letter.toUpperCase()}`, synthetic: true });
    const now = Date.now();
    // Synthetic history of ordinary use, so that a baseline exists.
    await P.Observation.insertMany(Array.from({ length: 24 }, (_, i) => ({
      orgId: org._id, userId: user._id, deviceId: device._id, windowStart: events.windowStart(now - (i + 1) * 3600e3),
      requests: 8 + (i * 7) % 9, denied: 0, logins: i % 8 === 0 ? 1 : 0, connects: 1, synthetic: true,
    })));
  }
  return { user, device, ctx: { orgId: org._id, userId: user._id, deviceId: device._id, synthetic: true, source: 'simulator', detectionSource: 'simulator' } };
}

const emit = async (a, category, severity, resource, outcome, extra = {}, times = 1) => {
  for (let i = 0; i < times; i++) await events.recordEvent({ ...a.ctx, category, severity, resource, outcome, metadata: { ipHash: 'sim-network', ...extra } });
};

/** A throw-away live session used to drive the real verification service. */
async function probeSession(org, adminId, a) {
  const s = await sessions.create({ org, creator: { _id: adminId }, body: { class: 'Simulation', subject: 'Replay probe', title: 'Simulated probe session', durationMinutes: 5 } });
  Object.assign(s, { synthetic: true, state: 'live', isActive: true, startedAt: new Date(), expiresAt: new Date(Date.now() + 60e3) });
  await s.save();
  await participants.enroll(s, a.user._id, { synthetic: true });
  return s;
}
async function closeProbe(s) {
  Object.assign(s, { state: 'ended', isActive: false, endedAt: new Date() });
  await s.save();
}

const SCENARIOS = {
  failed_logins: { label: 'Multiple failed sign-ins', run: async ({ a }) => emit(a, 'auth.login_failure', 'low', 'sign-in', 'failed', {}, 6) },
  suspicious_api: { label: 'Suspicious API access', run: async ({ a }) => { await emit(a, 'access.restricted_resource', 'medium', 'GET /api/orgs/audit', 'denied'); await emit(a, 'access.denied', 'low', 'GET /api/security/events', 'denied', {}, 5); } },
  request_burst: { label: 'Abnormal request burst', run: async ({ a }) => { await events.observe(a.ctx, { requests: 600 }); await emit(a, 'api.request_burst', 'medium', 'api', 'observed', { perMinute: 600 }); await events.checkDeviation(a.device._id); } },
  reused_token: {
    label: 'Reused verification token (real service call)',
    run: async ({ a, org, adminId }) => {
      const s = await probeSession(org, adminId, a);
      const c = await attendance.issueChallenge({ user: a.user, sessionId: s.sessionId });
      const body = { sessionId: s.sessionId, nonce: c.body.nonce, detectedFrequency: s.tokenFrequency, selectedOptionId: 'not-an-option' };
      const first = await attendance.verify({ user: a.user, body, device: a.device, synthetic: true });
      const second = await attendance.verify({ user: a.user, body, device: a.device, synthetic: true });
      await closeProbe(s);
      return { firstResponse: first.body.code, replayResponse: second.body.code };
    },
  },
  expired_token: {
    label: 'Expired token (real service call)',
    run: async ({ a, org, adminId }) => {
      const s = await probeSession(org, adminId, a);
      const responses = [];
      for (let i = 0; i < 3; i++) {
        const c = await attendance.issueChallenge({ user: a.user, sessionId: s.sessionId });
        await P.Challenge.updateOne({ nonce: c.body.nonce }, { expiresAt: new Date(Date.now() - 1000) });
        const r = await attendance.verify({ user: a.user, body: { sessionId: s.sessionId, nonce: c.body.nonce, detectedFrequency: s.tokenFrequency, selectedOptionId: s.pattern.correctId }, device: a.device, synthetic: true });
        responses.push(r.body.code);
      }
      await closeProbe(s);
      return { responses };
    },
  },
  unusual_device: { label: 'Token used from another device id', run: async ({ a }) => { await emit(a, 'device.new', 'informational', 'Simulated unfamiliar browser', 'registered'); await emit(a, 'session.device_mismatch', 'high', 'api', 'flagged'); } },
  compromise_sequence: {
    label: 'Failures, sign-in, restricted access',
    run: async ({ a }) => {
      await emit(a, 'auth.login_failure', 'low', 'sign-in', 'failed', {}, 5);
      await emit(a, 'auth.login_success', 'informational', 'sign-in', 'success');
      await emit(a, 'access.restricted_resource', 'medium', 'GET /api/orgs/integrations', 'denied', {}, 2);
    },
  },
  correlated: {
    label: 'Correlated activity across two accounts', letters: ['a', 'b'],
    run: async ({ actors }) => { for (const a of actors) { await emit(a, 'auth.login_failure', 'low', 'sign-in', 'failed', {}, 5); await emit(a, 'access.restricted_resource', 'medium', 'GET /api/orgs/audit', 'denied'); } },
  },
};

async function run(org, adminId, name) {
  const scenario = SCENARIOS[name];
  if (!scenario) fail(400, 'Unknown scenario');
  const started = Date.now();
  const actors = [];
  for (const l of scenario.letters || ['a']) actors.push(await actor(org, l));
  const detail = await scenario.run({ a: actors[0], actors, org, adminId });
  for (const a of actors) await events.updateTrust(a.device._id, `simulation:${name}`);
  const since = new Date(started);
  const [eventCount, alerts, devices] = await Promise.all([
    P.SecurityEvent.countDocuments({ orgId: org._id, synthetic: true, ts: { $gte: since } }),
    P.Alert.find({ orgId: org._id, synthetic: true, lastEventAt: { $gte: since } }).lean(),
    P.DeviceProfile.find({ _id: { $in: actors.map(a => a.device._id) } }).lean(),
  ]);
  return {
    scenario: scenario.label, synthetic: true, eventsRecorded: eventCount, detail, processingMs: Date.now() - started,
    alerts: alerts.map(a => ({ title: a.title, severity: a.severity, incidentId: a.incidentId })),
    devices: devices.map(d => ({ id: d._id, label: d.label, trust: d.trust, level: d.level })),
  };
}

/** Remove only records flagged synthetic by the simulator or seed in this organization. */
async function reset(org) {
  const q = { orgId: org._id, synthetic: true };
  const simUsers = await User.find({ email: new RegExp(`-${org._id}@simulated\\.invalid$`) }).distinct('_id');
  const synthSessions = await Session.find(q).distinct('sessionId');
  await P.Challenge.deleteMany({ sessionId: { $in: synthSessions } });
  const names = ['SecurityEvent', 'Alert', 'Incident', 'TrustHistory', 'Observation', 'DeviceProfile', 'ResponseAction', 'SessionParticipant'];
  const removed = {};
  for (const n of names) removed[n] = (await P[n].deleteMany(q)).deletedCount;
  removed.Session = (await Session.deleteMany(q)).deletedCount;
  removed.Attendance = (await Attendance.deleteMany(q)).deletedCount;
  await P.Membership.deleteMany({ orgId: org._id, userId: { $in: simUsers } });
  await User.deleteMany({ _id: { $in: simUsers } });
  return removed;
}

module.exports = { run, reset, actor, SCENARIOS };
