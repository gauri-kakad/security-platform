const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  title: { type: String, default: '' }, // honorific shown with the name, e.g. "Prof."
  email: { type: String, required: true, unique: true, lowercase: true },
  password: { type: String, required: true },
  // Legacy account type kept for the original /api/auth contract. Permissions come from Membership.
  role: { type: String, enum: ['teacher', 'student'], default: 'student' },
  rollNumber: { type: String },
  class: { type: String },
  subjects: [{ type: String }],
  avatar: { type: String, default: '' },
  isDemo: { type: Boolean, default: false },
  loginDisabled: { type: Boolean, default: false }, // synthetic accounts used by the simulator
  createdAt: { type: Date, default: Date.now },
});

userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});
userSchema.methods.matchPassword = function (entered) {
  return bcrypt.compare(String(entered), this.password);
};

module.exports = mongoose.model('User', userSchema);
