const Attendance = require('../models/Attendance');
const { Membership } = require('../models/platform');
const { str } = require('../utils/http');

function attendanceFilter(req, extra) {
  const { subject, class: cls, startDate, endDate, date, sessionId, status } = req.query;
  const filter = { orgId: req.org._id, synthetic: { $ne: true }, ...extra };
  if (str(subject)) filter.subject = str(subject, 120);
  if (str(cls)) filter.class = str(cls, 80);
  if (str(sessionId)) filter.sessionId = str(sessionId, 64);
  if (['present', 'absent'].includes(status)) filter.status = status;
  const day = v => { const d = new Date(str(v)); return Number.isNaN(+d) ? null : d; };
  const from = day(date || startDate);
  const to = day(date || endDate);
  if (from) filter.date = { ...filter.date, $gte: new Date(from.setUTCHours(0, 0, 0, 0)) };
  if (to) filter.date = { ...filter.date, $lte: new Date(to.setUTCHours(23, 59, 59, 999)) };
  return filter;
}

async function attendanceRows(orgId, filter, limit = 5000) {
  const records = await Attendance.find(filter).populate('studentId', 'name email').sort({ date: -1 }).limit(limit).lean();
  const members = await Membership.find({ orgId }).select('userId identifier').lean();
  const ids = new Map(members.map(m => [String(m.userId), m.identifier]));
  return records.map(r => ({ ...r, userId: r.studentId?._id, name: r.studentId?.name || 'Deleted account', identifier: ids.get(String(r.studentId?._id)) || '', studentId: undefined }));
}

function summarise(records) {
  const group = key => {
    const map = {};
    records.forEach(r => {
      const k = key(r);
      map[k.id] ||= { ...k, total: 0, present: 0 };
      map[k.id].total++;
      if (r.status === 'present') map[k.id].present++;
    });
    return Object.values(map).map(d => ({ ...d, percentage: Math.round((d.present / d.total) * 100) }));
  };
  const present = records.filter(r => r.status === 'present').length;
  return {
    subjectStats: group(r => ({ id: `${r.class}||${r.subject}`, class: r.class, subject: r.subject })),
    overall: { total: records.length, present, percentage: records.length ? Math.round((present / records.length) * 100) : 0 },
    group,
  };
}

module.exports = { attendanceFilter, attendanceRows, summarise };
