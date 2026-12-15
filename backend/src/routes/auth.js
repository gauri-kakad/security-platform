const router = require('express').Router();
const User = require('../models/User');
const { Membership, Organization, Invitation, AuthSession, DeviceProfile } = require('../models/platform');
const { protect, issueToken, deviceFor, ipHash, deviceKeyOf } = require('../middleware/auth');
const { wrap, fail, str, isEmail, code, oneOf } = require('../utils/http');
const { labelsFor } = require('../config/labels');
const events = require('../services/events');
const sockets = require('../sockets/socketManager');
const orgService = require('../services/orgs');
const participants = require('../services/participants');

const publicUser = u => ({ id: u._id, name: u.name, title: u.title, email: u.email, role: u.role, rollNumber: u.rollNumber, class: u.class });

async function memberships(userId) {
  const rows = await Membership.find({ userId }).populate('orgId').lean();
  return rows.filter(m => m.orgId).map(m => ({
    orgId: m.orgId._id, name: m.orgId.name, type: m.orgId.type, role: m.role, status: m.status, identifier: m.identifier, unitId: m.unitId,
    labels: labelsFor(m.orgId), isDemo: m.orgId.isDemo,
    joinCode: m.role === 'admin' ? m.orgId.joinCode : undefined,
  }));
}

/** Record an authentication event in every organization the account belongs to. */
async function authEvent(req, user, category, severity, outcome) {
  for (const m of await Membership.find({ userId: user._id })) {
    const org = await Organization.findById(m.orgId);
    let device = null;
    if (category === 'auth.login_failure') {
      // An unauthenticated request never creates a device profile.
      device = deviceKeyOf(req) ? await DeviceProfile.findOne({ orgId: org._id, userId: user._id, deviceKey: deviceKeyOf(req) }) : null;
    } else device = await deviceFor(org, user._id, req);
    if (device && category.startsWith('auth.login')) await events.observe({ orgId: org._id, userId: user._id, deviceId: device._id }, { logins: 1 });
    await events.recordEvent({ orgId: org._id, userId: user._id, deviceId: device?._id, category, severity, outcome, resource: 'sign-in', metadata: { ipHash: ipHash(req.ip) } });
  }
}

router.post('/register', wrap(async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 100);
  const email = str(b.email, 160).toLowerCase();
  const password = typeof b.password === 'string' ? b.password : '';
  if (!name || !email || !password) fail(400, 'Name, email and password are required');
  if (!isEmail(email)) fail(400, 'Invalid email address');
  if (password.length < 6 || password.length > 128) fail(400, 'Password must be 6 to 128 characters');
  if (b.role && !['teacher', 'student'].includes(b.role)) fail(400, 'Role must be teacher or student');
  if (await User.exists({ email })) fail(400, 'An account with this email already exists');

  // Validate the organization choice before creating anything.
  const mode = oneOf(b.mode, ['create_org', 'join_org', 'invite', 'none'], 'none');
  if (mode === 'create_org' && (!str(b.orgName) || !['college', 'company'].includes(b.orgType))) fail(400, 'Organization name and type are required');
  if (mode === 'join_org' && !(await Organization.exists({ joinCode: str(b.orgCode, 20).toUpperCase() }))) fail(404, 'No organization matches that code');
  let invite = null;
  if (mode === 'invite') {
    invite = await Invitation.findOne({ code: str(b.inviteCode, 32).toUpperCase(), status: 'pending', expiresAt: { $gt: new Date() } });
    if (!invite) fail(404, 'That invitation is invalid or has expired');
    if (invite.email && invite.email !== email) fail(403, 'This invitation was issued to a different email address');
  }

  const user = await User.create({
    name, email, password, title: str(b.title, 20), role: b.role || 'student', rollNumber: str(b.identifier || b.rollNumber, 60),
    class: str(b.class, 80), subjects: Array.isArray(b.subjects) ? b.subjects.map(s => str(s, 80)).filter(Boolean).slice(0, 30) : [],
  });
  if (mode === 'create_org') await orgService.createOrg(user, { name: b.orgName, type: b.orgType });
  if (mode === 'join_org') await orgService.joinOrg(user, { code: b.orgCode, identifier: b.identifier || b.rollNumber });
  if (invite) await orgService.acceptInvite(user, invite, b.identifier);

  const token = await issueToken(user, req);
  res.status(201).json({ token, user: publicUser(user), memberships: await memberships(user._id) });
}));

router.post('/login', wrap(async (req, res) => {
  const email = str(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) fail(400, 'Email and password are required');
  const user = await User.findOne({ email });
  if (!user || user.loginDisabled || !(await user.matchPassword(password))) {
    if (user) await authEvent(req, user, 'auth.login_failure', 'low', 'failed');
    return res.status(401).json({ message: 'Invalid email or password' }); // no account enumeration
  }
  const token = await issueToken(user, req);
  await authEvent(req, user, 'auth.login_success', 'informational', 'success');
  res.json({ token, user: publicUser(user), memberships: await memberships(user._id) });
}));

router.get('/me', protect, wrap(async (req, res) => {
  res.json({ user: publicUser(req.user), memberships: await memberships(req.user._id) });
}));

router.post('/reauth', protect, wrap(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!(await user.matchPassword(req.body?.password || ''))) {
    await authEvent(req, user, 'auth.login_failure', 'low', 'failed re-authentication');
    fail(400, 'Incorrect password');
  }
  const key = deviceKeyOf(req);
  if (key) await DeviceProfile.updateMany({ userId: user._id, deviceKey: key }, { reauthRequired: false });
  await authEvent(req, user, 'auth.reauth_success', 'informational', 'success');
  for (const d of await DeviceProfile.find({ userId: user._id, deviceKey: key })) await events.updateTrust(d._id, 'reauthentication');
  res.json({ message: 'Identity confirmed' });
}));

router.post('/logout', protect, wrap(async (req, res) => {
  await AuthSession.updateOne({ _id: req.authSession._id }, { revokedAt: new Date(), revokedReason: 'logout' });
  sockets.disconnectAuthSession(req.authSession.jti);
  res.json({ message: 'Signed out' });
}));

module.exports = router;
module.exports.memberships = memberships;
