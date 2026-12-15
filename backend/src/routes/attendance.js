const router = require('express').Router();
const Attendance = require('../models/Attendance');
const { protect, orgContext, requireOrgRole, requireReauthClear } = require('../middleware/auth');
const { wrap, str, sendCsv } = require('../utils/http');
const { labelsFor } = require('../config/labels');
const service = require('../services/attendance');
const { verifyLimiter } = require('../middleware/limits');
const { attendanceFilter, attendanceRows, summarise } = require('../services/reports');

router.use(protect, orgContext);

router.post('/challenge', verifyLimiter, wrap(async (req, res) => {
  requireReauthClear(req);
  const r = await service.issueChallenge({ user: req.user, sessionId: req.body.sessionId });
  res.status(r.status).json(r.body);
}));

router.post('/verify', verifyLimiter, wrap(async (req, res) => {
  requireReauthClear(req);
  const r = await service.verify({ user: req.user, body: req.body, device: req.device, ip: req.ipHash });
  res.status(r.status).json(r.body);
}));

router.get('/my', wrap(async (req, res) => {
  const filter = attendanceFilter(req, { studentId: req.user._id });
  const records = await Attendance.find(filter).sort({ date: -1 }).limit(1000).lean();
  res.json({ records, ...summarise(records) });
}));

router.get('/export', requireOrgRole('admin', 'creator'), wrap(async (req, res) => {
  const L = labelsFor(req.org);
  const own = req.membership.role === 'creator' ? { teacherId: req.user._id } : {};
  const rows = await attendanceRows(req.org._id, attendanceFilter(req, own));
  sendCsv(res, 'attendance', ['Date', L.identifier, 'Name', L.unit, L.topic, 'Status', 'Time'],
    rows.map(r => [new Date(r.date).toISOString().slice(0, 10), r.identifier, r.name, r.class, r.subject, r.status, new Date(r.date).toISOString().slice(11, 19)]));
}));

module.exports = router;
