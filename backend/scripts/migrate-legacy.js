// Upgrade a database from the original v3 app: gives each old teacher an organization and links
// roster students, sessions and attendance. Safe to run twice. Back up the database first.
const mongoose = require('mongoose');
require('../src/config/env');
const User = require('../src/models/User');
const Session = require('../src/models/Session');
const Attendance = require('../src/models/Attendance');
const Student = require('../src/models/Student');
const P = require('../src/models/platform');
const { code } = require('../src/utils/http');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ultrasonic_attendance');
  // The original schema had a database-wide unique roll number; drop it.
  await Student.collection.dropIndex('rollNumber_1').then(() => console.log('Dropped old rollNumber index')).catch(() => {});
  const name = process.argv[2] || 'My Institution';
  const type = process.argv[3] === 'company' ? 'company' : 'college';
  const teachers = await User.find({ role: 'teacher' });
  if (!teachers.length) return console.log('No legacy teachers found.') || mongoose.disconnect();
  let org = await P.Organization.findOne({ name, type });
  org ||= await P.Organization.create({ name, type, joinCode: code(8) });
  const member = (userId, role, identifier = '') => P.Membership.updateOne({ orgId: org._id, userId }, { $setOnInsert: { role, identifier } }, { upsert: true });
  for (const [i, t] of teachers.entries()) {
    if (await P.Membership.exists({ userId: t._id, orgId: { $ne: org._id } })) continue;
    await member(t._id, i === 0 ? 'admin' : 'creator');
    await Student.updateMany({ teacherId: t._id, orgId: null }, { orgId: org._id });
    await Session.updateMany({ teacherId: t._id, orgId: null }, { orgId: org._id, state: 'ended', isActive: false });
    await Attendance.updateMany({ teacherId: t._id, orgId: null }, { orgId: org._id });
  }
  for (const s of await User.find({ role: 'student' })) {
    if (!(await P.Membership.exists({ userId: s._id, orgId: { $ne: org._id } }))) await member(s._id, 'participant', s.rollNumber || '');
  }
  console.log(`Migrated into "${name}" (${type}). Organization code: ${org.joinCode}. The first teacher is its administrator.`);
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
