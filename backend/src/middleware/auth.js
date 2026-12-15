const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const User = require('../models/User');
const { Membership, AuthSession, DeviceProfile, Organization } = require('../models/platform');
const env = require('../config/env');
const { wrap, fail, str, sha } = require('../utils/http');
const events = require('../services/events');

const ipHash = ip => sha(`${env.jwtSecret}:${ip || ''}`).slice(0, 16); // raw addresses are not stored
const deviceKeyOf = req => str(req.headers['x-device-key'], 64).replace(/[^a-zA-Z0-9-]/g, '');

function deviceLabel(ua = '') {
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Unknown OS';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'client';
  return `${br} on ${os}`;
}

async function verifyToken(token) {
  const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
  const session = await AuthSession.findOne({ jti: decoded.jti, revokedAt: null }).lean();
  if (!session) throw new Error('Session revoked');
  const user = await User.findById(decoded.id).select('-password');
  if (!user) throw new Error('Unknown user');
  return { user, session };
}

async function issueToken(user, req) {
  const jti = crypto.randomUUID();
  const token = jwt.sign({ id: user._id, role: user.role, jti }, env.jwtSecret, { expiresIn: env.jwtExpiresIn });
  const { exp } = jwt.decode(token);
  await AuthSession.create({ userId: user._id, jti, deviceKey: deviceKeyOf(req), expiresAt: new Date(exp * 1000) });
  return token;
}

const protect = wrap(async (req, res, next) => {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return res.status(401).json({ message: 'Not authorized, no token' });
  try {
    const { user, session } = await verifyToken(header.slice(7));
    req.user = user;
    req.authSession = session;
  } catch {
    return res.status(401).json({ message: 'Not authorized, token failed' });
  }
  next();
});

/** Find or create this application's device profile for a member. */
async function deviceFor(org, userId, req) {
  const key = deviceKeyOf(req);
  if (!key || org.settings?.collectTelemetry === false) return null;
  const query = { orgId: org._id, userId, deviceKey: key };
  let device = await DeviceProfile.findOne(query);
  if (!device) {
    try {
      device = await DeviceProfile.create({ ...query, label: deviceLabel(req.headers['user-agent']) });
      await events.recordEvent({ orgId: org._id, userId, deviceId: device._id, category: 'device.new', outcome: 'registered', resource: device.label });
    } catch (e) {
      if (e.code !== 11000) throw e;
      device = await DeviceProfile.findOne(query);
    }
  } else if (Date.now() - device.lastSeen > 30e3) {
    await DeviceProfile.updateOne({ _id: device._id }, { lastSeen: new Date() });
  }
  return device;
}

// Per-device request counting for the burst rule (in memory) and behaviour windows (stored).
const minute = new Map();
const mismatchSeen = new Set();
const BURST_PER_MINUTE = Number(process.env.BURST_PER_MINUTE) || 120;

/** Resolve organization context from X-Org-Id (or the only membership) and collect telemetry. */
const orgContext = wrap(async (req, res, next) => {
  const requested = str(req.headers['x-org-id'], 24);
  const memberships = await Membership.find({ userId: req.user._id }).lean();
  const membership = requested ? memberships.find(m => String(m.orgId) === requested) : memberships[0];
  if (!membership) fail(403, requested ? 'You are not a member of this organization' : 'Join or create an organization first', 'NO_ORG');
  if (membership.status === 'suspended') fail(403, 'Your access to this organization is suspended', 'SUSPENDED');
  req.membership = membership;
  req.org = await Organization.findById(membership.orgId);
  req.device = await deviceFor(req.org, req.user._id, req);
  req.ipHash = ipHash(req.ip);

  const ctx = { orgId: req.org._id, userId: req.user._id, deviceId: req.device?._id, sessionRef: undefined };
  if (req.device) {
    const pair = `${req.authSession.jti}:${req.device.deviceKey}`;
    if (req.authSession.deviceKey && req.authSession.deviceKey !== req.device.deviceKey && !mismatchSeen.has(pair)) {
      mismatchSeen.add(pair); // one event per token and device, not one per request
      await events.recordEvent({ ...ctx, category: 'session.device_mismatch', severity: 'high', resource: req.baseUrl, outcome: 'flagged', metadata: { ipHash: req.ipHash } });
    }
    await events.observe(ctx, { requests: 1 });
    const k = `${req.device._id}:${Math.floor(Date.now() / 60000)}`;
    const n = (minute.get(k) || 0) + 1;
    minute.set(k, n);
    if (minute.size > 5000) minute.clear();
    if (n === BURST_PER_MINUTE) {
      await events.recordEvent({ ...ctx, category: 'api.request_burst', severity: 'medium', resource: 'api', outcome: 'observed', metadata: { perMinute: n, ipHash: req.ipHash } });
    }
  }
  next();
});

/** Record and reject an authorization failure. */
async function deny(req, message = 'Access denied for your role', restricted = false) {
  await events.recordEvent({
    orgId: req.org?._id, userId: req.user?._id, deviceId: req.device?._id,
    category: restricted ? 'access.restricted_resource' : 'access.denied', severity: restricted ? 'medium' : 'low',
    resource: `${req.method} ${req.baseUrl}${req.route?.path || ''}`, outcome: 'denied', metadata: { ipHash: req.ipHash },
  });
  if (req.device) await events.observe({ orgId: req.org._id, userId: req.user._id, deviceId: req.device._id }, { denied: 1 });
  fail(403, message);
}

const requireOrgRole = (...roles) => wrap(async (req, res, next) => {
  if (roles.includes(req.membership.role)) return next();
  await deny(req, 'Access denied: wrong role', roles.length === 1 && roles[0] === 'admin');
});

const requireReauthClear = (req) => {
  if (req.device?.reauthRequired) fail(403, 'Additional authentication required. Confirm your password to continue.', 'REAUTH_REQUIRED');
  const m = req.membership;
  if (m?.status === 'restricted' && (!m.restrictedUntil || m.restrictedUntil > new Date())) fail(403, 'Your access is temporarily restricted', 'RESTRICTED');
};

module.exports = { protect, orgContext, requireOrgRole, deny, issueToken, verifyToken, deviceFor, deviceKeyOf, ipHash, requireReauthClear };
