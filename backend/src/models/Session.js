const mongoose = require('mongoose');

const sessionSchema = new mongoose.Schema({
  sessionId: { type: String, required: true, unique: true },
  teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, // session creator
  orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', index: true },
  unitId: { type: mongoose.Schema.Types.ObjectId, ref: 'Unit' },
  title: { type: String, default: '' },
  class: { type: String, required: true },   // class / team / department name
  subject: { type: String, required: true }, // subject / project / meeting
  token: { type: String, required: true },
  tokenFrequency: { type: Number, required: true }, // Hz
  pattern: {
    options: [{ id: String, label: String, icon: String, color: String }],
    correctId: { type: String, required: true },
  },
  expiresAt: { type: Date, required: true }, // expiry of the current token
  tokenEpoch: { type: Number, default: 0 },
  state: { type: String, enum: ['open', 'live', 'ended'], default: 'open', index: true },
  isActive: { type: Boolean, default: false }, // true only while the ultrasonic signal is live
  joinCode: { type: String, index: true, sparse: true },
  joinPolicy: { type: String, enum: ['auto', 'invite_only', 'approval'], default: 'auto' },
  durationMinutes: { type: Number, default: 60 },
  closesAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  startedAt: { type: Date },
  endedAt: { type: Date },
  synthetic: { type: Boolean, default: false },
});

module.exports = mongoose.model('Session', sessionSchema);
