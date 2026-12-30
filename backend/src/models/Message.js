const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'Conversation reference is required'],
      index: true,
    },
    senderType: {
      type: String,
      required: [true, 'Sender type is required'],
      enum: {
        values: ['customer', 'agent', 'system'],
        message: '{VALUE} is not a valid sender type',
      },
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    content: {
      type: String,
      required: [true, 'Message content is required'],
      trim: true,
    },
    contentType: {
      type: String,
      enum: {
        values: ['text', 'image', 'file'],
        message: '{VALUE} is not a valid content type',
      },
      default: 'text',
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index to quickly fetch conversation messages in chronological order
messageSchema.index({ conversation: 1, createdAt: 1 });

// Prevent recompilation of model if already compiled
const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);

module.exports = Message;
