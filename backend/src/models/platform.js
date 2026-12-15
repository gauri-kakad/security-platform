const mongoose = require('mongoose');
const { Schema } = mongoose;
const Id = Schema.Types.ObjectId;
const ref = (name, extra = {}) => ({ type: Id, ref: name, ...extra });
const model = (name, def, indexes = [], opts = {}) => {
  const s = new Schema(def, { timestamps: true, minimize: false, ...opts });
  indexes.forEach(([fields, o]) => s.index(fields, o));
  return mongoose.model(name, s);
};
const synthetic = { type: Boolean, default: false };

exports.Organization = model('Organization', {
  name: { type: String, required: true },
  type: { type: String, enum: ['college', 'company'], required: true },
  joinCode: { type: String, required: true, unique: true },
  labels: { type: Object, default: {} },
  settings: {
    defaultJoinPolicy: { type: String, default: 'auto' },
    defaultDurationMinutes: { type: Number, default: 60 },
    markAbsentOnClose: { type: Boolean, default: true },
    maxPatternAttempts: { type: Number, default: 2 }, // per participant per token rotation
    collectTelemetry: { type: Boolean, default: true },
    retentionDays: { type: Number, default: 90 },
    trustWeights: { B: { type: Number, default: 0.25 }, S: { type: Number, default: 0.25 }, A: { type: Number, default: 0.25 }, I: { type: Number, default: 0.25 } },
    trustHalfLifeHours: { type: Number, default: 24 },
  },
  isDemo: synthetic,
});

exports.Membership = model('Membership', {
  orgId: ref('Organization', { required: true }),
  userId: ref('User', { required: true }),
  role: { type: String, enum: ['admin', 'creator', 'participant', 'analyst'], required: true },
  identifier: { type: String, default: '' }, // student ID / employee ID
  unitId: ref('Unit'),
  status: { type: String, enum: ['active', 'restricted', 'suspended'], default: 'active' },
  restrictedUntil: Date,
}, [[{ orgId: 1, userId: 1 }, { unique: true }], [{ orgId: 1, identifier: 1 }]]);

exports.Unit = model('Unit', {
  orgId: ref('Organization', { required: true }),
  name: { type: String, required: true },
  kind: { type: String, default: 'unit' }, // class, department, team, branch
}, [[{ orgId: 1, name: 1 }, { unique: true }]]);

exports.STATUSES = ['invited', 'pending', 'joined', 'active', 'removed', 'rejected', 'invalid', 'expired'];
exports.SessionParticipant = model('SessionParticipant', {
  sessionId: { type: String, required: true },
  orgId: ref('Organization', { required: true }),
  userId: ref('User', { required: true }),
  role: { type: String, default: 'participant' },
  source: { type: String, enum: ['code', 'link', 'invite', 'manual', 'bulk', 'unit', 'roster', 'reassigned', 'legacy'], default: 'code' },
  status: { type: String, enum: exports.STATUSES, default: 'joined' }, // enrollment, NOT attendance
  registeredAt: { type: Date, default: Date.now },
  joinedAt: Date,
  attendanceStatus: { type: String, enum: ['not_verified', 'present', 'absent'], default: 'not_verified' },
  verifiedAt: Date,
  verification: { type: Object, default: {} }, // lastResult, attempts, signal metrics
  deviceId: ref('DeviceProfile'),
  synthetic,
}, [[{ sessionId: 1, userId: 1 }, { unique: true }], [{ userId: 1, createdAt: -1 }]]);

exports.Invitation = model('Invitation', {
  orgId: ref('Organization', { required: true }),
  sessionId: String,
  email: { type: String, default: '', lowercase: true },
  identifier: { type: String, default: '' },
  name: { type: String, default: '' },
  role: { type: String, default: 'participant' },
  code: { type: String, required: true, unique: true },
  status: { type: String, enum: ['pending', 'accepted', 'revoked'], default: 'pending' },
  invitedBy: ref('User'),
  acceptedBy: ref('User'),
  expiresAt: { type: Date, required: true },
  sentCount: { type: Number, default: 1 },
}, [[{ orgId: 1, sessionId: 1 }]]);

// Single-use, server-issued value bound to one participant, session and token rotation.
exports.Challenge = model('Challenge', {
  nonce: { type: String, required: true, unique: true },
  sessionId: { type: String, required: true },
  userId: ref('User', { required: true }),
  epoch: Number,
  usedAt: Date,
  expiresAt: { type: Date, required: true },
}, [[{ createdAt: 1 }, { expireAfterSeconds: 3600 }]]);

exports.AuthSession = model('AuthSession', {
  userId: ref('User', { required: true }),
  jti: { type: String, required: true, unique: true },
  deviceKey: String,
  revokedAt: Date,
  revokedReason: String,
  expiresAt: Date,
});

exports.DeviceProfile = model('DeviceProfile', {
  orgId: ref('Organization', { required: true }),
  userId: ref('User', { required: true }),
  deviceKey: { type: String, required: true }, // random id created by this application
  label: { type: String, default: 'Unknown browser' },
  firstSeen: { type: Date, default: Date.now },
  lastSeen: { type: Date, default: Date.now },
  online: { type: Boolean, default: false },
  trust: { type: Number, default: 100 },
  level: { type: String, default: 'Normal' },
  breakdown: { type: Object, default: {} },
  reauthRequired: { type: Boolean, default: false },
  synthetic,
}, [[{ orgId: 1, userId: 1, deviceKey: 1 }, { unique: true }]]);

// Behaviour observations: per-device activity counts in 10-minute windows.
exports.Observation = model('Observation', {
  orgId: ref('Organization', { required: true }),
  userId: ref('User', { required: true }),
  deviceId: ref('DeviceProfile'),
  windowStart: { type: Date, required: true },
  requests: { type: Number, default: 0 },
  denied: { type: Number, default: 0 },
  logins: { type: Number, default: 0 },
  connects: { type: Number, default: 0 },
  synthetic,
}, [[{ orgId: 1, deviceId: 1, windowStart: 1 }, { unique: true }]]);

exports.TrustHistory = model('TrustHistory', {
  orgId: ref('Organization', { required: true }),
  deviceId: ref('DeviceProfile', { required: true }),
  userId: ref('User'),
  ts: { type: Date, default: Date.now },
  trust: Number, level: String, breakdown: Object, trigger: String,
  synthetic,
}, [[{ deviceId: 1, ts: -1 }]]);

exports.SecurityEvent = model('SecurityEvent', {
  eventId: { type: String, required: true, unique: true },
  ts: { type: Date, default: Date.now },
  orgId: ref('Organization', { required: true }),
  source: { type: String, default: 'application' }, // application | simulator | integration:<name>
  userId: ref('User'),
  deviceId: ref('DeviceProfile'),
  sessionRef: String,
  category: { type: String, required: true },
  severity: { type: String, enum: ['informational', 'low', 'medium', 'high', 'critical'], default: 'informational' },
  resource: { type: String, default: '' },
  outcome: { type: String, default: '' },
  metadata: { type: Object, default: {} },
  detectionSource: { type: String, default: 'server' },
  synthetic,
}, [[{ orgId: 1, ts: -1 }], [{ orgId: 1, userId: 1, ts: -1 }], [{ deviceId: 1, ts: -1 }]]);

exports.Alert = model('Alert', {
  orgId: ref('Organization', { required: true }),
  ruleId: String, title: String, description: String,
  classification: String,
  severity: String,
  userId: ref('User'), deviceId: ref('DeviceProfile'),
  sessionRef: String, resource: String, ipHash: String,
  detectedAt: { type: Date, default: Date.now },
  lastEventAt: Date,
  eventIds: [String],
  basis: String,
  recommendation: String,
  status: { type: String, enum: ['open', 'in_incident', 'closed'], default: 'open' },
  incidentId: ref('Incident'),
  dedupeKey: { type: String, required: true },
  synthetic,
}, [[{ orgId: 1, dedupeKey: 1 }, { unique: true }], [{ orgId: 1, detectedAt: -1 }]]);

exports.INCIDENT_STATES = ['New', 'Under Investigation', 'Escalated', 'Contained', 'Resolved', 'False Positive'];
exports.Incident = model('Incident', {
  orgId: ref('Organization', { required: true }),
  number: Number,
  title: String,
  severity: String,
  status: { type: String, enum: exports.INCIDENT_STATES, default: 'New' },
  alertIds: [ref('Alert')],
  userIds: [ref('User')],
  deviceIds: [ref('DeviceProfile')],
  correlations: [Object], // { alertA, alertB, score, reasons[] }
  assigneeId: ref('User'),
  notes: [{ by: ref('User'), text: String, at: { type: Date, default: Date.now } }],
  timeline: [{ at: { type: Date, default: Date.now }, by: ref('User'), text: String }],
  resolution: { type: String, default: '' },
  openedAt: { type: Date, default: Date.now },
  firstResponseAt: Date,
  closedAt: Date,
  synthetic,
}, [[{ orgId: 1, openedAt: -1 }], [{ orgId: 1, number: 1 }, { unique: true }]]);

exports.ResponseAction = model('ResponseAction', {
  orgId: ref('Organization', { required: true }),
  type: { type: String, required: true },
  targetUserId: ref('User'),
  targetDeviceId: ref('DeviceProfile'),
  incidentId: ref('Incident'),
  reason: { type: String, required: true },
  performedBy: ref('User', { required: true }),
  detail: String,
  reversedAt: Date,
  reversedBy: ref('User'),
  synthetic,
});

exports.AuditLog = model('AuditLog', {
  orgId: ref('Organization'),
  actorId: ref('User'),
  action: { type: String, required: true },
  target: String,
  details: Object,
}, [[{ orgId: 1, createdAt: -1 }]]);

exports.Notification = model('Notification', {
  userId: ref('User', { required: true }),
  orgId: ref('Organization'),
  text: String,
  link: String,
  readAt: Date,
}, [[{ userId: 1, createdAt: -1 }]]);

exports.ResearchRun = model('ResearchRun', {
  orgId: ref('Organization', { required: true }),
  experiment: { type: String, required: true },
  config: Object,
  evidenceType: String,
  status: { type: String, default: 'running' },
  results: Object,
  error: String,
  durationMs: Number,
  createdBy: ref('User'),
}, [[{ orgId: 1, experiment: 1, createdAt: -1 }]]);

exports.Integration = model('Integration', {
  orgId: ref('Organization', { required: true }),
  name: { type: String, required: true },
  kind: { type: String, default: 'server-logs' }, // server-logs | endpoint | siem | ids | api
  keyHash: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: true },
  lastEventAt: Date,
  eventCount: { type: Number, default: 0 },
});
