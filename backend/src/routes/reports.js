const router = require('express').Router();
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const P = require('../models/platform');
const { protect, orgContext, requireOrgRole } = require('../middleware/auth');
const { wrap, fail, str, oneOf, sendCsv } = require('../utils/http');
const { labelsFor } = require('../config/labels');
const { attendanceFilter, attendanceRows, summarise } = require('../services/reports');
const { ENROLLED } = require('../services/participants');

router.use(protect, orgContext);
const day = d => new Date(d).toISOString().slice(0, 10);
const count = (rows, key) => rows.reduce((m, r) => { const k = key(r); m[k] = (m[k] || 0) + 1; return m; }, {});

// Platform overview, shaped by the caller's role.
router.get('/overview', wrap(async (req, res) => {
  const orgId = req.org._id;
  const role = req.membership.role;
  const isSecurity = ['admin', 'analyst'].includes(role);
  const mine = role === 'participant';
  const since = new Date(Date.now() - 14 * 86400e3);
  let sessionFilter = { orgId, synthetic: { $ne: true } };
  if (role === 'creator') sessionFilter.teacherId = req.user._id;
  if (mine) sessionFilter.sessionId = { $in: await P.SessionParticipant.find({ orgId, userId: req.user._id }).distinct('sessionId') };
  const sessions = await Session.find(sessionFilter).sort({ createdAt: -1 }).limit(200).lean();
  const attendance = await Attendance.find({ orgId, synthetic: { $ne: true }, date: { $gte: since }, ...(mine ? { studentId: req.user._id } : role === 'creator' ? { teacherId: req.user._id } : {}) }).select('date status').lean();
  const byDay = Array.from({ length: 14 }, (_, i) => {
    const d = day(Date.now() - (13 - i) * 86400e3);
    return { day: d, present: attendance.filter(a => day(a.date) === d && a.status === 'present').length, absent: attendance.filter(a => day(a.date) === d && a.status === 'absent').length };
  });
  const live = sessions.filter(s => s.state !== 'ended');
  const registered = await P.SessionParticipant.countDocuments({ sessionId: { $in: live.map(s => s.sessionId) }, status: { $in: ENROLLED } });
  const out = {
    org: { name: req.org.name, type: req.org.type, isDemo: req.org.isDemo }, role,
    sessions: { total: sessions.length, live: sessions.filter(s => s.state === 'live').length, open: sessions.filter(s => s.state === 'open').length, registeredInOpen: registered, recent: sessions.slice(0, 6).map(s => ({ sessionId: s.sessionId, title: s.title, state: s.state, createdAt: s.createdAt })) },
    attendanceByDay: byDay,
  };
  if (isSecurity) {
    const [devices, incidents, timeline, research, members] = await Promise.all([
      P.DeviceProfile.find({ orgId }).select('level online synthetic').lean(),
      P.Incident.find({ orgId, status: { $nin: ['Resolved', 'False Positive'] } }).sort({ openedAt: -1 }).limit(6).lean(),
      P.SecurityEvent.find({ orgId, severity: { $ne: 'informational' } }).populate('userId', 'name').sort({ ts: -1 }).limit(8).lean(),
      P.ResearchRun.find({ orgId, status: 'complete' }).sort({ createdAt: -1 }).limit(3).lean(),
      P.Membership.countDocuments({ orgId }),
    ]);
    Object.assign(out, {
      members,
      devices: { total: devices.length, online: devices.filter(d => d.online).length, simulated: devices.filter(d => d.synthetic).length, distribution: count(devices, d => d.level) },
      incidents: incidents.map(i => ({ id: i._id, number: i.number, title: i.title, severity: i.severity, status: i.status, synthetic: i.synthetic })),
      timeline: timeline.map(e => ({ ts: e.ts, category: e.category, severity: e.severity, user: e.userId?.name, synthetic: e.synthetic })),
      research: research.map(r => ({ id: r._id, experiment: r.experiment, headline: r.results?.headline, evidenceType: r.evidenceType, createdAt: r.createdAt })),
    });
  }
  res.json(out);
}));

router.get('/attendance', requireOrgRole('admin', 'creator'), wrap(async (req, res) => {
  const groupBy = oneOf(req.query.groupBy, ['session', 'participant', 'unit'], 'session');
  const own = req.membership.role === 'creator' ? { teacherId: req.user._id } : {};
  const rows = await attendanceRows(req.org._id, attendanceFilter(req, own));
  const sessions = await Session.find({ sessionId: { $in: rows.map(r => r.sessionId) } }).select('sessionId title startedAt').lean();
  const title = new Map(sessions.map(s => [s.sessionId, s.title]));
  const keys = {
    session: r => ({ id: r.sessionId, name: title.get(r.sessionId) || r.subject, detail: day(r.date) }),
    participant: r => ({ id: String(r.userId), name: r.name, detail: r.identifier }),
    unit: r => ({ id: r.class, name: r.class, detail: '' }),
  };
  const { group, overall } = summarise(rows);
  const data = group(keys[groupBy]);
  if (req.query.format === 'csv') return sendCsv(res, `attendance-by-${groupBy}`, ['Name', 'Detail', 'Records', 'Present', 'Percentage'], data.map(d => [d.name, d.detail, d.total, d.present, d.percentage]));
  res.json({ groupBy, overall, rows: data });
}));

router.get('/security', requireOrgRole('admin', 'analyst'), wrap(async (req, res) => {
  const data = oneOf(req.query.data, ['real', 'simulated'], 'real');
  const q = { orgId: req.org._id, synthetic: data === 'simulated' };
  const [events, alerts, incidents, devices] = await Promise.all([
    P.SecurityEvent.find(q).select('ts severity category userId deviceId').sort({ ts: -1 }).limit(20000).lean(),
    P.Alert.find(q).select('severity classification detectedAt eventIds').lean(),
    P.Incident.find(q).sort({ openedAt: -1 }).lean(),
    P.DeviceProfile.find(q).populate('userId', 'name').sort({ trust: 1 }).lean(),
  ]);
  const responded = incidents.filter(i => i.firstResponseAt);
  const closed = incidents.filter(i => ['Resolved', 'False Positive'].includes(i.status));
  const falsePositives = incidents.filter(i => i.status === 'False Positive').length;
  const report = {
    data, eventCount: events.length,
    severity: count(events, e => e.severity), categories: count(events, e => e.category),
    alertTypes: count(alerts, a => a.classification),
    eventsByDay: count(events, e => day(e.ts)),
    affectedAccounts: new Set(events.filter(e => e.severity !== 'informational').map(e => String(e.userId))).size,
    affectedDevices: new Set(events.filter(e => e.severity !== 'informational' && e.deviceId).map(e => String(e.deviceId))).size,
    incidents: incidents.map(i => ({ number: i.number, title: i.title, severity: i.severity, status: i.status, openedAt: i.openedAt, firstResponseAt: i.firstResponseAt, closedAt: i.closedAt, resolution: i.resolution })),
    meanResponseMinutes: responded.length ? Math.round(responded.reduce((s, i) => s + (i.firstResponseAt - i.openedAt), 0) / responded.length / 6000) / 10 : null,
    falsePositives, closedIncidents: closed.length,
    devices: devices.map(d => ({ user: d.userId?.name, label: d.label, trust: d.trust, level: d.level })),
  };
  if (req.query.format === 'csv') {
    if (req.query.table === 'devices') return sendCsv(res, 'device-trust', ['Account', 'Device', 'Trust', 'Level'], report.devices.map(d => [d.user, d.label, d.trust, d.level]));
    return sendCsv(res, 'incidents', ['Number', 'Title', 'Severity', 'Status', 'Opened', 'First response', 'Closed', 'Resolution'], report.incidents.map(i => [i.number, i.title, i.severity, i.status, i.openedAt, i.firstResponseAt, i.closedAt, i.resolution]));
  }
  res.json(report);
}));

module.exports = router;
