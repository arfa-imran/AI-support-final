const mongoose = require('mongoose');
const Conversation = require('../models/Conversation');
const {
  CONVERSATION_CHANNELS,
  CONVERSATION_STATUSES,
} = require('../models/Conversation');
const ConversationMessage = require('../models/ConversationMessage');
const {
  CONVERSATION_MESSAGE_ROLES,
  CONVERSATION_SENDER_ROLES,
  MAX_CONVERSATION_MESSAGE_LENGTH,
  MAX_CONVERSATION_ATTACHMENTS,
  MAX_TOOL_CALLS,
} = require('../models/ConversationMessage');
const Ticket = require('../models/Ticket');
const User = require('../models/User');
const { ROLES } = require('../middlewares/auth.middleware');
const {
  rejectUnknownQueryParams,
  parsePagination,
  createPaginationMeta,
  parseEnumFilter,
  parseObjectIdFilter,
  parseSearch,
  parseDateRange,
  parsePageLimit,
} = require('../utils/queryPagination');

const isObjectPayload = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCustomer = (req) => req.user.role === ROLES.CUSTOMER;

const populateConversation = (query) =>
  query
    .populate('customer', 'name email role')
    .populate('assignedTo', 'name email role')
    .populate('linkedTicket', 'ticketNumber subject status');

const populateMessageSender = (query) => query.populate('sender', 'name email role');

const validateMetadata = (value, fieldName) => {
  if (!isObjectPayload(value)) {
    return { error: `${fieldName} must be an object` };
  }
  return { value };
};

const validateConversationAccess = async (id, req, res) => {
  const conversation = await Conversation.findById(id);
  if (!conversation) {
    res.status(404).json({
      status: 'fail',
      message: 'Conversation not found',
    });
    return null;
  }

  if (isCustomer(req) && String(conversation.customer) !== String(req.user._id)) {
    res.status(403).json({
      status: 'fail',
      message: 'You do not have permission to access this conversation',
    });
    return null;
  }

  return conversation;
};

const validateAttachments = (value) => {
  if (value === undefined) {
    return { attachments: [] };
  }
  if (!Array.isArray(value) || value.length > MAX_CONVERSATION_ATTACHMENTS) {
    return {
      error: `Attachments must be an array with no more than ${MAX_CONVERSATION_ATTACHMENTS} items`,
    };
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

const validateToolCalls = (value) => {
  if (value === undefined) {
    return { toolCalls: [] };
  }
  if (!Array.isArray(value) || value.length > MAX_TOOL_CALLS) {
    return { error: `toolCalls must be an array with no more than ${MAX_TOOL_CALLS} items` };
  }

  const toolCalls = [];
  for (const toolCall of value) {
    if (!isObjectPayload(toolCall)) {
      return { error: 'Each tool call must be an object' };
    }
    if (Object.keys(toolCall).some((key) => !['id', 'name', 'arguments'].includes(key))) {
      return { error: 'Tool call contains unsupported fields' };
    }
    for (const field of ['id', 'name']) {
      if (typeof toolCall[field] !== 'string' || !toolCall[field].trim()) {
        return { error: `Tool call ${field} is required` };
      }
      if (toolCall[field].trim().length > 200) {
        return { error: `Tool call ${field} cannot exceed 200 characters` };
      }
    }

    const args = toolCall.arguments;
    if (typeof args === 'string') {
      if (args.length > MAX_CONVERSATION_MESSAGE_LENGTH) {
        return { error: 'Tool call arguments cannot exceed 10000 characters' };
      }
    } else if (isObjectPayload(args)) {
      if (JSON.stringify(args).length > MAX_CONVERSATION_MESSAGE_LENGTH) {
        return { error: 'Tool call arguments cannot exceed 10000 characters' };
      }
    } else {
      return { error: 'Tool call arguments must be an object or string' };
    }

    toolCalls.push({
      id: toolCall.id.trim(),
      name: toolCall.name.trim(),
      arguments: args,
    });
  }
  return { toolCalls };
};

const createConversation = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!isObjectPayload(body)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Conversation payload must be an object',
      });
    }

    const supportedFields = new Set(['customerId', 'channel', 'title', 'metadata']);
    const unsupportedFields = Object.keys(body).filter((field) => !supportedFields.has(field));
    if (unsupportedFields.length > 0) {
      return res.status(400).json({
        status: 'fail',
        message: 'Conversation payload contains unsupported fields',
      });
    }

    let customerId = req.user._id;
    if (!isCustomer(req) && body.customerId === undefined) {
      return res.status(400).json({
        status: 'fail',
        message: 'customerId is required when staff create a conversation',
      });
    }
    if (body.customerId !== undefined) {
      if (
        typeof body.customerId !== 'string' ||
        !mongoose.Types.ObjectId.isValid(body.customerId)
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'Valid customerId is required',
        });
      }
      if (isCustomer(req) && String(body.customerId) !== String(req.user._id)) {
        return res.status(403).json({
          status: 'fail',
          message: 'Customers may create conversations only for themselves',
        });
      }
      customerId = body.customerId;
    }

    if (!isCustomer(req)) {
      const customer = await User.findById(customerId).select('role status');
      if (!customer) {
        return res.status(404).json({
          status: 'fail',
          message: 'Customer not found',
        });
      }
      if (customer.role !== ROLES.CUSTOMER || customer.status !== 'active') {
        return res.status(400).json({
          status: 'fail',
          message: 'Conversation customer must be an active customer account',
        });
      }
    }

    let channel = 'web';
    if (body.channel !== undefined) {
      if (typeof body.channel !== 'string' || !CONVERSATION_CHANNELS.includes(body.channel.trim())) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid channel. Allowed values: ${CONVERSATION_CHANNELS.join(', ')}`,
        });
      }
      channel = body.channel.trim();
    }

    let title = null;
    if (body.title !== undefined && body.title !== null) {
      if (typeof body.title !== 'string') {
        return res.status(400).json({
          status: 'fail',
          message: 'Title must be a string',
        });
      }
      title = body.title.trim() || null;
      if (title && title.length > 200) {
        return res.status(400).json({
          status: 'fail',
          message: 'Title cannot exceed 200 characters',
        });
      }
    }

    const metadataValidation =
      body.metadata === undefined ? { value: {} } : validateMetadata(body.metadata, 'Metadata');
    if (metadataValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: metadataValidation.error,
      });
    }

    const conversation = await Conversation.create({
      customer: customerId,
      channel,
      title,
      metadata: metadataValidation.value,
      status: 'active',
      assignedTo: null,
      linkedTicket: null,
      lastMessageAt: null,
      messageCount: 0,
    });
    const populatedConversation = await populateConversation(
      Conversation.findById(conversation._id)
    );

    return res.status(201).json({
      status: 'success',
      message: 'Conversation created successfully',
      conversation: populatedConversation,
    });
  } catch (error) {
    return next(error);
  }
};

const listConversations = async (req, res, next) => {
  try {
    const query = req.query || {};
    const allowedQuery = rejectUnknownQueryParams(
      query,
      new Set([
        'customer',
        'status',
        'assignedTo',
        'channel',
        'from',
        'to',
        'search',
        'page',
        'limit',
        'sort',
      ])
    );
    if (allowedQuery.error) {
      return res.status(400).json({ status: 'fail', message: allowedQuery.error });
    }

    const pagination = parsePagination(query, {
      sortFields: new Set([
        'createdAt',
        'updatedAt',
        'lastMessageAt',
        'status',
        'title',
      ]),
      defaultSort: '-updatedAt',
    });
    if (pagination.error) {
      return res.status(400).json({ status: 'fail', message: pagination.error });
    }

    const customerResult = parseObjectIdFilter(query.customer, 'customer');
    const statusResult = parseEnumFilter(query.status, 'status', CONVERSATION_STATUSES);
    const channelResult = parseEnumFilter(query.channel, 'channel', CONVERSATION_CHANNELS);
    const assignedToResult =
      query.assignedTo === 'unassigned'
        ? { value: 'unassigned' }
        : parseObjectIdFilter(query.assignedTo, 'assignedTo');
    const dateRange = parseDateRange(query);
    const search = parseSearch(query.search);
    for (const result of [
      customerResult,
      statusResult,
      channelResult,
      assignedToResult,
      dateRange,
      search,
    ]) {
      if (result.error) {
        return res.status(400).json({ status: 'fail', message: result.error });
      }
    }

    const filter = {};

    if (isCustomer(req)) {
      filter.customer = req.user._id;
      if (customerResult.value && String(customerResult.value) !== String(req.user._id)) {
        return res.status(403).json({
          status: 'fail',
          message: 'Customers may list only their own conversations',
        });
      }
    } else if (customerResult.value) {
      filter.customer = customerResult.value;
    }

    if (statusResult.value) filter.status = statusResult.value;
    if (channelResult.value) filter.channel = channelResult.value;
    if (assignedToResult.value) {
      filter.assignedTo =
        assignedToResult.value === 'unassigned' ? null : assignedToResult.value;
    }
    if (dateRange.value.createdAt) filter.createdAt = dateRange.value.createdAt;
    if (search.value) filter.title = search.value;

    const [conversations, total] = await Promise.all([
      populateConversation(
        Conversation.find(filter)
          .sort(pagination.value.sort)
          .skip(pagination.value.skip)
          .limit(pagination.value.limit)
      ),
      Conversation.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: 'success',
      results: conversations.length,
      pagination: createPaginationMeta(
        pagination.value.page,
        pagination.value.limit,
        total
      ),
      conversations,
    });
  } catch (error) {
    return next(error);
  }
};

const getConversationById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid conversation ID format',
      });
    }

    const conversation = await validateConversationAccess(id, req, res);
    if (!conversation) return;

    const populatedConversation = await populateConversation(
      Conversation.findById(conversation._id)
    );
    return res.status(200).json({
      status: 'success',
      conversation: populatedConversation,
    });
  } catch (error) {
    return next(error);
  }
};

const updateConversation = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid conversation ID format',
      });
    }
    if (!isObjectPayload(req.body) || Object.keys(req.body).length === 0) {
      return res.status(400).json({
        status: 'fail',
        message: 'Conversation update payload must be a non-empty object',
      });
    }

    const conversation = await validateConversationAccess(id, req, res);
    if (!conversation) return;

    const customerFields = new Set(['title']);
    const staffFields = new Set([
      'title',
      'channel',
      'status',
      'assignedTo',
      'linkedTicket',
      'metadata',
    ]);
    const allowedFields = isCustomer(req) ? customerFields : staffFields;
    if (Object.keys(req.body).some((field) => !allowedFields.has(field))) {
      return res.status(isCustomer(req) ? 403 : 400).json({
        status: 'fail',
        message: isCustomer(req)
          ? 'You do not have permission to update these conversation fields'
          : 'Conversation update contains unsupported fields',
      });
    }

    if (req.body.title !== undefined) {
      if (req.body.title !== null && typeof req.body.title !== 'string') {
        return res.status(400).json({
          status: 'fail',
          message: 'Title must be a string or null',
        });
      }
      const title = typeof req.body.title === 'string' ? req.body.title.trim() || null : null;
      if (title && title.length > 200) {
        return res.status(400).json({
          status: 'fail',
          message: 'Title cannot exceed 200 characters',
        });
      }
      conversation.title = title;
    }

    if (req.body.channel !== undefined) {
      if (
        typeof req.body.channel !== 'string' ||
        !CONVERSATION_CHANNELS.includes(req.body.channel.trim())
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid channel. Allowed values: ${CONVERSATION_CHANNELS.join(', ')}`,
        });
      }
      conversation.channel = req.body.channel.trim();
    }

    if (req.body.status !== undefined) {
      if (
        typeof req.body.status !== 'string' ||
        !CONVERSATION_STATUSES.includes(req.body.status.trim())
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid status. Allowed values: ${CONVERSATION_STATUSES.join(', ')}`,
        });
      }
      conversation.status = req.body.status.trim();
    }

    if (req.body.metadata !== undefined) {
      const metadataValidation = validateMetadata(req.body.metadata, 'Metadata');
      if (metadataValidation.error) {
        return res.status(400).json({
          status: 'fail',
          message: metadataValidation.error,
        });
      }
      conversation.metadata = metadataValidation.value;
    }

    if (req.body.assignedTo !== undefined) {
      if (req.body.assignedTo === null) {
        conversation.assignedTo = null;
      } else if (
        typeof req.body.assignedTo !== 'string' ||
        !mongoose.Types.ObjectId.isValid(req.body.assignedTo)
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'assignedTo must be a valid user ID or null',
        });
      } else {
        const assignee = await User.findById(req.body.assignedTo).select('role status');
        if (!assignee) {
          return res.status(404).json({
            status: 'fail',
            message: 'Assignee not found',
          });
        }
        if (
          assignee.status !== 'active' ||
          ![ROLES.ADMIN, ROLES.AGENT].includes(assignee.role)
        ) {
          return res.status(400).json({
            status: 'fail',
            message: 'Assignee must be an active admin or agent',
          });
        }
        conversation.assignedTo = assignee._id;
      }
    }

    if (req.body.linkedTicket !== undefined) {
      if (req.body.linkedTicket === null) {
        conversation.linkedTicket = null;
      } else if (
        typeof req.body.linkedTicket !== 'string' ||
        !mongoose.Types.ObjectId.isValid(req.body.linkedTicket)
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'linkedTicket must be a valid ticket ID or null',
        });
      } else {
        const ticket = await Ticket.findById(req.body.linkedTicket).select('user');
        if (!ticket) {
          return res.status(404).json({
            status: 'fail',
            message: 'Linked ticket not found',
          });
        }
        if (String(ticket.user) !== String(conversation.customer)) {
          return res.status(403).json({
            status: 'fail',
            message: 'Linked ticket must belong to the conversation customer',
          });
        }
        conversation.linkedTicket = ticket._id;
      }
    }

    await conversation.save();
    const populatedConversation = await populateConversation(
      Conversation.findById(conversation._id)
    );
    return res.status(200).json({
      status: 'success',
      message: 'Conversation updated successfully',
      conversation: populatedConversation,
    });
  } catch (error) {
    return next(error);
  }
};

const archiveConversation = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid conversation ID format',
      });
    }

    const conversation = await Conversation.findById(id);
    if (!conversation) {
      return res.status(404).json({
        status: 'fail',
        message: 'Conversation not found',
      });
    }

    conversation.status = 'archived';
    await conversation.save();
    const populatedConversation = await populateConversation(
      Conversation.findById(conversation._id)
    );

    return res.status(200).json({
      status: 'success',
      message: 'Conversation archived successfully',
      conversation: populatedConversation,
    });
  } catch (error) {
    return next(error);
  }
};

const appendConversationMessage = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid conversation ID format',
      });
    }

    const conversation = await validateConversationAccess(id, req, res);
    if (!conversation) return;

    if (!isObjectPayload(req.body)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Message payload must be an object',
      });
    }

    const supportedFields = new Set([
      'content',
      'role',
      'senderRole',
      'isInternal',
      'metadata',
      'attachments',
      'toolCalls',
      'toolCallId',
    ]);
    if (Object.keys(req.body).some((field) => !supportedFields.has(field))) {
      return res.status(400).json({
        status: 'fail',
        message: 'Message payload contains unsupported fields',
      });
    }

    if (typeof req.body.content !== 'string' || !req.body.content.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'Message content is required',
      });
    }
    const content = req.body.content.trim();
    if (content.length > MAX_CONVERSATION_MESSAGE_LENGTH) {
      return res.status(400).json({
        status: 'fail',
        message: `Message content cannot exceed ${MAX_CONVERSATION_MESSAGE_LENGTH} characters`,
      });
    }

    const role =
      req.body.role === undefined
        ? isCustomer(req)
          ? 'user'
          : 'assistant'
        : req.body.role;
    if (typeof role !== 'string' || !CONVERSATION_MESSAGE_ROLES.includes(role.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: `Invalid message role. Allowed values: ${CONVERSATION_MESSAGE_ROLES.join(', ')}`,
      });
    }
    const normalizedRole = role.trim();
    if (isCustomer(req) && normalizedRole !== 'user') {
      return res.status(403).json({
        status: 'fail',
        message: 'Customers may create user-role messages only',
      });
    }

    if (
      req.body.senderRole !== undefined &&
      (typeof req.body.senderRole !== 'string' ||
        !CONVERSATION_SENDER_ROLES.includes(req.body.senderRole) ||
        req.body.senderRole !== req.user.role)
    ) {
      return res.status(403).json({
        status: 'fail',
        message: 'Sender role is determined by the authenticated user',
      });
    }
    if (req.body.isInternal !== undefined && typeof req.body.isInternal !== 'boolean') {
      return res.status(400).json({
        status: 'fail',
        message: 'isInternal must be a boolean',
      });
    }
    if (isCustomer(req) && req.body.isInternal === true) {
      return res.status(403).json({
        status: 'fail',
        message: 'Customers cannot create internal messages',
      });
    }

    const metadataValidation =
      req.body.metadata === undefined
        ? { value: {} }
        : validateMetadata(req.body.metadata, 'Metadata');
    if (metadataValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: metadataValidation.error,
      });
    }

    const attachmentValidation = validateAttachments(req.body.attachments);
    if (attachmentValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: attachmentValidation.error,
      });
    }

    const toolCallsValidation = validateToolCalls(req.body.toolCalls);
    if (toolCallsValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: toolCallsValidation.error,
      });
    }
    if (toolCallsValidation.toolCalls.length > 0 && normalizedRole !== 'assistant') {
      return res.status(400).json({
        status: 'fail',
        message: 'toolCalls are allowed only on assistant messages',
      });
    }

    let toolCallId;
    if (normalizedRole === 'tool') {
      if (
        typeof req.body.toolCallId !== 'string' ||
        !req.body.toolCallId.trim() ||
        req.body.toolCallId.trim().length > 200
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'Tool messages require a toolCallId of at most 200 characters',
        });
      }
      toolCallId = req.body.toolCallId.trim();
    } else if (req.body.toolCallId !== undefined) {
      return res.status(400).json({
        status: 'fail',
        message: 'toolCallId is allowed only on tool messages',
      });
    }

    const internalMessage =
      req.body.isInternal === true || ['system', 'tool'].includes(normalizedRole);
    const message = await ConversationMessage.create({
      conversation: conversation._id,
      sender: req.user._id,
      senderRole: req.user.role,
      role: normalizedRole,
      content,
      toolCalls: toolCallsValidation.toolCalls,
      ...(toolCallId ? { toolCallId } : {}),
      attachments: attachmentValidation.attachments,
      isInternal: internalMessage,
      metadata: metadataValidation.value,
    });

    const updateResult = await Conversation.updateOne(
      { _id: conversation._id },
      {
        $inc: { messageCount: 1 },
        $max: { lastMessageAt: message.createdAt },
      }
    );
    if (updateResult.matchedCount !== 1) {
      await ConversationMessage.deleteOne({ _id: message._id });
      return res.status(404).json({
        status: 'fail',
        message: 'Conversation not found',
      });
    }

    const populatedMessage = await populateMessageSender(
      ConversationMessage.findById(message._id)
    );
    return res.status(201).json({
      status: 'success',
      message: 'Conversation message appended successfully',
      conversationMessage: populatedMessage,
    });
  } catch (error) {
    return next(error);
  }
};

const listConversationMessages = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid conversation ID format',
      });
    }

    const conversation = await validateConversationAccess(id, req, res);
    if (!conversation) return;

    const pagination = parsePageLimit(req.query || {});
    if (pagination.error) {
      return res.status(400).json({
        status: 'fail',
        message: pagination.error,
      });
    }
    const { page, limit, skip } = pagination.value;

    const filter = { conversation: conversation._id };
    if (isCustomer(req)) {
      filter.isInternal = { $ne: true };
    }

    const [messages, total] = await Promise.all([
      populateMessageSender(
        ConversationMessage.find(filter)
          .sort({ createdAt: 1, _id: 1 })
          .skip(skip)
          .limit(limit)
      ),
      ConversationMessage.countDocuments(filter),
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

module.exports = {
  createConversation,
  listConversations,
  getConversationById,
  updateConversation,
  archiveConversation,
  appendConversationMessage,
  listConversationMessages,
};
