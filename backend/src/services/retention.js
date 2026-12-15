const { SecurityEvent, Observation, TrustHistory, Notification, AuditLog } = require('../models/platform');

/** Delete telemetry older than the organization's retention period. Attendance and audit records are kept. */
async function purge(org) {
  const before = new Date(Date.now() - (org.settings?.retentionDays || 90) * 86400e3);
  const orgId = org._id;
  const [e, o, t, n] = await Promise.all([
    SecurityEvent.deleteMany({ orgId, ts: { $lt: before } }),
    Observation.deleteMany({ orgId, windowStart: { $lt: before } }),
    TrustHistory.deleteMany({ orgId, ts: { $lt: before } }),
    Notification.deleteMany({ orgId, createdAt: { $lt: before } }),
  ]);
  return { events: e.deletedCount, observations: o.deletedCount, trustHistory: t.deletedCount, notifications: n.deletedCount };
}
module.exports = { purge };
