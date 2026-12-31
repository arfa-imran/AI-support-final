const mongoose = require('mongoose');
const maskSensitive = require('../utils/maskSensitive');

const CONVERSATION_CHANNELS = ['web', 'api', 'widget', 'email', 'voice', 'other'];
const CONVERSATION_STATUSES = ['active', 'resolved', 'archived', 'escalated'];

const conversationSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Customer reference is required'],
      index: true,
    },
    channel: {
      type: String,
      enum: {
        values: CONVERSATION_CHANNELS,
        message: '{VALUE} is not a valid conversation channel',
      },
      default: 'web',
    },
    status: {
      type: String,
      enum: {
        values: CONVERSATION_STATUSES,
        message: '{VALUE} is not a valid conversation status',
      },
      default: 'active',
      index: true,
    },
    title: {
      type: String,
      set: maskSensitive,
      trim: true,
      maxlength: [200, 'Conversation title cannot exceed 200 characters'],
      default: null,
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    linkedTicket: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ticket',
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      validate: {
        validator: (value) =>
          value !== null && typeof value === 'object' && !Array.isArray(value),
        message: 'Conversation metadata must be an object',
      },
    },
    lastMessageAt: {
      type: Date,
      default: null,
    },
    messageCount: {
      type: Number,
      min: [0, 'Message count cannot be negative'],
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

conversationSchema.index({ customer: 1, updatedAt: -1 });
conversationSchema.index({ status: 1, lastMessageAt: -1 });

const Conversation =
  mongoose.models.Conversation || mongoose.model('Conversation', conversationSchema);

module.exports = Conversation;
module.exports.CONVERSATION_CHANNELS = CONVERSATION_CHANNELS;
module.exports.CONVERSATION_STATUSES = CONVERSATION_STATUSES;
