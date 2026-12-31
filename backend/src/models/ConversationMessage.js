const mongoose = require('mongoose');
const maskSensitive = require('../utils/maskSensitive');

const CONVERSATION_SENDER_ROLES = ['customer', 'agent', 'admin', 'assistant', 'system'];
const CONVERSATION_MESSAGE_ROLES = ['user', 'assistant', 'tool', 'system'];
const MAX_CONVERSATION_MESSAGE_LENGTH = 10000;
const MAX_CONVERSATION_ATTACHMENTS = 10;
const MAX_TOOL_CALLS = 20;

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

const toolCallSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: [true, 'Tool call ID is required'],
      trim: true,
      maxlength: [200, 'Tool call ID cannot exceed 200 characters'],
    },
    name: {
      type: String,
      required: [true, 'Tool name is required'],
      trim: true,
      maxlength: [200, 'Tool name cannot exceed 200 characters'],
    },
    arguments: {
      type: mongoose.Schema.Types.Mixed,
      required: [true, 'Tool arguments are required'],
    },
  },
  { _id: false }
);

const conversationMessageSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'Conversation reference is required'],
      index: true,
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    senderRole: {
      type: String,
      required: [true, 'Sender role is required'],
      enum: {
        values: CONVERSATION_SENDER_ROLES,
        message: '{VALUE} is not a valid conversation sender role',
      },
    },
    role: {
      type: String,
      required: [true, 'Message role is required'],
      enum: {
        values: CONVERSATION_MESSAGE_ROLES,
        message: '{VALUE} is not a valid conversation message role',
      },
    },
    content: {
      type: String,
      set: maskSensitive,
      required: [true, 'Message content is required'],
      trim: true,
      maxlength: [
        MAX_CONVERSATION_MESSAGE_LENGTH,
        `Message content cannot exceed ${MAX_CONVERSATION_MESSAGE_LENGTH} characters`,
      ],
    },
    toolCalls: {
      type: [toolCallSchema],
      default: [],
      validate: {
        validator: (value) => Array.isArray(value) && value.length <= MAX_TOOL_CALLS,
        message: `A message cannot contain more than ${MAX_TOOL_CALLS} tool calls`,
      },
    },
    toolCallId: {
      type: String,
      trim: true,
      maxlength: [200, 'Tool call ID cannot exceed 200 characters'],
      required: function requiredForToolRole() {
        return this.role === 'tool';
      },
    },
    attachments: {
      type: [attachmentSchema],
      default: [],
      validate: {
        validator: (value) =>
          Array.isArray(value) && value.length <= MAX_CONVERSATION_ATTACHMENTS,
        message: `A message cannot have more than ${MAX_CONVERSATION_ATTACHMENTS} attachments`,
      },
    },
    isInternal: {
      type: Boolean,
      default: false,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
      validate: {
        validator: (value) =>
          value !== null && typeof value === 'object' && !Array.isArray(value),
        message: 'Message metadata must be an object',
      },
    },
  },
  {
    timestamps: true,
  }
);

conversationMessageSchema.index({ conversation: 1, createdAt: 1 });

const ConversationMessage =
  mongoose.models.ConversationMessage ||
  mongoose.model('ConversationMessage', conversationMessageSchema);

module.exports = ConversationMessage;
module.exports.CONVERSATION_SENDER_ROLES = CONVERSATION_SENDER_ROLES;
module.exports.CONVERSATION_MESSAGE_ROLES = CONVERSATION_MESSAGE_ROLES;
module.exports.MAX_CONVERSATION_MESSAGE_LENGTH = MAX_CONVERSATION_MESSAGE_LENGTH;
module.exports.MAX_CONVERSATION_ATTACHMENTS = MAX_CONVERSATION_ATTACHMENTS;
module.exports.MAX_TOOL_CALLS = MAX_TOOL_CALLS;
