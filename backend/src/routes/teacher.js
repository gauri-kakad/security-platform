// Original roster and analytics endpoints, now scoped to the creator and organization.
const router = require('express').Router();
const Student = require('../models/Student');
const Attendance = require('../models/Attendance');
const { Unit } = require('../models/platform');
const { protect, orgContext, requireOrgRole } = require('../middleware/auth');
const { wrap, fail, str } = require('../utils/http');
const { audit } = require('../services/audit');
const { attendanceFilter, attendanceRows, summarise } = require('../services/reports');

router.use(protect, orgContext, requireOrgRole('creator', 'admin'));
const own = req => ({ teacherId: req.user._id, orgId: req.org._id });
const fields = b => {
  const out = {};
  for (const [k, max] of [['name', 100], ['rollNumber', 60], ['class', 80], ['email', 160], ['phone', 30]]) if (b[k] !== undefined) out[k] = str(b[k], max);
  if (b.subjects !== undefined) out.subjects = (Array.isArray(b.subjects) ? b.subjects : String(b.subjects).split(',')).map(s => str(s, 80)).filter(Boolean);
  return out;
};

router.get('/classes', wrap(async (req, res) => {
  const students = await Student.find(own(req)).lean();
  const units = await Unit.find({ orgId: req.org._id }).lean();
  const subjects = await Attendance.find({ teacherId: req.user._id, orgId: req.org._id }).distinct('subject');
  res.json({
    classes: [...new Set([...students.map(s => s.class), ...units.map(u => u.name)])].filter(Boolean).sort(),
    rosterClasses: [...new Set(students.map(s => s.class))].sort(),
    subjects: [...new Set([...students.flatMap(s => s.subjects || []), ...subjects])].filter(Boolean).sort(),
  });
}));
router.get('/students', wrap(async (req, res) => {
  const filter = own(req);
  if (str(req.query.class)) filter.class = str(req.query.class, 80);
  res.json({ students: await Student.find(filter).sort({ class: 1, rollNumber: 1 }) });
}));
router.post('/students', wrap(async (req, res) => {
  const data = fields(req.body);
  if (!data.name || !data.rollNumber || !data.class) fail(400, 'Name, roll number and class are required');
  if (await Student.exists({ ...own(req), rollNumber: data.rollNumber })) fail(400, `Roll number "${data.rollNumber}" already exists`);
  const student = await Student.create({ ...data, ...own(req) });
  await audit(req.org._id, req.user._id, 'roster.add', data.rollNumber);
  res.status(201).json({ student });
}));
router.put('/students/:id', wrap(async (req, res) => {
  const student = await Student.findOneAndUpdate({ _id: req.params.id, ...own(req) }, fields(req.body), { new: true, runValidators: true });
  if (!student) fail(404, 'Student not found');
  await audit(req.org._id, req.user._id, 'roster.update', student.rollNumber);
  res.json({ student });
}));
router.delete('/students/:id', wrap(async (req, res) => {
  const student = await Student.findOneAndDelete({ _id: req.params.id, ...own(req) });
  if (!student) fail(404, 'Student not found');
  await audit(req.org._id, req.user._id, 'roster.delete', student.rollNumber);
  res.json({ message: 'Student deleted' });
}));
router.get('/analytics', wrap(async (req, res) => {
  const rows = await attendanceRows(req.org._id, attendanceFilter(req, { teacherId: req.user._id }));
  const { group } = summarise(rows);
  const stats = group(r => ({ id: String(r.userId), studentId: r.userId, name: r.name, rollNumber: r.identifier, class: r.class }));
  res.json({ stats, total: rows.length });
}));

module.exports = router;
