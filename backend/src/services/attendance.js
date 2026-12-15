/**
 * Attendance verification. The original checks keep their order and constants:
 * active session -> expiry + 20 s grace -> |detected - expected| <= 800 Hz -> option -> duplicate.
 * Added around them: authenticated enrollment, a single-use challenge, and event logging.
 */
const crypto = require('crypto');
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const Student = require('../models/Student');
const { SessionParticipant, Challenge, Organization, Membership } = require('../models/platform');
const sockets = require('../sockets/socketManager');
const events = require('./events');
const participants = require('./participants');
const { str } = require('../utils/http');

const GRACE_PERIOD_MS = 20000;
const FREQ_TOLERANCE_HZ = 800;
const CHALLENGE_TTL_MS = 90000;

const result = (status, message, code, extra = {}) => ({ status, body: { message, code, ...extra } });

async function issueChallenge({ user, sessionId }) {
  const session = await Session.findOne({ sessionId: str(sessionId, 64), isActive: true });
  if (!session) return result(404, 'Session not found or already ended', 'NOT_LIVE');
  const p = await SessionParticipant.findOne({ sessionId: session.sessionId, userId: user._id, status: { $in: participants.ENROLLED } });
  if (!p) return result(403, 'Join this session before verifying attendance', 'NOT_ENROLLED');
  const c = await Challenge.create({
    nonce: crypto.randomBytes(24).toString('base64url'), sessionId: session.sessionId, userId: user._id,
    epoch: session.tokenEpoch, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });
  return { status: 201, body: { nonce: c.nonce, expiresAt: c.expiresAt, options: session.pattern.options.map(({ id, label, icon, color }) => ({ id, label, icon, color })) } };
}

const cleanSignal = s => {
  if (!s || typeof s !== 'object') return undefined;
  const keys = ['dominantFrequency', 'expectedFrequency', 'deviationHz', 'peakDb', 'floorDb', 'prominenceDb', 'amplitude', 'signalStrength'];
  const out = Object.fromEntries(keys.filter(k => Number.isFinite(s[k])).map(k => [k, Math.round(s[k] * 100) / 100]));
  if (typeof s.quality === 'string') out.quality = str(s.quality, 20);
  return Object.keys(out).length ? out : undefined;
};

async function verify({ user, body = {}, device = null, ip, synthetic = false }) {
  const sessionId = str(body.sessionId, 64);
  const { detectedFrequency } = body;
  const selectedOptionId = str(body.selectedOptionId, 8);
  const nonce = str(body.nonce, 64);
  const session = await Session.findOne({ sessionId });
  const myMemberships = await Membership.find({ userId: user._id }).lean();
  const inOrg = session && myMemberships.some(m => String(m.orgId) === String(session.orgId));
  const orgId = inOrg ? session.orgId : myMemberships[0]?.orgId;

  const reject = async (status, message, code, category, severity = 'low', extra) => {
    if (category) {
      await events.recordEvent({
        orgId, userId: user._id, deviceId: device?._id, sessionRef: sessionId, category, severity, resource: 'attendance verification',
        outcome: `rejected: ${code}`, metadata: { ipHash: ip }, synthetic: synthetic || session?.synthetic,
      });
    }
    return result(status, message, code, extra);
  };
  const note = async (p, lastResult) => {
    p.verification = { ...p.verification, lastResult, lastAttemptAt: new Date(), signal: cleanSignal(body.signal) || p.verification?.signal };
    await p.save();
    await participants.broadcast(sessionId, p._id, 'verification');
  };

  if (!session || !inOrg) return reject(404, 'Session not found or already ended', 'INVALID_SESSION', 'session.invalid_token', 'medium');
  const p = await SessionParticipant.findOne({ sessionId, userId: user._id });
  if (!p || !participants.ENROLLED.includes(p.status)) return reject(403, 'Join this session before verifying attendance', 'NOT_ENROLLED', 'access.denied', 'low');
  if (p.attendanceStatus === 'present') return reject(400, 'Attendance already marked for this session.', 'DUPLICATE', 'session.duplicate_response', 'low');
  if (!session.isActive) return reject(404, 'Session not found or already ended', 'NOT_LIVE', 'session.token_expired', 'low');
  if (!Number.isFinite(detectedFrequency)) return reject(400, 'No detected frequency was supplied', 'NO_DETECTION', 'session.invalid_token', 'medium');
  if (!nonce) return reject(400, 'A verification challenge is required', 'CHALLENGE_REQUIRED', 'session.invalid_token', 'low');

  // Atomic single use: two identical requests can never both consume the same value.
  const challenge = await Challenge.findOneAndUpdate({ nonce, usedAt: null }, { usedAt: new Date() });
  if (!challenge) {
    const known = await Challenge.findOne({ nonce }).lean();
    return known
      ? reject(409, 'This verification was already submitted', 'TOKEN_REUSED', 'session.token_reuse', 'medium')
      : reject(400, 'Unknown verification challenge', 'INVALID_CHALLENGE', 'session.invalid_token', 'medium');
  }
  if (challenge.sessionId !== sessionId || String(challenge.userId) !== String(user._id)) {
    return reject(403, 'This challenge belongs to another session or participant', 'CROSS_SESSION', 'session.cross_session', 'medium');
  }
  if (challenge.expiresAt < new Date() || challenge.epoch !== session.tokenEpoch) {
    return reject(400, 'Token expired. Please try again when token refreshes.', 'EXPIRED', 'session.token_expired', 'low');
  }
  const org = await Organization.findById(session.orgId).lean();
  const wrongSoFar = p.verification?.wrongEpoch === session.tokenEpoch ? p.verification.wrongCount || 0 : 0;
  if (wrongSoFar >= (org.settings?.maxPatternAttempts || 2)) {
    return reject(429, 'Too many wrong selections. Wait for the next token.', 'ATTEMPTS_EXCEEDED', 'session.invalid_token', 'medium');
  }

  // ---- original checks ----
  if (Date.now() > session.expiresAt.getTime() + GRACE_PERIOD_MS) {
    return reject(400, 'Token expired. Please try again when token refreshes.', 'EXPIRED', 'session.token_expired', 'low');
  }
  const freqDiff = Math.abs(detectedFrequency - session.tokenFrequency);
  if (freqDiff > FREQ_TOLERANCE_HZ) {
    await note(p, 'frequency_mismatch');
    return reject(400, 'Signal not matched. Move closer to the device and retry.', 'FREQ_MISMATCH', 'attendance.frequency_mismatch', 'low',
      { detectedFreq: detectedFrequency, diff: freqDiff });
  }
  if (selectedOptionId !== session.pattern.correctId) {
    p.verification = { ...p.verification, wrongEpoch: session.tokenEpoch, wrongCount: wrongSoFar + 1 };
    await note(p, 'wrong_selection');
    return reject(400, 'Wrong option selected. Look at the board carefully.', 'WRONG_SELECTION', 'attendance.wrong_selection', 'low');
  }

  const membership = myMemberships.find(m => String(m.orgId) === String(session.orgId));
  const roster = membership.identifier
    ? await Student.findOne({ teacherId: session.teacherId, orgId: session.orgId, rollNumber: membership.identifier }).lean() : null;
  const signal = cleanSignal(body.signal);
  let attendance;
  try {
    attendance = await Attendance.create({
      sessionId, orgId: session.orgId, teacherId: session.teacherId, studentId: user._id, studentDbId: roster?._id,
      class: session.class, subject: session.subject, status: 'present',
      detectedFrequency, expectedFrequency: session.tokenFrequency, signal, synthetic: session.synthetic,
    });
  } catch (e) {
    if (e.code !== 11000) throw e;
    return reject(400, 'Attendance already marked for this session.', 'DUPLICATE', 'session.duplicate_response', 'low');
  }
  p.attendanceStatus = 'present';
  p.status = 'active';
  p.verifiedAt = attendance.markedAt;
  if (device) p.deviceId = device._id;
  await note(p, 'verified');

  sockets.emitAttendanceUpdate(sessionId, {
    studentId: String(user._id), name: user.name, rollNumber: membership.identifier, class: session.class,
    status: 'present', markedAt: attendance.markedAt,
  });
  sockets.emitToUser(user._id, 'participant:status', { sessionId, attendanceStatus: 'present' });
  await events.recordEvent({ orgId: session.orgId, userId: user._id, deviceId: device?._id, sessionRef: sessionId, category: 'attendance.verified', outcome: 'present', resource: 'attendance verification', synthetic: session.synthetic });

  return { status: 200, body: { message: 'Attendance marked successfully!', attendance: { subject: session.subject, class: session.class, markedAt: attendance.markedAt } } };
}

module.exports = { issueChallenge, verify, GRACE_PERIOD_MS, FREQ_TOLERANCE_HZ, CHALLENGE_TTL_MS };
