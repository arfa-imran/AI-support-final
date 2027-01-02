const mongoose = require('mongoose');

const schema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    number: { type: String, required: true },
    carrierName: String,
    status: String,
    latest: String,
  },
  { timestamps: true }
);
schema.index({ user: 1, number: 1 }, { unique: true });

module.exports = mongoose.models.TrackedParcel || mongoose.model('TrackedParcel', schema);
