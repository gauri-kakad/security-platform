// Organization-type terminology. The UI and exports read these; nothing else hardcodes role words.
const LABELS = {
  college: {
    admin: 'College Administrator', creator: 'Teacher', participant: 'Student', analyst: 'Security Analyst',
    unit: 'Class', topic: 'Subject', session: 'Class Session', identifier: 'Student ID', record: 'Attendance Record',
  },
  company: {
    admin: 'Organization Administrator', creator: 'Manager', participant: 'Employee', analyst: 'Security Analyst',
    unit: 'Team', topic: 'Project or Meeting', session: 'Work Session', identifier: 'Employee ID', record: 'Participation Record',
  },
};
const ROLES = ['admin', 'creator', 'participant', 'analyst'];

const labelsFor = org => ({ ...LABELS[org?.type || 'college'], ...Object.fromEntries(
  Object.entries(org?.labels?.toObject?.() || org?.labels || {}).filter(([, v]) => typeof v === 'string' && v.trim())) });

module.exports = { LABELS, ROLES, labelsFor };
