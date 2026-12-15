/** npm run seed - creates (or recreates) the two demo organizations. Real organizations are not touched. */
const mongoose = require('mongoose');
require('../config/env');
const User = require('../models/User');
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const Student = require('../models/Student');
const P = require('../models/platform');
const participants = require('../services/participants');
const sessions = require('../services/sessions');
const events = require('../services/events');
const simulator = require('../services/simulator');

const PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';
const DEMOS = [
  {
    name: 'Demo Institute of Technology', type: 'college', joinCode: 'DEMOCOLL', domain: 'college.demo', idPrefix: 'CS24',
    admin: 'Meera Iyer', creator: ['Prof.', 'Asha Rao'], analyst: 'Dev Malhotra', units: ['CS-3A', 'CS-3B'],
    people: ['Riya Shah', 'Arjun Nair', 'Kabir Singh', 'Sana Sheikh', 'Neil Dsouza', 'Isha Patil', 'Vikram Joshi', 'Tara Menon'],
    topics: ['Data Structures - Unit 3', 'Operating Systems - Scheduling', 'Computer Networks - Routing'], subjects: ['Data Structures', 'Operating Systems', 'Computer Networks'],
  },
  {
    name: 'Demo Systems Pvt Ltd', type: 'company', joinCode: 'DEMOCORP', domain: 'company.demo', idPrefix: 'EMP10',
    admin: 'Rohan Kulkarni', creator: ['', 'Neha Verma'], analyst: 'Farah Khan', units: ['Platform', 'Operations'],
    people: ['Aman Gupta', 'Priya Das', 'John Mathew', 'Zoya Ali', 'Harsh Mehta', 'Lina George'],
    topics: ['Security awareness training', 'Sprint planning', 'Quarterly all-hands'], subjects: ['Security Training', 'Payments Revamp', 'All Hands'],
  },
];

async function removeDemo(joinCode) {
  const org = await P.Organization.findOne({ joinCode, isDemo: true });
  if (!org) return;
  await simulator.reset(org);
  const ids = await Session.find({ orgId: org._id }).distinct('sessionId');
  await P.Challenge.deleteMany({ sessionId: { $in: ids } });
  for (const m of [Session, Attendance, Student, ...Object.values(P).filter(v => v?.schema?.path?.('orgId'))]) await m.deleteMany({ orgId: org._id });
  await org.deleteOne();
}

async function seedOrg(d) {
  await removeDemo(d.joinCode);
  const org = await P.Organization.create({ name: d.name, type: d.type, joinCode: d.joinCode, isDemo: true });
  const units = [];
  for (const name of d.units) units.push(await P.Unit.create({ orgId: org._id, name, kind: d.type === 'college' ? 'class' : 'team' }));
  const make = async (local, name, role, extra = {}, title = '') => {
    const email = `${local}@${d.domain}`;
    let user = await User.findOne({ email });
    if (user && !user.isDemo) throw new Error(`${email} belongs to a non-demo account; aborting`);
    if (user) await user.deleteOne();
    user = await User.create({ name, title, email, password: PASSWORD, isDemo: true, role: role === 'participant' ? 'student' : 'teacher', rollNumber: extra.identifier });
    await P.Membership.create({ orgId: org._id, userId: user._id, role, ...extra });
    return user;
  };
  const admin = await make('admin', d.admin, 'admin');
  const creator = await make('creator', d.creator[1], 'creator', {}, d.creator[0]);
  await make('analyst', d.analyst, 'analyst');
  const people = [];
  for (const [i, name] of d.people.entries()) {
    people.push(await make(i === 0 ? 'participant' : `participant${i + 1}`, name, 'participant', { identifier: `${d.idPrefix}${String(i + 1).padStart(3, '0')}`, unitId: units[i % 2]._id }));
  }

  // Past sessions with seeded attendance (marked synthetic: false inside a demo organization).
  for (let k = 0; k < 6; k++) {
    const when = new Date(Date.now() - (6 - k) * 2 * 86400e3);
    const s = await sessions.create({ org, creator, body: { class: d.units[k % 2], subject: d.subjects[k % 3], title: d.topics[k % 3] } });
    Object.assign(s, { state: 'ended', createdAt: when, startedAt: when, endedAt: new Date(+when + 3600e3), closesAt: new Date(+when + 3600e3) });
    await s.save();
    for (const [i, u] of people.entries()) {
      if (i % 2 !== k % 2) continue;
      const present = (i + k) % 5 !== 0;
      await P.SessionParticipant.create({ sessionId: s.sessionId, orgId: org._id, userId: u._id, source: 'unit', status: present ? 'active' : 'joined', joinedAt: when, registeredAt: when, attendanceStatus: present ? 'present' : 'absent', verifiedAt: present ? when : undefined, verification: { lastResult: present ? 'seeded demo record' : '' } });
      await Attendance.create({ sessionId: s.sessionId, orgId: org._id, teacherId: creator._id, studentId: u._id, class: s.class, subject: s.subject, status: present ? 'present' : 'absent', verificationMethod: present ? 'seeded-demo' : 'none', date: when, markedAt: when });
    }
  }

  // One session open for joining.
  const open = await sessions.create({ org, creator, body: { class: d.units[0], subject: d.subjects[0], title: `${d.topics[0]} (open)`, durationMinutes: 480 } });
  for (const u of people.slice(1, 4)) await participants.enroll(open, u._id);

  // Devices with an ordinary activity history.
  for (const [i, u] of people.slice(0, 5).entries()) {
    const device = await P.DeviceProfile.create({ orgId: org._id, userId: u._id, deviceKey: `seed-${i}`, label: i % 2 ? 'Chrome on Android' : 'Chrome on Windows', synthetic: true });
    await P.Observation.insertMany(Array.from({ length: 30 }, (_, n) => ({ orgId: org._id, userId: u._id, deviceId: device._id, windowStart: events.windowStart(Date.now() - (n + 1) * 5 * 3600e3), requests: 6 + (n * 5 + i) % 11, logins: n % 7 === 0 ? 1 : 0, connects: 1, synthetic: true })));
    await events.recordEvent({ orgId: org._id, userId: u._id, deviceId: device._id, category: 'auth.login_success', outcome: 'success', resource: 'sign-in', synthetic: true, source: 'simulator' });
    await events.updateTrust(device._id, 'seed');
  }
  // Suspicious activity, produced by the real pipeline on dedicated simulated accounts.
  await simulator.run(org, admin._id, 'compromise_sequence');
  await simulator.run(org, admin._id, 'correlated');
  return { org: org.name, joinCode: org.joinCode, sessionCode: open.joinCode };
}

(async () => {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') throw new Error('Refusing to seed demo accounts in production. Set ALLOW_DEMO_SEED=true and a private DEMO_PASSWORD to override.');
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ultrasonic_attendance');
  await mongoose.syncIndexes().catch(() => {});
  for (const d of DEMOS) {
    const r = await seedOrg(d);
    console.log(`\n${r.org}\n  organization code : ${r.joinCode}\n  open session code : ${r.sessionCode}\n  accounts          : admin@${d.domain}, creator@${d.domain}, analyst@${d.domain}, participant@${d.domain} (participant2..)`);
  }
  console.log(`\nDemo password: ${PASSWORD}\n`);
  await mongoose.disconnect();
})().catch(e => { console.error(e.message); process.exit(1); });
