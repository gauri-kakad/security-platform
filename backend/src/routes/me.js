const router = require('express').Router();
const P = require('../models/platform');
const { protect, orgContext } = require('../middleware/auth');
const { wrap } = require('../utils/http');
const { COMPONENT_NAMES } = require('../intelligence/scoring');

router.use(protect);
router.get('/notifications', wrap(async (req, res) => {
  const [rows, unread] = await Promise.all([
    P.Notification.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(30).lean(),
    P.Notification.countDocuments({ userId: req.user._id, readAt: null }),
  ]);
  res.json({ unread, notifications: rows });
}));
router.post('/notifications/read', wrap(async (req, res) => {
  await P.Notification.updateMany({ userId: req.user._id, readAt: null }, { readAt: new Date() });
  res.json({ message: 'ok' });
}));

// What this application holds about the caller, and what it deliberately does not collect.
router.get('/privacy', orgContext, wrap(async (req, res) => {
  const devices = await P.DeviceProfile.find({ orgId: req.org._id, userId: req.user._id }).sort({ lastSeen: -1 }).lean();
  const events = await P.SecurityEvent.find({ orgId: req.org._id, userId: req.user._id }).sort({ ts: -1 }).limit(25).lean();
  res.json({
    telemetryEnabled: req.org.settings.collectTelemetry !== false, retentionDays: req.org.settings.retentionDays,
    thisDeviceId: req.device?._id, componentNames: COMPONENT_NAMES, status: req.membership.status,
    devices: devices.map(d => ({ id: d._id, label: d.label, firstSeen: d.firstSeen, lastSeen: d.lastSeen, trust: d.trust, level: d.level, reasons: d.breakdown?.reasons || [], reauthRequired: d.reauthRequired })),
    events: events.map(e => ({ eventId: e.eventId, ts: e.ts, category: e.category, outcome: e.outcome })),
    collected: ['Sign-in successes and failures', 'Request counts per 10-minute window', 'Refused (unauthorized) requests', 'Real-time connection events', 'A random device identifier created by this app, plus browser and operating system family', 'A salted hash of the network address', 'Attendance verification results and signal measurements'],
    notCollected: ['Files, contacts, messages or browsing history', 'Installed applications', 'MAC address, IMEI or other hardware identifiers', 'Microphone audio (analysed in the browser, never uploaded)', 'Location'],
  });
}));

module.exports = router;
