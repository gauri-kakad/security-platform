const crypto = require('crypto');
const User = require('../models/User');
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const P = require('../models/platform');
const { EXPERIMENTS } = require('./experiments');

/** A temporary organization with its own accounts; everything in it is deleted afterwards. */
async function sandbox(work) {
  const org = await P.Organization.create({ name: 'Research sandbox', type: 'company', joinCode: `SBX${crypto.randomBytes(6).toString('hex')}` });
  const users = [];
  const makeUser = async role => {
    const u = await User.create({ name: `Sandbox ${role}`, email: `${crypto.randomUUID()}@sandbox.invalid`, password: crypto.randomBytes(12).toString('hex'), loginDisabled: true });
    users.push(u._id);
    await P.Membership.create({ orgId: org._id, userId: u._id, role });
    return u;
  };
  try {
    const admin = await makeUser('admin');
    return await work({
      org, admin,
      member: async () => {
        const user = await makeUser('participant');
        const device = await P.DeviceProfile.create({ orgId: org._id, userId: user._id, deviceKey: crypto.randomUUID(), synthetic: true });
        return { user, device };
      },
    });
  } finally {
    const sessionIds = await Session.find({ orgId: org._id }).distinct('sessionId');
    await P.Challenge.deleteMany({ sessionId: { $in: sessionIds } });
    await P.Notification.deleteMany({ userId: { $in: users } });
    for (const m of [Session, Attendance, ...['SecurityEvent', 'Alert', 'Incident', 'TrustHistory', 'Observation', 'DeviceProfile', 'ResponseAction', 'SessionParticipant', 'Membership', 'AuditLog', 'Notification'].map(n => P[n])]) await m.deleteMany({ orgId: org._id });
    await User.deleteMany({ _id: { $in: users } });
    await P.Organization.deleteOne({ _id: org._id });
  }
}

const configFor = (experiment, input = {}) => Object.fromEntries(experiment.config.map(f => {
  const v = Number(input[f.key]);
  return [f.key, Number.isFinite(v) && input[f.key] !== '' ? Math.min(f.max, Math.max(f.min, Math.round(v))) : f.default];
}));

async function execute(id, input) {
  const experiment = EXPERIMENTS[id];
  const config = configFor(experiment, input);
  const started = Date.now();
  const results = await experiment.run(config, { sandbox });
  return { config, results, durationMs: Date.now() - started, evidenceType: experiment.evidence };
}

module.exports = { execute, configFor, sandbox, EXPERIMENTS };
