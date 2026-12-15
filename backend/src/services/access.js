/** Authorization checks shared by REST routes and sockets. */
const mongoose = require('mongoose');
const Session = require('../models/Session');
const { Membership, SessionParticipant, DeviceProfile, Organization } = require('../models/platform');
const events = require('./events');

const activeMembership = (userId, orgId) => Membership.findOne({ userId, orgId, status: { $ne: 'suspended' } }).lean();

async function canManage(userId, sessionId) {
  const s = await Session.findOne({ sessionId }).select('teacherId orgId').lean();
  if (!s) return false;
  const m = await activeMembership(userId, s.orgId);
  return !!m && (m.role === 'admin' || (m.role === 'creator' && String(s.teacherId) === String(userId)));
}

async function isParticipant(userId, sessionId) {
  const p = await SessionParticipant.findOne({ sessionId, userId, status: { $in: ['joined', 'active'] } }).lean();
  return !!p && !!(await activeMembership(userId, p.orgId));
}

async function canViewSecurity(userId, orgId) {
  if (!mongoose.isValidObjectId(orgId)) return false;
  const m = await activeMembership(userId, orgId);
  return !!m && ['admin', 'analyst'].includes(m.role);
}

async function devicesOfSocket(socket) {
  if (!socket.deviceKey) return [];
  return DeviceProfile.find({ userId: socket.userId, deviceKey: socket.deviceKey });
}

async function onSocketConnect(socket) {
  for (const d of await devicesOfSocket(socket)) {
    const org = await Organization.findById(d.orgId).lean();
    if (org?.settings?.collectTelemetry === false) continue;
    await DeviceProfile.updateOne({ _id: d._id }, { online: true, lastSeen: new Date() });
    await events.observe({ orgId: d.orgId, userId: d.userId, deviceId: d._id }, { connects: 1 });
    events.recordEvent({ orgId: d.orgId, userId: d.userId, deviceId: d._id, category: 'device.connected', outcome: 'connected' }).catch(() => {});
  }
}

async function onSocketDisconnect(socket) {
  for (const d of await devicesOfSocket(socket)) await DeviceProfile.updateOne({ _id: d._id }, { online: false, lastSeen: new Date() });
}

async function recordSocketDenial(socket, sessionId) {
  const s = await Session.findOne({ sessionId }).select('orgId').lean();
  const m = s ? await activeMembership(socket.userId, s.orgId) : await Membership.findOne({ userId: socket.userId }).lean();
  if (!m) return; // never write into an organization the user does not belong to
  const [d] = (await devicesOfSocket(socket)).filter(x => String(x.orgId) === String(m.orgId));
  await events.recordEvent({ orgId: m.orgId, userId: socket.userId, deviceId: d?._id, sessionRef: sessionId, category: 'access.denied', severity: 'low', resource: 'socket session room', outcome: 'denied' });
}

module.exports = { canManage, isParticipant, canViewSecurity, onSocketConnect, onSocketDisconnect, recordSocketDenial, activeMembership };
