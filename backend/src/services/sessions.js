/** Session lifecycle. The ultrasonic token comes from the original generator, unchanged. */
const { v4: uuidv4 } = require('uuid');
const Session = require('../models/Session');
const { SessionParticipant, Unit } = require('../models/platform');
const { generateToken } = require('../utils/tokenGenerator');
const sockets = require('../sockets/socketManager');
const participants = require('./participants');
const { audit, notify } = require('./audit');
const { fail, str, code, oneOf } = require('../utils/http');

const TOKEN_EXPIRE_SECONDS = 120; // original rotation values
const REFRESH_LEAD_SECONDS = 15;
const refreshTimers = new Map();

const enrolledIds = async sessionId => (await SessionParticipant.find({ sessionId, status: { $in: participants.ENROLLED } }).select('userId').lean()).map(p => String(p.userId));

async function create({ org, creator, body }) {
  let unit = null;
  if (body.unitId) {
    unit = await Unit.findOne({ _id: str(body.unitId, 24), orgId: org._id }).catch(() => null);
    if (!unit) fail(400, 'Unknown unit');
  }
  const cls = unit?.name || str(body.class, 80);
  const subject = str(body.subject, 120);
  if (!cls || !subject) fail(400, 'Class and subject are required');
  const sessionId = uuidv4();
  const { token, tokenFrequency, pattern } = generateToken(sessionId);
  const duration = Math.min(Math.max(parseInt(body.durationMinutes, 10) || org.settings.defaultDurationMinutes, 5), 480);
  const session = await Session.create({
    sessionId, teacherId: creator._id, orgId: org._id, unitId: unit?._id,
    title: str(body.title, 120) || `${subject} - ${cls}`, class: cls, subject,
    token, tokenFrequency, pattern, expiresAt: new Date(), state: 'open', isActive: false,
    joinCode: code(6), joinPolicy: oneOf(body.joinPolicy, ['auto', 'invite_only', 'approval'], org.settings.defaultJoinPolicy),
    durationMinutes: duration, closesAt: new Date(Date.now() + duration * 60e3),
  });
  await audit(org._id, creator._id, 'session.create', sessionId, { title: session.title });
  if (unit && body.enrollUnit) await participants.addUnit(session, creator._id, unit._id);
  return session;
}

const livePayload = s => ({
  sessionId: s.sessionId, class: s.class, subject: s.subject, title: s.title,
  tokenFrequency: s.tokenFrequency, pattern: { options: s.pattern.options, correctId: s.pattern.correctId },
  expiresAt: s.expiresAt, teacherId: String(s.teacherId),
});

async function issueToken(session) {
  const { token, tokenFrequency, pattern } = generateToken(session.sessionId);
  Object.assign(session, { token, tokenFrequency, pattern, expiresAt: new Date(Date.now() + TOKEN_EXPIRE_SECONDS * 1000), tokenEpoch: session.tokenEpoch + 1 });
  await session.save();
}

/** Start broadcasting. One live signal per creator, as in the original system. */
async function start(session, actorId) {
  if (session.state === 'ended') fail(410, 'This session has ended');
  const others = await Session.find({ teacherId: session.teacherId, isActive: true, sessionId: { $ne: session.sessionId } });
  for (const other of others) await end(other, actorId);
  if (!session.isActive) {
    session.state = 'live';
    session.isActive = true;
    session.startedAt ||= new Date();
    if (session.closesAt < new Date(Date.now() + 5 * 60e3)) session.closesAt = new Date(Date.now() + session.durationMinutes * 60e3);
    await issueToken(session);
    const ids = await enrolledIds(session.sessionId);
    sockets.emitNewSession(livePayload(session), ids);
    await Promise.all(ids.map(id => notify(id, session.orgId, `"${session.title}" is now taking attendance`, `/attendance/verify/${session.sessionId}`)));
    await audit(session.orgId, actorId, 'session.start', session.sessionId);
  }
  scheduleTokenRefresh(session.sessionId);
  return session;
}

function scheduleTokenRefresh(sessionId) {
  stopRefresh(sessionId);
  const timer = setInterval(async () => {
    try {
      const session = await Session.findOne({ sessionId, isActive: true });
      if (!session) return stopRefresh(sessionId);
      await issueToken(session);
      sockets.emitTokenRefresh(sessionId, livePayload(session));
    } catch (err) {
      console.error('Token refresh error:', err.message);
    }
  }, (TOKEN_EXPIRE_SECONDS - REFRESH_LEAD_SECONDS) * 1000);
  timer.unref?.();
  refreshTimers.set(sessionId, timer);
}

function stopRefresh(sessionId) {
  clearInterval(refreshTimers.get(sessionId));
  refreshTimers.delete(sessionId);
}

async function end(session, actorId) {
  if (session.state === 'ended') return session;
  stopRefresh(session.sessionId);
  Object.assign(session, { state: 'ended', isActive: false, endedAt: new Date() });
  await session.save();
  const ids = await enrolledIds(session.sessionId);
  await participants.expireForSession(session);
  sockets.emitSessionEnded(session.sessionId, ids);
  await audit(session.orgId, actorId, 'session.end', session.sessionId);
  return session;
}

/** Close sessions past their duration and resume token rotation after a restart. */
async function sweep() {
  const due = await Session.find({ state: { $ne: 'ended' }, closesAt: { $lt: new Date() } });
  for (const s of due) await end(s, undefined);
  for (const s of await Session.find({ isActive: true })) if (!refreshTimers.has(s.sessionId)) scheduleTokenRefresh(s.sessionId);
}

module.exports = { create, start, end, sweep, livePayload, stopRefresh, TOKEN_EXPIRE_SECONDS };
