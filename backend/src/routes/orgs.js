const router = require('express').Router();
const { Organization, Membership, Unit, Invitation, AuditLog, Integration, SecurityEvent, Observation, TrustHistory, Notification, DeviceProfile } = require('../models/platform');
const User = require('../models/User');
const crypto = require('crypto');
const { protect, orgContext, requireOrgRole } = require('../middleware/auth');
const { wrap, fail, str, code, oneOf, sha, page, isEmail, escapeRegex } = require('../utils/http');
const { ROLES, LABELS, labelsFor } = require('../config/labels');
const orgService = require('../services/orgs');
const { audit } = require('../services/audit');
const { purge } = require('../services/retention');
const { normalizeWeights } = require('../intelligence/scoring');
const { memberships } = require('./auth');

router.use(protect);
router.post('/', wrap(async (req, res) => {
  if (!str(req.body.name) || !['college', 'company'].includes(req.body.type)) fail(400, 'Name and type are required');
  const org = await orgService.createOrg(req.user, req.body);
  res.status(201).json({ orgId: org._id, memberships: await memberships(req.user._id) });
}));
router.post('/join', wrap(async (req, res) => {
  const c = str(req.body.code, 32).toUpperCase();
  const invite = await Invitation.findOne({ code: c, status: 'pending', expiresAt: { $gt: new Date() } });
  let orgId;
  if (invite) {
    if (invite.email && invite.email !== req.user.email) fail(403, 'This invitation was issued to a different email address');
    orgId = (await orgService.acceptInvite(req.user, invite, req.body.identifier)).orgId;
  } else orgId = (await orgService.joinOrg(req.user, req.body))._id;
  res.status(201).json({ orgId, memberships: await memberships(req.user._id) });
}));

router.use(orgContext);
const admin = requireOrgRole('admin');
const managers = requireOrgRole('admin', 'creator', 'analyst');

router.get('/current', wrap(async (req, res) => {
  const o = req.org;
  res.json({
    id: o._id, name: o.name, type: o.type, role: req.membership.role, labels: labelsFor(o), defaultLabels: LABELS[o.type],
    customLabels: o.labels, isDemo: o.isDemo, settings: o.settings,
    joinCode: req.membership.role === 'admin' ? o.joinCode : undefined,
  });
}));

router.patch('/current', admin, wrap(async (req, res) => {
  const { name, labels, settings = {} } = req.body;
  const o = req.org;
  if (name !== undefined) o.name = str(name, 120) || o.name;
  if (labels && typeof labels === 'object') {
    o.labels = Object.fromEntries(Object.keys(LABELS.college).map(k => [k, str(labels[k], 60)]).filter(([, v]) => v));
    o.markModified('labels');
  }
  const num = (k, min, max) => { if (Number.isFinite(+settings[k])) o.settings[k] = Math.min(max, Math.max(min, +settings[k])); };
  num('defaultDurationMinutes', 5, 480);
  num('maxPatternAttempts', 1, 3);
  num('retentionDays', 7, 730);
  num('trustHalfLifeHours', 1, 720);
  for (const k of ['markAbsentOnClose', 'collectTelemetry']) if (typeof settings[k] === 'boolean') o.settings[k] = settings[k];
  if (settings.defaultJoinPolicy) o.settings.defaultJoinPolicy = oneOf(settings.defaultJoinPolicy, ['auto', 'invite_only', 'approval'], 'auto');
  if (settings.trustWeights) o.settings.trustWeights = normalizeWeights(settings.trustWeights);
  await o.save();
  await audit(o._id, req.user._id, 'organization.update', o._id, { name, labels, settings });
  res.json({ message: 'Settings saved', settings: o.settings, labels: labelsFor(o) });
}));

router.post('/current/purge', admin, wrap(async (req, res) => {
  const removed = await purge(req.org);
  await audit(req.org._id, req.user._id, 'retention.purge', req.org._id, removed);
  res.json({ removed });
}));

router.get('/members', managers, wrap(async (req, res) => {
  const { skip, limit, page: p } = page(req.query);
  const q = str(req.query.q, 80);
  const filter = { orgId: req.org._id };
  if (ROLES.includes(req.query.role)) filter.role = req.query.role;
  if (req.query.unitId) filter.unitId = str(req.query.unitId, 24);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    const ids = await Membership.find({ orgId: req.org._id }).distinct('userId');
    const users = await User.find({ _id: { $in: ids }, $or: [{ name: rx }, { email: rx }] }).distinct('_id');
    filter.$or = [{ userId: { $in: users } }, { identifier: rx }];
  }
  const [rows, total] = await Promise.all([
    Membership.find(filter).populate('userId', 'name email title isDemo').populate('unitId', 'name').sort({ role: 1, createdAt: 1 }).skip(skip).limit(limit).lean(),
    Membership.countDocuments(filter),
  ]);
  res.json({
    total, page: p, limit,
    members: rows.filter(m => m.userId).map(m => ({ id: m._id, userId: m.userId._id, name: m.userId.name, title: m.userId.title, email: m.userId.email, role: m.role, status: m.status, identifier: m.identifier, unit: m.unitId?.name || '', unitId: m.unitId?._id || '' })),
  });
}));

router.patch('/members/:id', admin, wrap(async (req, res) => {
  const m = await Membership.findOne({ _id: req.params.id, orgId: req.org._id });
  if (!m) fail(404, 'Member not found');
  const { role, identifier, unitId } = req.body;
  const before = { role: m.role, identifier: m.identifier, unitId: m.unitId };
  if (role && role !== m.role) {
    if (!ROLES.includes(role)) fail(400, 'Unknown role');
    if (m.role === 'admin' && (await Membership.countDocuments({ orgId: req.org._id, role: 'admin' })) < 2) fail(400, 'An organization needs at least one administrator');
    m.role = role;
    await require('../services/events').recordEvent({ orgId: req.org._id, userId: m.userId, category: 'account.permission_change', severity: 'informational', outcome: `${before.role} -> ${role}`, resource: 'membership', metadata: { by: String(req.user._id) } });
  }
  if (identifier !== undefined) m.identifier = str(identifier, 60);
  if (unitId !== undefined) {
    if (unitId && !(await Unit.exists({ _id: str(unitId, 24), orgId: req.org._id }))) fail(400, 'Unknown unit');
    m.unitId = unitId || undefined;
  }
  await m.save();
  await audit(req.org._id, req.user._id, 'member.update', m.userId, { before, after: { role: m.role, identifier: m.identifier, unitId: m.unitId } });
  res.json({ message: 'Member updated' });
}));

router.post('/invitations', admin, wrap(async (req, res) => {
  const email = str(req.body.email, 160).toLowerCase();
  if (!isEmail(email)) fail(400, 'A valid email is required');
  const role = oneOf(req.body.role, ROLES, 'participant');
  const inv = await Invitation.create({ orgId: req.org._id, email, role, identifier: str(req.body.identifier, 60), code: code(10), invitedBy: req.user._id, expiresAt: new Date(Date.now() + 7 * 86400e3) });
  await audit(req.org._id, req.user._id, 'invitation.create', email, { role });
  res.status(201).json({ code: inv.code, email, role });
}));
router.get('/invitations', admin, wrap(async (req, res) => {
  res.json({ invitations: await Invitation.find({ orgId: req.org._id, sessionId: null }).sort({ createdAt: -1 }).limit(100).lean() });
}));
router.delete('/invitations/:id', admin, wrap(async (req, res) => {
  const inv = await Invitation.findOneAndUpdate({ _id: req.params.id, orgId: req.org._id, status: 'pending' }, { status: 'revoked' });
  if (!inv) fail(404, 'Pending invitation not found');
  await audit(req.org._id, req.user._id, 'invitation.revoke', inv.email);
  res.json({ message: 'Invitation revoked' });
}));

router.get('/units', wrap(async (req, res) => {
  const units = await Unit.find({ orgId: req.org._id }).sort({ name: 1 }).lean();
  const counts = await Membership.aggregate([{ $match: { orgId: req.org._id, unitId: { $ne: null } } }, { $group: { _id: '$unitId', n: { $sum: 1 } } }]);
  res.json({ units: units.map(u => ({ id: u._id, name: u.name, kind: u.kind, members: counts.find(c => String(c._id) === String(u._id))?.n || 0 })) });
}));
router.post('/units', admin, wrap(async (req, res) => {
  const name = str(req.body.name, 80);
  if (!name) fail(400, 'Name is required');
  if (await Unit.exists({ orgId: req.org._id, name })) fail(409, 'That name already exists');
  const unit = await Unit.create({ orgId: req.org._id, name, kind: str(req.body.kind, 30) || 'unit' });
  await audit(req.org._id, req.user._id, 'unit.create', name);
  res.status(201).json({ id: unit._id });
}));
router.delete('/units/:id', admin, wrap(async (req, res) => {
  const unit = await Unit.findOneAndDelete({ _id: req.params.id, orgId: req.org._id });
  if (!unit) fail(404, 'Unit not found');
  await Membership.updateMany({ orgId: req.org._id, unitId: unit._id }, { $unset: { unitId: 1 } });
  await audit(req.org._id, req.user._id, 'unit.delete', unit.name);
  res.json({ message: 'Removed' });
}));

router.get('/audit', requireOrgRole('admin', 'analyst'), wrap(async (req, res) => {
  const { skip, limit, page: p } = page(req.query);
  const filter = { orgId: req.org._id };
  if (str(req.query.q)) filter.action = new RegExp(escapeRegex(str(req.query.q, 60)), 'i');
  const [rows, total] = await Promise.all([
    AuditLog.find(filter).populate('actorId', 'name').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  res.json({ total, page: p, limit, entries: rows.map(a => ({ id: a._id, at: a.createdAt, actor: a.actorId?.name || 'System', action: a.action, target: a.target, details: a.details })) });
}));

router.get('/integrations', admin, wrap(async (req, res) => {
  const rows = await Integration.find({ orgId: req.org._id }).select('-keyHash').lean();
  res.json({ integrations: rows });
}));
router.post('/integrations', admin, wrap(async (req, res) => {
  const name = str(req.body.name, 60).replace(/[^\w .-]/g, '');
  if (!name) fail(400, 'Name is required');
  const apiKey = `uasp_${crypto.randomBytes(24).toString('base64url')}`;
  const row = await Integration.create({ orgId: req.org._id, name, kind: oneOf(req.body.kind, ['server-logs', 'endpoint', 'siem', 'ids', 'api'], 'api'), keyHash: sha(apiKey) });
  await audit(req.org._id, req.user._id, 'integration.create', name);
  res.status(201).json({ id: row._id, apiKey }); // shown once; only its hash is stored
}));
router.patch('/integrations/:id', admin, wrap(async (req, res) => {
  const row = await Integration.findOneAndUpdate({ _id: req.params.id, orgId: req.org._id }, { enabled: !!req.body.enabled });
  if (!row) fail(404, 'Not found');
  await audit(req.org._id, req.user._id, 'integration.toggle', row.name, { enabled: !!req.body.enabled });
  res.json({ message: 'Updated' });
}));

module.exports = router;
