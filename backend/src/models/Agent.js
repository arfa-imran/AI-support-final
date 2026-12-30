const mongoose = require('mongoose');

const agentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    name: {
      type: String,
      required: [true, 'Agent name is required'],
      trim: true,
    },
    type: {
      type: String,
      required: [true, 'Agent type is required'],
      enum: {
        values: ['ai', 'human'],
        message: '{VALUE} is not a valid agent type',
      },
      default: 'ai',
    },
    model: {
      type: String,
      trim: true,
      default: null,
    },
    capabilities: {
      type: [String],
      default: [],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
agentSchema.index({ type: 1, isActive: 1 });
agentSchema.index(
  { user: 1 },
  {
    unique: true,
    partialFilterExpression: { user: { $type: 'objectId' } },
  }
);

// Prevent recompilation of model if already compiled
const Agent = mongoose.models.Agent || mongoose.model('Agent', agentSchema);

module.exports = Agent;
