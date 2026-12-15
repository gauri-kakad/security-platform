/** Authorized, audited, application-level response actions. Nothing here touches a network. */
const { Membership, AuthSession, DeviceProfile, ResponseAction, Incident } = require('../models/platform');
const sockets = require('../sockets/socketManager');
const events = require('./events');
const { audit, notify } = require('./audit');
const { fail, str, oneOf } = require('../utils/http');

const ACTIONS = ['revoke_session', 'require_reauth', 'restrict_access', 'suspend_account', 'restore_access', 'notify_admin'];

async function revokeSessions(userId, reason) {
  const live = await AuthSession.find({ userId, revokedAt: null });
  for (const s of live) {
    await AuthSession.updateOne({ _id: s._id }, { revokedAt: new Date(), revokedReason: reason });
    sockets.disconnectAuthSession(s.jti);
  }
  return live.length;
}

async function perform({ orgId, actor, actorRole, body }) {
  const type = oneOf(body.type, ACTIONS);
  const reason = str(body.reason, 500);
  if (!type) fail(400, 'Unknown action');
  if (reason.length < 5) fail(400, 'Record a reason (at least 5 characters)');
  if (['suspend_account', 'restore_access'].includes(type) && actorRole !== 'admin') fail(403, 'Only an administrator can suspend or restore accounts');

  const incident = body.incidentId ? await Incident.findOne({ _id: str(body.incidentId, 24), orgId }) : null;
  let membership = null;
  if (type !== 'notify_admin') {
    membership = await Membership.findOne({ orgId, userId: str(body.userId, 24) });
    if (!membership) fail(404, 'That account is not a member of this organization');
    if (type !== 'restore_access' && String(membership.userId) === String(actor._id)) fail(400, 'You cannot apply this action to yourself');
    if (membership.role === 'admin' && actorRole !== 'admin') fail(403, 'Only an administrator can act on an administrator');
  }

  let detail = '';
  let synthetic = incident?.synthetic || false;
  const userId = membership?.userId;
  if (type === 'revoke_session') {
    // Login sessions are account-wide, so revocation is limited to accounts whose only organization is this one.
    if ((await Membership.countDocuments({ userId })) > 1) {
      detail = 'Account belongs to several organizations; re-authentication required instead of global sign-out';
      await DeviceProfile.updateMany({ orgId, userId }, { reauthRequired: true });
    } else detail = `${await revokeSessions(userId, reason)} login session(s) revoked`;
  }
  if (type === 'require_reauth') {
    const r = await DeviceProfile.updateMany({ orgId, userId }, { reauthRequired: true });
    detail = `${r.modifiedCount} device(s) must re-authenticate`;
  }
  if (type === 'restrict_access') {
    const minutes = Math.min(Math.max(parseInt(body.minutes, 10) || 60, 5), 10080);
    membership.status = 'restricted';
    membership.restrictedUntil = new Date(Date.now() + minutes * 60e3);
    detail = `Restricted for ${minutes} minutes`;
  }
  if (type === 'suspend_account') { membership.status = 'suspended'; detail = 'Suspended in this organization'; }
  if (type === 'restore_access') {
    membership.status = 'active';
    membership.restrictedUntil = undefined;
    await DeviceProfile.updateMany({ orgId, userId }, { reauthRequired: false });
    await ResponseAction.updateMany({ orgId, targetUserId: userId, type: { $in: ['restrict_access', 'suspend_account', 'require_reauth'] }, reversedAt: null }, { reversedAt: new Date(), reversedBy: actor._id });
    detail = 'Access restored after review';
  }
  if (type === 'notify_admin') {
    const admins = await Membership.find({ orgId, role: 'admin' }).lean();
    for (const a of admins) await notify(a.userId, orgId, `${actor.name}: ${reason}`, incident ? `/incidents/${incident._id}` : '/threats');
    detail = `${admins.length} administrator(s) notified`;
  }
  if (membership?.isModified()) await membership.save();
  if (userId) {
    synthetic ||= !!(await DeviceProfile.exists({ orgId, userId, synthetic: true }));
    if (type !== 'revoke_session') await notify(userId, orgId, `Security action on your account: ${detail}`, '/privacy');
  }

  const action = await ResponseAction.create({ orgId, type, targetUserId: userId, incidentId: incident?._id, reason, performedBy: actor._id, detail, synthetic });
  await audit(orgId, actor._id, `response.${type}`, userId || '', { reason, detail, incidentId: incident?._id });
  if (incident) {
    incident.timeline.push({ by: actor._id, text: `Action: ${type.replace(/_/g, ' ')} - ${detail}. Reason: ${reason}` });
    incident.firstResponseAt ||= new Date();
    await incident.save();
  }
  if (userId) {
    const devices = await DeviceProfile.find({ orgId, userId }).select('_id').lean();
    for (const d of devices) await events.updateTrust(d._id, `response:${type}`);
  }
  return action;
}

module.exports = { perform, revokeSessions, ACTIONS };
