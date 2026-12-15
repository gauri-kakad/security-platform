/** Session enrollment. Registration status and attendance status are always separate fields. */
const Session = require('../models/Session');
const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Student = require('../models/Student');
const { SessionParticipant, Membership, Invitation, Organization } = require('../models/platform');
const sockets = require('../sockets/socketManager');
const events = require('./events');
const { audit, notify } = require('./audit');
const { fail, code, str, isEmail, escapeRegex } = require('../utils/http');

const ENROLLED = ['joined', 'active'];
const INVITE_DAYS = 7;

async function view(filter) {
  const rows = await SessionParticipant.find(filter).populate('userId', 'name email title').populate('deviceId', 'label trust level online reauthRequired').sort({ registeredAt: 1 }).lean();
  if (!rows.length) return [];
  const memberships = await Membership.find({ orgId: rows[0].orgId, userId: { $in: rows.map(r => r.userId?._id) } }).lean();
  const idOf = new Map(memberships.map(m => [String(m.userId), m.identifier]));
  return rows.map(r => ({
    id: r._id, sessionId: r.sessionId, userId: r.userId?._id, name: r.userId?.name || 'Deleted account', email: r.userId?.email,
    identifier: idOf.get(String(r.userId?._id)) || '', role: r.role, source: r.source, status: r.status,
    registeredAt: r.registeredAt, joinedAt: r.joinedAt, attendanceStatus: r.attendanceStatus, verifiedAt: r.verifiedAt,
    verification: r.verification || {}, device: r.deviceId || null,
  }));
}

/** Count of enrolled people and push the change to the creator's dashboard. */
async function broadcast(sessionId, participantId, action) {
  const [participant] = participantId ? await view({ _id: participantId }) : [];
  const count = await SessionParticipant.countDocuments({ sessionId, status: { $in: ENROLLED } });
  const present = await SessionParticipant.countDocuments({ sessionId, status: { $in: ENROLLED }, attendanceStatus: 'present' });
  sockets.emitToManagers(sessionId, 'participants:changed', { sessionId, action, participant, count, present });
  return participant;
}

/**
 * Create or update one participant row. The unique index (sessionId, userId) makes
 * concurrent joins safe: the loser reads the winner's row.
 */
async function enroll(session, userId, { status = 'joined', source = 'code', deviceId, synthetic = false } = {}) {
  const joinedAt = ENROLLED.includes(status) ? new Date() : undefined;
  try {
    const row = await SessionParticipant.create({ sessionId: session.sessionId, orgId: session.orgId, userId, status, source, joinedAt, deviceId, synthetic });
    return { row, created: true };
  } catch (e) {
    if (e.code !== 11000) throw e;
    return { row: await SessionParticipant.findOne({ sessionId: session.sessionId, userId }), created: false };
  }
}

const joinable = s => s && s.state !== 'ended' && (!s.closesAt || s.closesAt > new Date());

/** A signed-in person joins by code, link or invitation. */
async function join({ user, codeValue, device, ip }) {
  const c = str(codeValue, 32).toUpperCase();
  if (!c) fail(400, 'Enter a session or invitation code');
  const invite = await Invitation.findOne({ code: c, status: 'pending', expiresAt: { $gt: new Date() } });
  if (invite?.email && invite.email !== user.email) fail(403, 'This invitation was issued to a different email address');

  const session = await Session.findOne(invite?.sessionId ? { sessionId: invite.sessionId } : { joinCode: c });
  const memberOf = await Membership.findOne({ userId: user._id });
  const log = (orgId, category, severity, outcome) => events.recordEvent({
    orgId, userId: user._id, deviceId: device?._id, sessionRef: session?.sessionId, category, severity, outcome, resource: 'session join', metadata: { ipHash: ip },
  });

  if (!session) {
    if (invite) fail(400, 'This is an organization invitation. Use it under "Join an organization".', 'ORG_INVITE');
    if (memberOf) await log(memberOf.orgId, 'session.invalid_token', 'informational', 'unknown join code');
    fail(404, 'No session matches that code');
  }

  let membership = await Membership.findOne({ userId: user._id, orgId: session.orgId });
  const validInvite = invite || await Invitation.findOne({ sessionId: session.sessionId, email: user.email, status: 'pending', expiresAt: { $gt: new Date() } });
  const existing = await SessionParticipant.findOne({ sessionId: session.sessionId, userId: user._id });
  if (!membership) {
    if (!validInvite) {
      // Logged against the user's own organization only, never the one being probed.
      if (memberOf) await log(memberOf.orgId, 'access.denied', 'low', 'not a member of the session organization');
      fail(403, "You are not a member of this session's organization. Join it with its organization code first.", 'NOT_MEMBER');
    }
    membership = await Membership.create({ userId: user._id, orgId: session.orgId, role: 'participant', identifier: validInvite.identifier });
  }
  if (membership.status === 'suspended') fail(403, 'Your access to this organization is suspended');
  if (membership.status === 'restricted' && (!membership.restrictedUntil || membership.restrictedUntil > new Date())) fail(403, 'Your access is temporarily restricted');
  if (String(session.teacherId) === String(user._id)) fail(400, 'You created this session');
  if (!joinable(session)) { await log(session.orgId, 'session.token_expired', 'informational', 'session closed'); fail(410, 'This session is closed', 'SESSION_CLOSED'); }

  if (existing && ENROLLED.includes(existing.status)) return { session, participant: (await view({ _id: existing._id }))[0], already: true };
  if (existing && ['removed', 'rejected', 'invalid'].includes(existing.status)) fail(403, `Your registration was marked ${existing.status}. Ask the session creator to restore it.`);
  const preAuthorized = !!validInvite || existing?.status === 'invited';
  if (session.joinPolicy === 'invite_only' && !preAuthorized) { await log(session.orgId, 'access.denied', 'low', 'invitation required'); fail(403, 'This session is invitation only'); }

  const status = session.joinPolicy === 'approval' && !preAuthorized ? 'pending' : 'joined';
  const source = validInvite ? 'invite' : 'code';
  let row = existing;
  if (row) {
    row.status = status;
    row.joinedAt = status === 'joined' ? new Date() : undefined;
    if (device) row.deviceId = device._id;
    await row.save();
  } else {
    ({ row } = await enroll(session, user._id, { status, source, deviceId: device?._id }));
  }
  if (validInvite) await Invitation.updateOne({ _id: validInvite._id }, { status: 'accepted', acceptedBy: user._id });

  await log(session.orgId, 'session.joined', 'informational', status);
  const participant = await broadcast(session.sessionId, row._id, 'joined');
  await notify(session.teacherId, session.orgId, status === 'pending' ? `${user.name} is waiting for approval to join "${session.title}"` : `${user.name} joined "${session.title}"`, `/attendance/${session.sessionId}`);
  return { session, participant, already: false };
}

/** Creator adds a person by email or organization ID; invites them if they have no account. */
async function addByReference(session, actorId, { reference, name, source = 'manual' }) {
  const ref = str(reference, 120);
  if (!ref) fail(400, 'Provide an email address or ID');
  let membership = null;
  if (isEmail(ref)) {
    const user = await User.findOne({ email: ref.toLowerCase() });
    if (user) membership = await Membership.findOne({ userId: user._id, orgId: session.orgId });
  } else {
    const found = await Membership.find({ orgId: session.orgId, identifier: new RegExp(`^${escapeRegex(ref)}$`, 'i') }).limit(2);
    if (found.length > 1) return { result: 'ambiguous', reference: ref };
    [membership] = found;
  }

  if (membership) {
    if (membership.status === 'suspended') return { result: 'suspended', reference: ref };
    if (String(membership.userId) === String(session.teacherId)) return { result: 'is_creator', reference: ref };
    const { row, created } = await enroll(session, membership.userId, { status: 'joined', source });
    if (!created) {
      if (ENROLLED.includes(row.status)) return { result: 'duplicate', reference: ref };
      row.status = 'joined';
      row.joinedAt = new Date();
      row.source = source;
      await row.save();
    }
    await audit(session.orgId, actorId, 'participant.add', session.sessionId, { reference: ref, source });
    await broadcast(session.sessionId, row._id, 'added');
    await notify(membership.userId, session.orgId, `You were added to "${session.title}"`, '/attendance');
    return { result: created ? 'added' : 'restored', reference: ref };
  }

  const key = isEmail(ref) ? { email: ref.toLowerCase() } : { identifier: ref };
  if (await Invitation.findOne({ sessionId: session.sessionId, ...key, status: 'pending' })) return { result: 'already_invited', reference: ref };
  const invitation = await Invitation.create({
    orgId: session.orgId, sessionId: session.sessionId, ...key, name: str(name, 100), code: code(10), invitedBy: actorId,
    expiresAt: new Date(Date.now() + INVITE_DAYS * 86400e3),
  });
  await audit(session.orgId, actorId, 'invitation.create', session.sessionId, { reference: ref });
  sockets.emitToManagers(session.sessionId, 'participants:changed', { sessionId: session.sessionId, action: 'invited' });
  return { result: 'invited', reference: ref, code: invitation.code };
}

/** Status correction: approve, reject, remove, mark invalid, restore. */
async function setStatus(session, actorId, participantId, status, reason) {
  if (!['joined', 'removed', 'rejected', 'invalid'].includes(status)) fail(400, 'Unsupported status');
  const row = await SessionParticipant.findOne({ _id: participantId, sessionId: session.sessionId });
  if (!row) fail(404, 'Participant not found in this session');
  const before = row.status;
  row.status = status;
  if (status === 'joined') row.joinedAt ||= new Date();
  else {
    // Withdrawing an enrollment withdraws its attendance record; the audit log keeps what happened.
    const gone = await Attendance.findOneAndDelete({ sessionId: session.sessionId, studentId: row.userId });
    row.attendanceStatus = 'not_verified';
    row.verifiedAt = undefined;
    if (gone) reason = `${reason || ''} (attendance record "${gone.status}" removed)`.trim();
    sockets.evictFromSession(session.sessionId, row.userId);
  }
  await row.save();
  await audit(session.orgId, actorId, 'participant.status', session.sessionId, { participantId, from: before, to: status, reason: str(reason, 300) });
  await notify(row.userId, session.orgId, `Your registration for "${session.title}" is now: ${status}`, '/attendance');
  return broadcast(session.sessionId, row._id, status);
}

/** Pre-assigned members of a unit (class / team) become participants in one action. */
async function addUnit(session, actorId, unitId) {
  const members = await Membership.find({ orgId: session.orgId, unitId, role: 'participant', status: 'active' }).lean();
  let added = 0;
  for (const m of members) {
    const { row, created } = await enroll(session, m.userId, { source: 'unit' });
    if (created) { added++; await broadcast(session.sessionId, row._id, 'added'); }
  }
  await audit(session.orgId, actorId, 'participant.add_unit', session.sessionId, { unitId, added });
  return { added, total: members.length };
}

/** The creator's saved roster (original "students" list) as a bulk source. */
async function addRoster(session, actorId, className) {
  const roster = await Student.find({ teacherId: session.teacherId, orgId: session.orgId, class: className }).lean();
  const results = [];
  for (const s of roster) results.push(await addByReference(session, actorId, { reference: s.email || s.rollNumber, name: s.name, source: 'roster' }));
  return { total: roster.length, results };
}

async function expireForSession(session) {
  await SessionParticipant.updateMany({ sessionId: session.sessionId, status: { $in: ['invited', 'pending'] } }, { status: 'expired' });
  await Invitation.updateMany({ sessionId: session.sessionId, status: 'pending' }, { status: 'revoked' });
  const org = await Organization.findById(session.orgId).lean();
  if (!session.startedAt || org?.settings?.markAbsentOnClose === false) return;
  const missing = await SessionParticipant.find({ sessionId: session.sessionId, status: { $in: ENROLLED }, attendanceStatus: 'not_verified' });
  for (const p of missing) {
    await Attendance.updateOne({ sessionId: session.sessionId, studentId: p.userId }, {
      $setOnInsert: { orgId: session.orgId, teacherId: session.teacherId, class: session.class, subject: session.subject, status: 'absent', verificationMethod: 'none', synthetic: session.synthetic },
    }, { upsert: true });
    p.attendanceStatus = 'absent';
    await p.save();
  }
}

module.exports = { join, enroll, view, broadcast, addByReference, addUnit, addRoster, setStatus, expireForSession, ENROLLED, INVITE_DAYS };
