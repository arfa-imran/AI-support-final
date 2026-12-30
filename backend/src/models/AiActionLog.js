const mongoose = require('mongoose');

const AI_ACTION_ACTOR_ROLES = ['customer', 'agent', 'admin', 'assistant', 'system'];
const AI_ACTION_CATEGORIES = [
  'order',
  'refund',
  'ticket',
  'conversation',
  'knowledge',
  'auth',
  'system',
  'other',
];
const AI_ACTION_STATUSES = ['pending', 'succeeded', 'failed', 'denied', 'rolled_back'];
const AI_ACTION_RISK_LEVELS = ['low', 'medium', 'high'];
const MAX_SUMMARY_LENGTH = 10000;

const isPlainObject = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const validateSummary = (value) => {
  if (!isPlainObject(value)) return false;
  try {
    return JSON.stringify(value).length <= MAX_SUMMARY_LENGTH;
  } catch (error) {
    return false;
  }
};

const aiActionLogSchema = new mongoose.Schema(
  {
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    actorRole: {
      type: String,
      required: [true, 'Actor role is required'],
      enum: {
        values: AI_ACTION_ACTOR_ROLES,
        message: '{VALUE} is not a valid AI action actor role',
      },
    },
    actionName: {
      type: String,
      required: [true, 'Action name is required'],
      trim: true,
      maxlength: [120, 'Action name cannot exceed 120 characters'],
      index: true,
    },
    category: {
      type: String,
      enum: {
        values: AI_ACTION_CATEGORIES,
        message: '{VALUE} is not a valid AI action category',
      },
      default: 'other',
      index: true,
    },
    targetType: {
      type: String,
      trim: true,
      maxlength: [60, 'Target type cannot exceed 60 characters'],
      default: null,
    },
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      default: null,
      index: true,
    },
    ticket: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ticket',
      default: null,
    },
    status: {
      type: String,
      enum: {
        values: AI_ACTION_STATUSES,
        message: '{VALUE} is not a valid AI action status',
      },
      default: 'pending',
      index: true,
    },
    riskLevel: {
      type: String,
      enum: {
        values: AI_ACTION_RISK_LEVELS,
        message: '{VALUE} is not a valid AI action risk level',
      },
      default: 'low',
    },
    inputSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      validate: {
        validator: validateSummary,
        message: 'Input summary must be an object no larger than 10000 characters',
      },
    },
    outputSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      validate: {
        validator: validateSummary,
        message: 'Output summary must be an object no larger than 10000 characters',
      },
    },
    errorCode: {
      type: String,
      trim: true,
      maxlength: [80, 'Error code cannot exceed 80 characters'],
      default: null,
    },
    errorMessage: {
      type: String,
      trim: true,
      maxlength: [1000, 'Error message cannot exceed 1000 characters'],
      default: null,
    },
    durationMs: {
      type: Number,
      min: [0, 'Duration cannot be negative'],
      default: 0,
      validate: {
        validator: (value) => Number.isFinite(value),
        message: 'Duration must be a finite number',
      },
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: [200, 'Idempotency key cannot exceed 200 characters'],
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      validate: {
        validator: validateSummary,
        message: 'Metadata must be an object no larger than 10000 characters',
      },
    },
  },
  {
    timestamps: true,
  }
);

aiActionLogSchema.index({ actor: 1, createdAt: -1 });
aiActionLogSchema.index({ category: 1, status: 1, createdAt: -1 });
aiActionLogSchema.index({ conversation: 1, createdAt: -1 });

const AiActionLog =
  mongoose.models.AiActionLog || mongoose.model('AiActionLog', aiActionLogSchema);

module.exports = AiActionLog;
module.exports.AI_ACTION_ACTOR_ROLES = AI_ACTION_ACTOR_ROLES;
module.exports.AI_ACTION_CATEGORIES = AI_ACTION_CATEGORIES;
module.exports.AI_ACTION_STATUSES = AI_ACTION_STATUSES;
module.exports.AI_ACTION_RISK_LEVELS = AI_ACTION_RISK_LEVELS;
module.exports.MAX_SUMMARY_LENGTH = MAX_SUMMARY_LENGTH;
