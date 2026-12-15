const router = require('express').Router();
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const User = require('../models/User');
const Student = require('../models/Student');
const { SessionParticipant, Membership, Invitation, Alert, Unit } = require('../models/platform');
const { protect, orgContext, requireOrgRole, deny, requireReauthClear } = require('../middleware/auth');
const { wrap, fail, str, page, escapeRegex, sendCsv, code, oneOf } = require('../utils/http');
const { labelsFor } = require('../config/labels');
const sessions = require('../services/sessions');
const participants = require('../services/participants');
const sockets = require('../sockets/socketManager');
const { audit } = require('../services/audit');

router.use(protect);

/** "Created by <title> <name>" comes from the account and session records. */
async function creatorsFor(rows) {
  const users = await User.find({ _id: { $in: rows.map(r => r.teacherId) } }).select('name title').lean();
  const members = await Membership.find({ userId: { $in: rows.map(r => r.teacherId) }, orgId: { $in: rows.map(r => r.orgId) } }).populate('orgId').lean();
  return s => {
    const u = users.find(x => String(x._id) === String(s.teacherId));
    const m = members.find(x => String(x.userId) === String(s.teacherId) && String(x.orgId?._id) === String(s.orgId));
    return { name: u ? [u.title, u.name].filter(Boolean).join(' ') : 'Former member', roleLabel: m ? labelsFor(m.orgId)[m.role] : '' };
  };
}

const base = (s, creator) => ({
  sessionId: s.sessionId, title: s.title, class: s.class, subject: s.subject, state: s.state, isActive: s.isActive, creator,
  durationMinutes: s.durationMinutes, createdAt: s.createdAt, startedAt: s.startedAt, endedAt: s.endedAt, closesAt: s.closesAt, synthetic: s.synthetic,
});
const managerView = (s, creator) => ({ ...base(s, creator), joinCode: s.joinCode, joinPolicy: s.joinPolicy, tokenFrequency: s.tokenFrequency, pattern: s.pattern, expiresAt: s.expiresAt });

// ---- joining (signed-in; organization is derived from the code, not from a header) ----
router.post('/join', wrap(async (req, res) => {
  const { deviceFor, ipHash } = require('../middleware/auth');
  const { Organization } = require('../models/platform');
  const c = str(req.body.code, 32).toUpperCase();
  const target = await Session.findOne({ joinCode: c }).select('orgId').lean();
  const org = target && await Organization.findById(target.orgId);
  const member = org && await Membership.exists({ orgId: org._id, userId: req.user._id });
  const device = member ? await deviceFor(org, req.user._id, req) : null;
  if (device?.reauthRequired) fail(403, 'Additional authentication required. Confirm your password to continue.', 'REAUTH_REQUIRED');
  const out = await participants.join({ user: req.user, codeValue: c, device, ip: ipHash(req.ip) });
  const creator = (await creatorsFor([out.session]))(out.session);
  res.status(out.already ? 200 : 201).json({
    already: out.already, session: base(out.session, creator), orgId: out.session.orgId,
    registrationStatus: out.participant.status, attendanceStatus: out.participant.attendanceStatus,
  });
}));

router.use(orgContext);
const creators = requireOrgRole('admin', 'creator');

/** Load a session in the current organization that the caller may manage. */
const manage = wrap(async (req, res, next) => {
  const s = await Session.findOne({ sessionId: req.params.sessionId, orgId: req.org._id });
  if (!s) fail(404, 'Session not found');
  const ok = req.membership.role === 'admin' || (req.membership.role === 'creator' && String(s.teacherId) === String(req.user._id));
  if (!ok) await deny(req, 'You are not authorized to manage this session');
  req.session_ = s;
  next();
});

// The caller's own enrollments, including live details without the answer.
router.get('/mine', wrap(async (req, res) => {
  const rows = await SessionParticipant.find({ userId: req.user._id, orgId: req.org._id }).sort({ createdAt: -1 }).limit(100).lean();
  const list = await Session.find({ sessionId: { $in: rows.map(r => r.sessionId) } }).lean();
  const creatorOf = await creatorsFor(list);
  res.json({
    sessions: rows.map(p => {
      const s = list.find(x => x.sessionId === p.sessionId);
      if (!s) return null;
      const live = s.isActive && participants.ENROLLED.includes(p.status);
      return {
        ...base(s, creatorOf(s)), registrationStatus: p.status, attendanceStatus: p.attendanceStatus, registeredAt: p.registeredAt, verifiedAt: p.verifiedAt,
        ...(live ? { tokenFrequency: s.tokenFrequency, expiresAt: s.expiresAt, pattern: { options: s.pattern.options } } : {}),
      };
    }).filter(Boolean),
  });
}));

router.get('/', creators, wrap(async (req, res) => {
  const { skip, limit, page: p } = page(req.query);
  const filter = { orgId: req.org._id };
  if (req.membership.role === 'creator') filter.teacherId = req.user._id;
  if (['open', 'live', 'ended'].includes(req.query.state)) filter.state = req.query.state;
  const q = str(req.query.q, 80);
  if (q) filter.$or = ['title', 'class', 'subject', 'joinCode'].map(k => ({ [k]: new RegExp(escapeRegex(q), 'i') }));
  const sort = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, title: { title: 1 } }[req.query.sort] || { createdAt: -1 };
  const [rows, total] = await Promise.all([Session.find(filter).sort(sort).skip(skip).limit(limit).lean(), Session.countDocuments(filter)]);
  const counts = await SessionParticipant.aggregate([
    { $match: { sessionId: { $in: rows.map(r => r.sessionId) }, status: { $in: participants.ENROLLED } } },
    { $group: { _id: '$sessionId', registered: { $sum: 1 }, present: { $sum: { $cond: [{ $eq: ['$attendanceStatus', 'present'] }, 1, 0] } } } },
  ]);
  const creatorOf = await creatorsFor(rows);
  res.json({ total, page: p, limit, sessions: rows.map(s => ({ ...managerView(s, creatorOf(s)), pattern: undefined, registered: 0, present: 0, ...(({ _id, ...c }) => c)(counts.find(c => c._id === s.sessionId) || {}) })) });
}));

router.post('/', creators, wrap(async (req, res) => {
  requireReauthClear(req);
  const s = await sessions.create({ org: req.org, creator: req.user, body: req.body });
  res.status(201).json({ session: managerView(s, (await creatorsFor([s]))(s)) });
}));

// Original contract: create and immediately start from a class and subject.
router.post('/start', creators, wrap(async (req, res) => {
  requireReauthClear(req);
  const s = await sessions.create({ org: req.org, creator: req.user, body: req.body });
  await sessions.start(s, req.user._id);
  res.status(201).json({ session: s, sessionId: s.sessionId, tokenFrequency: s.tokenFrequency, pattern: s.pattern, expiresAt: s.expiresAt, joinCode: s.joinCode });
}));

router.get('/active', creators, wrap(async (req, res) => {
  res.json({ session: await Session.findOne({ teacherId: req.user._id, orgId: req.org._id, isActive: true }) });
}));

router.get('/:sessionId', manage, wrap(async (req, res) => {
  const s = req.session_;
  const alerts = await Alert.find({ orgId: req.org._id, sessionRef: s.sessionId }).sort({ detectedAt: -1 }).limit(20).lean();
  res.json({
    session: managerView(s, (await creatorsFor([s]))(s)),
    participants: await participants.view({ sessionId: s.sessionId }),
    invitations: await Invitation.find({ sessionId: s.sessionId }).sort({ createdAt: -1 }).lean(),
    alerts: alerts.map(a => ({ id: a._id, title: a.title, severity: a.severity, detectedAt: a.detectedAt, basis: a.basis, synthetic: a.synthetic })),
  });
}));

router.post('/:sessionId/start', manage, wrap(async (req, res) => {
  requireReauthClear(req);
  const s = await sessions.start(req.session_, req.user._id);
  res.json({ session: managerView(s, (await creatorsFor([s]))(s)) });
}));

router.put('/:sessionId/end', manage, wrap(async (req, res) => {
  const s = await sessions.end(req.session_, req.user._id);
  res.json({ message: 'Session ended', session: s });
}));

// Original contract: live list of present / absent.
router.get('/:sessionId/attendance', manage, wrap(async (req, res) => {
  const rows = await participants.view({ sessionId: req.session_.sessionId, status: { $in: participants.ENROLLED } });
  const list = rows.map(r => ({ studentId: r.userId, name: r.name, rollNumber: r.identifier, class: req.session_.class, status: r.attendanceStatus === 'present' ? 'present' : 'absent', markedAt: r.verifiedAt }));
  res.json({ list, session: req.session_, presentCount: list.filter(l => l.status === 'present').length, totalCount: list.length });
}));

router.post('/:sessionId/participants', manage, wrap(async (req, res) => {
  const s = req.session_;
  if (s.state === 'ended') fail(410, 'This session has ended');
  const { references, reference, name, unitId, rosterClass } = req.body;
  if (unitId) {
    if (!(await Unit.exists({ _id: str(unitId, 24), orgId: req.org._id }))) fail(400, 'Unknown unit');
    return res.json(await participants.addUnit(s, req.user._id, str(unitId, 24)));
  }
  if (rosterClass) return res.json(await participants.addRoster(s, req.user._id, str(rosterClass, 80)));
  const list = (Array.isArray(references) ? references : [reference]).map(r => str(r, 120)).filter(Boolean).slice(0, 200);
  if (!list.length) fail(400, 'Provide an email address or ID');
  const results = [];
  for (const r of list) results.push(await participants.addByReference(s, req.user._id, { reference: r, name, source: list.length > 1 ? 'bulk' : 'manual' }));
  res.json({ results });
}));

router.patch('/:sessionId/participants/:pid', manage, wrap(async (req, res) => {
  const { status, identifier, reason } = req.body;
  const s = req.session_;
  if (identifier !== undefined) {
    const row = await SessionParticipant.findOne({ _id: req.params.pid, sessionId: s.sessionId });
    if (!row) fail(404, 'Participant not found');
    const value = str(identifier, 60);
    if (value && await Membership.exists({ orgId: s.orgId, identifier: value, userId: { $ne: row.userId } })) fail(409, 'Another member already has that ID');
    const before = await Membership.findOneAndUpdate({ orgId: s.orgId, userId: row.userId }, { identifier: value });
    await audit(s.orgId, req.user._id, 'participant.correct_id', s.sessionId, { from: before?.identifier, to: value });
    await participants.broadcast(s.sessionId, row._id, 'corrected');
  }
  if (status) await participants.setStatus(s, req.user._id, req.params.pid, status, reason);
  res.json({ message: 'Updated' });
}));

// Move a wrongly enrolled person to another open session the caller also manages.
router.post('/:sessionId/participants/:pid/reassign', manage, wrap(async (req, res) => {
  const target = await Session.findOne({ sessionId: str(req.body.targetSessionId, 64), orgId: req.org._id, state: { $ne: 'ended' } });
  if (!target || target.sessionId === req.session_.sessionId) fail(400, 'Choose a different open session');
  if (req.membership.role !== 'admin' && String(target.teacherId) !== String(req.user._id)) await deny(req, 'You are not authorized to manage the target session');
  const row = await SessionParticipant.findOne({ _id: req.params.pid, sessionId: req.session_.sessionId });
  if (!row) fail(404, 'Participant not found');
  const moved = await participants.enroll(target, row.userId, { source: 'reassigned' });
  if (!moved.created) { moved.row.status = 'joined'; await moved.row.save(); }
  await participants.setStatus(req.session_, req.user._id, row._id, 'removed', `reassigned to ${target.title}`);
  await participants.broadcast(target.sessionId, moved.row._id, 'added');
  await audit(req.org._id, req.user._id, 'participant.reassign', req.session_.sessionId, { to: target.sessionId, userId: row.userId });
  res.json({ message: `Moved to ${target.title}` });
}));

router.post('/:sessionId/invitations/:iid/:op', manage, wrap(async (req, res) => {
  const inv = await Invitation.findOne({ _id: req.params.iid, sessionId: req.session_.sessionId });
  if (!inv) fail(404, 'Invitation not found');
  if (req.params.op === 'resend') {
    if (inv.status === 'accepted') fail(400, 'Already accepted');
    inv.status = 'pending';
    inv.expiresAt = new Date(Date.now() + participants.INVITE_DAYS * 86400e3);
    inv.sentCount += 1;
  } else if (req.params.op === 'revoke') inv.status = 'revoked';
  else fail(404, 'Unknown operation');
  await inv.save();
  await audit(req.org._id, req.user._id, `invitation.${req.params.op}`, inv.email || inv.identifier);
  res.json({ code: inv.code, expiresAt: inv.expiresAt, status: inv.status });
}));

// Restart the creator's emitter for the current token (requested by a participant with weak signal).
router.post('/:sessionId/retransmit', wrap(async (req, res) => {
  const p = await SessionParticipant.findOne({ sessionId: req.params.sessionId, userId: req.user._id, status: { $in: participants.ENROLLED } });
  if (!p) fail(403, 'Join this session first');
  const quality = oneOf(req.body.quality, ['weak', 'noise', 'mismatch', 'no-signal', 'good'], 'no-signal');
  if (p.verification?.lastRetransmitAt && Date.now() - new Date(p.verification.lastRetransmitAt) < 10000) fail(429, 'Please wait a few seconds before asking again');
  p.verification = { ...p.verification, lastRetransmitAt: new Date(), retransmits: (p.verification?.retransmits || 0) + 1, lastResult: `retransmission requested (${quality})` };
  await p.save();
  sockets.emitToManagers(p.sessionId, 'session:retransmit-request', { sessionId: p.sessionId, name: req.user.name, quality });
  await participants.broadcast(p.sessionId, p._id, 'verification');
  res.json({ message: 'The session creator has been asked to retransmit' });
}));

router.get('/:sessionId/export', manage, wrap(async (req, res) => {
  const s = req.session_;
  const L = labelsFor(req.org);
  const rows = await participants.view({ sessionId: s.sessionId });
  await audit(req.org._id, req.user._id, 'export.participants', s.sessionId);
  sendCsv(res, `participants-${s.joinCode}`,
    ['Name', 'Email', L.identifier, L.unit, L.topic, 'Registration', 'Source', 'Registered at', 'Attendance', 'Verified at', 'Last verification result'],
    rows.map(r => [r.name, r.email, r.identifier, s.class, s.subject, r.status, r.source, r.registeredAt, r.attendanceStatus, r.verifiedAt, r.verification.lastResult]));
}));

module.exports = router;
