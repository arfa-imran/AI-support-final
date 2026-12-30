const mongoose = require('mongoose');
const Ticket = require('../models/Ticket');
const TicketMessage = require('../models/TicketMessage');
const {
  MESSAGE_TYPES,
  MAX_MESSAGE_LENGTH,
  MAX_ATTACHMENTS,
} = require('../models/TicketMessage');
const { ROLES } = require('../middlewares/auth.middleware');
const { parsePageLimit } = require('../utils/queryPagination');

const isObjectPayload = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCustomer = (req) => req.user.role === ROLES.CUSTOMER;

const populateSender = (query) => query.populate('sender', 'name email role');

const findAccessibleTicket = async (id, req, res) => {
  const ticket = await Ticket.findById(id);
  if (!ticket) {
    res.status(404).json({
      status: 'fail',
      message: 'Ticket not found',
    });
    return null;
  }

  if (isCustomer(req) && String(ticket.user) !== String(req.user._id)) {
    res.status(403).json({
      status: 'fail',
      message: 'You do not have permission to access messages for this ticket',
    });
    return null;
  }

  return ticket;
};

const validateMessageBody = (value) => {
  if (typeof value !== 'string' || !value.trim()) {
    return { error: 'Message body is required' };
  }
  if (value.trim().length > MAX_MESSAGE_LENGTH) {
    return { error: `Message body cannot exceed ${MAX_MESSAGE_LENGTH} characters` };
  }
  return { body: value.trim() };
};

const validateAttachments = (value) => {
  if (value === undefined) {
    return { attachments: [] };
  }
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) {
    return { error: `Attachments must be an array with no more than ${MAX_ATTACHMENTS} items` };
  }

  const attachments = [];
  for (const attachment of value) {
    if (!isObjectPayload(attachment)) {
      return { error: 'Each attachment must be an object' };
    }
    if (Object.keys(attachment).some((key) => !['url', 'name', 'mimeType'].includes(key))) {
      return { error: 'Attachment contains unsupported fields' };
    }
    if (typeof attachment.url !== 'string' || !attachment.url.trim()) {
      return { error: 'Each attachment must have a valid HTTP or HTTPS URL' };
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(attachment.url.trim());
    } catch (error) {
      return { error: 'Each attachment must have a valid HTTP or HTTPS URL' };
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
      return { error: 'Each attachment must have a valid HTTP or HTTPS URL' };
    }

    const normalized = { url: attachment.url.trim() };
    for (const field of ['name', 'mimeType']) {
      if (attachment[field] !== undefined) {
        if (typeof attachment[field] !== 'string' || !attachment[field].trim()) {
          return { error: `Attachment ${field} must be a non-empty string` };
        }
        if (attachment[field].trim().length > 255) {
          return { error: `Attachment ${field} cannot exceed 255 characters` };
        }
        normalized[field] = attachment[field].trim();
      }
    }
    attachments.push(normalized);
  }

  return { attachments };
};

const createTicketMessage = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }

    const ticket = await findAccessibleTicket(id, req, res);
    if (!ticket) return;

    if (!isObjectPayload(req.body)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Message payload must be an object',
      });
    }

    const { body, messageType = 'reply', isInternal } = req.body;
    if (typeof messageType !== 'string' || !MESSAGE_TYPES.includes(messageType.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: `Invalid messageType. Allowed values: ${MESSAGE_TYPES.join(', ')}`,
      });
    }
    if (isInternal !== undefined && typeof isInternal !== 'boolean') {
      return res.status(400).json({
        status: 'fail',
        message: 'isInternal must be a boolean',
      });
    }

    const normalizedType = messageType.trim();
    const internalMessage = normalizedType === 'internal_note' || isInternal === true;
    if (isCustomer(req) && (internalMessage || normalizedType !== 'reply')) {
      return res.status(403).json({
        status: 'fail',
        message: 'Customers may create reply messages only',
      });
    }

    const bodyValidation = validateMessageBody(body);
    if (bodyValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: bodyValidation.error,
      });
    }

    const attachmentValidation = validateAttachments(req.body.attachments);
    if (attachmentValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: attachmentValidation.error,
      });
    }

    const message = await TicketMessage.create({
      ticket: ticket._id,
      sender: req.user._id,
      senderRole: req.user.role,
      messageType: internalMessage ? 'internal_note' : normalizedType,
      body: bodyValidation.body,
      attachments: attachmentValidation.attachments,
      isInternal: internalMessage,
    });
    const populatedMessage = await populateSender(TicketMessage.findById(message._id));

    return res.status(201).json({
      status: 'success',
      message: 'Ticket message created successfully',
      ticketMessage: populatedMessage,
    });
  } catch (error) {
    return next(error);
  }
};

const listTicketMessages = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }

    const ticket = await findAccessibleTicket(id, req, res);
    if (!ticket) return;

    const pagination = parsePageLimit(req.query || {});
    if (pagination.error) {
      return res.status(400).json({
        status: 'fail',
        message: pagination.error,
      });
    }
    const { page, limit, skip } = pagination.value;

    const filter = { ticket: ticket._id };
    if (isCustomer(req)) {
      filter.isInternal = { $ne: true };
      filter.messageType = { $ne: 'internal_note' };
    }

    const [messages, total] = await Promise.all([
      populateSender(
        TicketMessage.find(filter)
          .sort({ createdAt: 1, _id: 1 })
          .skip(skip)
          .limit(limit)
      ),
      TicketMessage.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: 'success',
      results: messages.length,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      messages,
    });
  } catch (error) {
    return next(error);
  }
};

const getTicketMessageById = async (req, res, next) => {
  try {
    const { id, messageId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }
    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket message ID format',
      });
    }

    const ticket = await findAccessibleTicket(id, req, res);
    if (!ticket) return;

    const message = await populateSender(
      TicketMessage.findOne({ _id: messageId, ticket: ticket._id })
    );
    if (!message || (isCustomer(req) && (message.isInternal || message.messageType === 'internal_note'))) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket message not found',
      });
    }

    return res.status(200).json({
      status: 'success',
      ticketMessage: message,
    });
  } catch (error) {
    return next(error);
  }
};

const updateTicketMessage = async (req, res, next) => {
  try {
    const { id, messageId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }
    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket message ID format',
      });
    }
    if (!isObjectPayload(req.body) || Object.keys(req.body).length !== 1 || !('body' in req.body)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Only the message body may be updated',
      });
    }

    const ticket = await findAccessibleTicket(id, req, res);
    if (!ticket) return;

    const ticketMessage = await TicketMessage.findOne({
      _id: messageId,
      ticket: ticket._id,
    });
    if (!ticketMessage) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket message not found',
      });
    }

    if (isCustomer(req) && (ticketMessage.isInternal || ticketMessage.messageType === 'internal_note')) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket message not found',
      });
    }
    if (String(ticketMessage.sender) !== String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You may edit only your own ticket messages',
      });
    }

    const bodyValidation = validateMessageBody(req.body.body);
    if (bodyValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: bodyValidation.error,
      });
    }

    ticketMessage.body = bodyValidation.body;
    ticketMessage.editedAt = new Date();
    await ticketMessage.save();

    const populatedMessage = await populateSender(TicketMessage.findById(ticketMessage._id));
    return res.status(200).json({
      status: 'success',
      message: 'Ticket message updated successfully',
      ticketMessage: populatedMessage,
    });
  } catch (error) {
    return next(error);
  }
};

const deleteTicketMessage = async (req, res, next) => {
  try {
    const { id, messageId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }
    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket message ID format',
      });
    }

    const ticket = await Ticket.findById(id);
    if (!ticket) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket not found',
      });
    }

    const result = await TicketMessage.deleteOne({
      _id: messageId,
      ticket: ticket._id,
    });
    if (result.deletedCount !== 1) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket message not found',
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Ticket message deleted successfully',
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createTicketMessage,
  listTicketMessages,
  getTicketMessageById,
  updateTicketMessage,
  deleteTicketMessage,
};
