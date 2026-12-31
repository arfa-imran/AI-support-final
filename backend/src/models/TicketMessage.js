const mongoose = require('mongoose');
const maskSensitive = require('../utils/maskSensitive');

const MESSAGE_SENDER_ROLES = ['customer', 'agent', 'admin'];
const MESSAGE_TYPES = ['reply', 'internal_note', 'system'];
const MAX_MESSAGE_LENGTH = 10000;
const MAX_ATTACHMENTS = 10;

const isHttpUrl = (value) => {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) && Boolean(parsed.hostname);
  } catch (error) {
    return false;
  }
};

const attachmentSchema = new mongoose.Schema(
  {
    url: {
      type: String,
      required: [true, 'Attachment URL is required'],
      trim: true,
      validate: {
        validator: isHttpUrl,
        message: 'Attachment URL must use HTTP or HTTPS',
      },
    },
    name: {
      type: String,
      trim: true,
      maxlength: [255, 'Attachment name cannot exceed 255 characters'],
    },
    mimeType: {
      type: String,
      trim: true,
      maxlength: [255, 'Attachment MIME type cannot exceed 255 characters'],
    },
  },
  { _id: false }
);

const ticketMessageSchema = new mongoose.Schema(
  {
    ticket: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ticket',
      required: [true, 'Ticket reference is required'],
      index: true,
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Sender reference is required'],
      index: true,
    },
    senderRole: {
      type: String,
      required: [true, 'Sender role is required'],
      enum: {
        values: MESSAGE_SENDER_ROLES,
        message: '{VALUE} is not a valid message sender role',
      },
    },
    messageType: {
      type: String,
      enum: {
        values: MESSAGE_TYPES,
        message: '{VALUE} is not a valid message type',
      },
      default: 'reply',
    },
    body: {
      type: String,
      set: maskSensitive,
      required: [true, 'Message body is required'],
      trim: true,
      maxlength: [MAX_MESSAGE_LENGTH, `Message body cannot exceed ${MAX_MESSAGE_LENGTH} characters`],
    },
    attachments: {
      type: [attachmentSchema],
      default: [],
      validate: {
        validator: (value) => Array.isArray(value) && value.length <= MAX_ATTACHMENTS,
        message: `A message cannot have more than ${MAX_ATTACHMENTS} attachments`,
      },
    },
    isInternal: {
      type: Boolean,
      default: false,
    },
    editedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

ticketMessageSchema.index({ ticket: 1, createdAt: 1 });
ticketMessageSchema.index({ sender: 1, createdAt: 1 });

const TicketMessage =
  mongoose.models.TicketMessage || mongoose.model('TicketMessage', ticketMessageSchema);

module.exports = TicketMessage;
module.exports.MESSAGE_SENDER_ROLES = MESSAGE_SENDER_ROLES;
module.exports.MESSAGE_TYPES = MESSAGE_TYPES;
module.exports.MAX_MESSAGE_LENGTH = MAX_MESSAGE_LENGTH;
module.exports.MAX_ATTACHMENTS = MAX_ATTACHMENTS;
