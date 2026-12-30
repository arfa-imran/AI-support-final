const mongoose = require('mongoose');

const REFUND_STATUSES = ['pending', 'approved', 'rejected', 'processed'];

const refundSchema = new mongoose.Schema(
  {
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: [true, 'Order reference is required'],
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    amount: {
      type: Number,
      required: [true, 'Refund amount is required'],
      validate: {
        validator: (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
        message: 'Refund amount must be greater than 0',
      },
    },
    currency: {
      type: String,
      uppercase: true,
      trim: true,
      default: 'USD',
      match: [/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code'],
    },
    reason: {
      type: String,
      required: [true, 'Refund reason is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: {
        values: REFUND_STATUSES,
        message: '{VALUE} is not a valid refund status',
      },
      default: 'pending',
      index: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewNotes: {
      type: String,
      trim: true,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

refundSchema.index({ user: 1, createdAt: -1 });
refundSchema.index({ order: 1, createdAt: -1 });
refundSchema.index({ status: 1, createdAt: -1 });

// Prevent recompilation of model if already compiled
const Refund = mongoose.models.Refund || mongoose.model('Refund', refundSchema);

module.exports = Refund;
module.exports.REFUND_STATUSES = REFUND_STATUSES;
