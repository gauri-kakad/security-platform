// The creator's saved roster (original feature). Used as a bulk-enrollment source.
const mongoose = require('mongoose');

const studentSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  name: { type: String, required: true },
  rollNumber: { type: String, required: true },
  class: { type: String, required: true },
  subjects: [{ type: String }],
  teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization' },
  email: { type: String },
  phone: { type: String },
  createdAt: { type: Date, default: Date.now },
});
// Unique per creator and organization (the original index was global across all teachers).
studentSchema.index({ teacherId: 1, orgId: 1, rollNumber: 1 }, { unique: true });

module.exports = mongoose.model('Student', studentSchema);
