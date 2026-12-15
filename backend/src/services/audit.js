const { AuditLog, Notification } = require('../models/platform');
const sockets = require('../sockets/socketManager');

const audit = (orgId, actorId, action, target = '', details = {}) =>
  AuditLog.create({ orgId, actorId, action, target: String(target), details });

async function notify(userId, orgId, text, link = '') {
  const n = await Notification.create({ userId, orgId, text, link });
  sockets.emitToUser(userId, 'notification:new', { id: n._id, text, link, createdAt: n.createdAt });
  return n;
}

module.exports = { audit, notify };
