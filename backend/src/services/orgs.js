const { Organization, Membership, Invitation } = require('../models/platform');
const { fail, str, code } = require('../utils/http');
const { audit } = require('./audit');
const participants = require('./participants');
const Session = require('../models/Session');

async function createOrg(user, { name, type }) {
  const org = await Organization.create({ name: str(name, 120), type, joinCode: code(8) });
  await Membership.create({ orgId: org._id, userId: user._id, role: 'admin' });
  await audit(org._id, user._id, 'organization.create', org._id);
  return org;
}

// An organization code only ever grants the participant role.
async function joinOrg(user, { code: c, identifier }) {
  const org = await Organization.findOne({ joinCode: str(c, 20).toUpperCase() });
  if (!org) fail(404, 'No organization matches that code');
  if (await Membership.exists({ orgId: org._id, userId: user._id })) fail(409, 'You are already a member');
  await Membership.create({ orgId: org._id, userId: user._id, role: 'participant', identifier: str(identifier, 60) });
  await audit(org._id, user._id, 'organization.join', user._id);
  return org;
}

async function acceptInvite(user, invite, identifier) {
  let m = await Membership.findOne({ orgId: invite.orgId, userId: user._id });
  m ||= await Membership.create({ orgId: invite.orgId, userId: user._id, role: invite.role, identifier: invite.identifier || str(identifier, 60) });
  if (invite.sessionId) {
    const session = await Session.findOne({ sessionId: invite.sessionId });
    if (session && session.state !== 'ended') {
      // Using a session invitation code is the person's explicit join. Attendance is not affected.
      const { row } = await participants.enroll(session, user._id, { status: 'joined', source: 'invite' });
      await participants.broadcast(session.sessionId, row._id, 'joined');
    }
  }
  invite.status = 'accepted';
  invite.acceptedBy = user._id;
  await invite.save();
  await audit(invite.orgId, user._id, 'invitation.accept', invite.sessionId || invite.orgId);
  return m;
}

module.exports = { createOrg, joinOrg, acceptInvite };
