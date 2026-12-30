const mongoose = require('mongoose');

const actionSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'Conversation reference is required'],
      index: true,
    },
    agent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
      index: true,
    },
    actionType: {
      type: String,
      required: [true, 'Action type is required'],
      trim: true,
      index: true,
    },
    input: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    output: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    status: {
      type: String,
      enum: {
        values: ['pending', 'success', 'failed'],
        message: '{VALUE} is not a valid action status',
      },
      default: 'pending',
      index: true,
    },
    executedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index for querying conversation actions
actionSchema.index({ conversation: 1, createdAt: 1 });

// Prevent recompilation of model if already compiled
const Action = mongoose.models.Action || mongoose.model('Action', actionSchema);

module.exports = Action;
