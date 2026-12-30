const mongoose = require('mongoose');
const AiActionLog = require('../models/AiActionLog');
const {
  AI_ACTION_CATEGORIES,
  AI_ACTION_STATUSES,
  AI_ACTION_RISK_LEVELS,
  MAX_SUMMARY_LENGTH,
} = require('../models/AiActionLog');
const Conversation = require('../models/Conversation');
const Ticket = require('../models/Ticket');
const { ROLES } = require('../middlewares/auth.middleware');
const {
  rejectUnknownQueryParams,
  parsePagination,
  createPaginationMeta,
  parseEnumFilter,
  parseObjectIdFilter,
  parseSearch,
  parseDateRange,
} = require('../utils/queryPagination');

const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  pending: ['succeeded', 'failed', 'denied', 'rolled_back'],
  failed: ['rolled_back'],
  succeeded: [],
  denied: [],
  rolled_back: [],
});

const isObjectPayload = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const hasPasswordHashKey = (value) => {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasPasswordHashKey);
  return Object.entries(value).some(
    ([key, nested]) => key.toLowerCase() === 'passwordhash' || hasPasswordHashKey(nested)
  );
};

const validateSummary = (value, field) => {
  if (!isObjectPayload(value)) {
    return { error: `${field} must be an object` };
  }
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    return { error: `${field} must be a valid JSON object` };
  }
  if (serialized.length > MAX_SUMMARY_LENGTH) {
    return { error: `${field} cannot exceed ${MAX_SUMMARY_LENGTH} characters` };
  }
  if (hasPasswordHashKey(value)) {
    return { error: `${field} cannot contain passwordHash` };
  }
  return { value };
};

const populateLog = (query) =>
  query
    .populate('actor', 'name email role')
    .populate('conversation', 'title status customer')
    .populate('ticket', 'ticketNumber subject status user');

const validateOptionalReference = async ({
  value,
  Model,
  field,
  ownerField,
  actorId,
  isCustomer,
  res,
}) => {
  if (value === undefined || value === null) return { value: null };
  if (typeof value !== 'string' || !mongoose.Types.ObjectId.isValid(value)) {
    res.status(400).json({
      status: 'fail',
      message: `${field} must be a valid ObjectId`,
    });
    return null;
  }

  const document = await Model.findById(value).select(ownerField);
  if (!document) {
    res.status(404).json({
      status: 'fail',
      message: `${field} reference not found`,
    });
    return null;
  }

  if (isCustomer && String(document[ownerField]) !== String(actorId)) {
    res.status(403).json({
      status: 'fail',
      message: `You do not have permission to reference this ${field}`,
    });
    return null;
  }

  return { value: document._id };
};

const createAiActionLog = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!isObjectPayload(body)) {
      return res.status(400).json({
        status: 'fail',
        message: 'AI action log payload must be an object',
      });
    }

    const supportedFields = new Set([
      'actionName',
      'category',
      'targetType',
      'targetId',
      'conversation',
      'ticket',
      'riskLevel',
      'inputSummary',
      'idempotencyKey',
      'metadata',
    ]);
    if (Object.keys(body).some((field) => !supportedFields.has(field))) {
      return res.status(400).json({
        status: 'fail',
        message: 'AI action log payload contains unsupported or server-managed fields',
      });
    }

    if (typeof body.actionName !== 'string' || !body.actionName.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'Action name is required',
      });
    }
    if (body.actionName.trim().length > 120) {
      return res.status(400).json({
        status: 'fail',
        message: 'Action name cannot exceed 120 characters',
      });
    }

    let category = 'other';
    if (body.category !== undefined) {
      if (
        typeof body.category !== 'string' ||
        !AI_ACTION_CATEGORIES.includes(body.category.trim())
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid category. Allowed values: ${AI_ACTION_CATEGORIES.join(', ')}`,
        });
      }
      category = body.category.trim();
    }

    if (req.user.role === ROLES.CUSTOMER && category === 'system') {
      return res.status(403).json({
        status: 'fail',
        message: 'Customers cannot create system action logs',
      });
    }

    let riskLevel = 'low';
    if (body.riskLevel !== undefined) {
      if (
        typeof body.riskLevel !== 'string' ||
        !AI_ACTION_RISK_LEVELS.includes(body.riskLevel.trim())
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid riskLevel. Allowed values: ${AI_ACTION_RISK_LEVELS.join(', ')}`,
        });
      }
      riskLevel = body.riskLevel.trim();
    }
    if (req.user.role === ROLES.CUSTOMER && riskLevel === 'high') {
      return res.status(403).json({
        status: 'fail',
        message: 'Customers cannot create high-risk action logs',
      });
    }

    let targetType = null;
    if (body.targetType !== undefined && body.targetType !== null) {
      if (typeof body.targetType !== 'string' || !body.targetType.trim()) {
        return res.status(400).json({
          status: 'fail',
          message: 'targetType must be a non-empty string',
        });
      }
      targetType = body.targetType.trim();
      if (targetType.length > 60) {
        return res.status(400).json({
          status: 'fail',
          message: 'targetType cannot exceed 60 characters',
        });
      }
    }

    let targetId = null;
    if (body.targetId !== undefined && body.targetId !== null) {
      if (
        typeof body.targetId !== 'string' ||
        !mongoose.Types.ObjectId.isValid(body.targetId)
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'targetId must be a valid ObjectId',
        });
      }
      targetId = body.targetId;
    }

    const conversationResult = await validateOptionalReference({
      value: body.conversation,
      Model: Conversation,
      field: 'conversation',
      ownerField: 'customer',
      actorId: req.user._id,
      isCustomer: req.user.role === ROLES.CUSTOMER,
      res,
    });
    if (!conversationResult) return;

    const ticketResult = await validateOptionalReference({
      value: body.ticket,
      Model: Ticket,
      field: 'ticket',
      ownerField: 'user',
      actorId: req.user._id,
      isCustomer: req.user.role === ROLES.CUSTOMER,
      res,
    });
    if (!ticketResult) return;

    const summaryFields = {};
    for (const field of ['inputSummary', 'metadata']) {
      if (body[field] !== undefined) {
        const validation = validateSummary(body[field], field);
        if (validation.error) {
          return res.status(400).json({
            status: 'fail',
            message: validation.error,
          });
        }
        summaryFields[field] = validation.value;
      }
    }

    if (body.idempotencyKey !== undefined && body.idempotencyKey !== null) {
      if (
        typeof body.idempotencyKey !== 'string' ||
        !body.idempotencyKey.trim() ||
        body.idempotencyKey.trim().length > 200
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'idempotencyKey must be a non-empty string of at most 200 characters',
        });
      }
    }

    const log = await AiActionLog.create({
      actor: req.user._id,
      actorRole: req.user.role,
      actionName: body.actionName.trim(),
      category,
      targetType,
      targetId,
      conversation: conversationResult.value,
      ticket: ticketResult.value,
      status: 'pending',
      riskLevel,
      inputSummary: summaryFields.inputSummary || {},
      outputSummary: {},
      idempotencyKey:
        typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : null,
      metadata: summaryFields.metadata || {},
    });
    const populatedLog = await populateLog(AiActionLog.findById(log._id));

    return res.status(201).json({
      status: 'success',
      message: 'AI action log created successfully',
      aiActionLog: populatedLog,
    });
  } catch (error) {
    return next(error);
  }
};

const listAiActionLogs = async (req, res, next) => {
  try {
    const query = req.query || {};
    const allowedQuery = rejectUnknownQueryParams(
      query,
      new Set([
        'actor',
        'category',
        'status',
        'riskLevel',
        'conversation',
        'ticket',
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
        'actionName',
        'category',
        'status',
        'riskLevel',
        'durationMs',
      ]),
      defaultSort: '-createdAt',
    });
    if (pagination.error) {
      return res.status(400).json({ status: 'fail', message: pagination.error });
    }

    const actor = parseObjectIdFilter(query.actor, 'actor');
    const conversation = parseObjectIdFilter(query.conversation, 'conversation');
    const ticket = parseObjectIdFilter(query.ticket, 'ticket');
    const category = parseEnumFilter(query.category, 'category', AI_ACTION_CATEGORIES);
    const status = parseEnumFilter(query.status, 'status', AI_ACTION_STATUSES);
    const riskLevel = parseEnumFilter(query.riskLevel, 'riskLevel', AI_ACTION_RISK_LEVELS);
    const dateRange = parseDateRange(query);
    const search = parseSearch(query.search);
    for (const result of [
      actor,
      conversation,
      ticket,
      category,
      status,
      riskLevel,
      dateRange,
      search,
    ]) {
      if (result.error) {
        return res.status(400).json({ status: 'fail', message: result.error });
      }
    }

    const filter = {};

    if (req.user.role === ROLES.CUSTOMER) {
      filter.actor = req.user._id;
      if (actor.value && String(actor.value) !== String(req.user._id)) {
        return res.status(403).json({
          status: 'fail',
          message: 'Customers may list only their own action logs',
        });
      }
    } else if (actor.value) {
      filter.actor = actor.value;
    }

    if (category.value) filter.category = category.value;
    if (status.value) filter.status = status.value;
    if (riskLevel.value) filter.riskLevel = riskLevel.value;
    if (conversation.value) filter.conversation = conversation.value;
    if (ticket.value) filter.ticket = ticket.value;
    if (dateRange.value.createdAt) filter.createdAt = dateRange.value.createdAt;
    if (search.value) {
      filter.$or = [
        { actionName: search.value },
        { targetType: search.value },
        { errorCode: search.value },
      ];
    }

    const [logs, total] = await Promise.all([
      populateLog(
        AiActionLog.find(filter)
          .sort(pagination.value.sort)
          .skip(pagination.value.skip)
          .limit(pagination.value.limit)
      ),
      AiActionLog.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: 'success',
      results: logs.length,
      pagination: createPaginationMeta(
        pagination.value.page,
        pagination.value.limit,
        total
      ),
      aiActionLogs: logs,
    });
  } catch (error) {
    return next(error);
  }
};

const getAiActionLogById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid AI action log ID format',
      });
    }

    const log = await populateLog(AiActionLog.findById(id));
    if (!log) {
      return res.status(404).json({
        status: 'fail',
        message: 'AI action log not found',
      });
    }
    if (req.user.role === ROLES.CUSTOMER && String(log.actor && log.actor._id) !== String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You do not have permission to view this AI action log',
      });
    }

    return res.status(200).json({
      status: 'success',
      aiActionLog: log,
    });
  } catch (error) {
    return next(error);
  }
};

const updateAiActionLog = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid AI action log ID format',
      });
    }
    if (!isObjectPayload(req.body) || Object.keys(req.body).length === 0) {
      return res.status(400).json({
        status: 'fail',
        message: 'AI action log update must be a non-empty object',
      });
    }

    const supportedFields = new Set([
      'status',
      'outputSummary',
      'errorCode',
      'errorMessage',
      'durationMs',
    ]);
    if (Object.keys(req.body).some((field) => !supportedFields.has(field))) {
      return res.status(400).json({
        status: 'fail',
        message: 'AI action log update contains unsupported fields',
      });
    }

    const log = await AiActionLog.findById(id);
    if (!log) {
      return res.status(404).json({
        status: 'fail',
        message: 'AI action log not found',
      });
    }

    if (req.body.status !== undefined) {
      if (
        typeof req.body.status !== 'string' ||
        !AI_ACTION_STATUSES.includes(req.body.status.trim())
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid status. Allowed values: ${AI_ACTION_STATUSES.join(', ')}`,
        });
      }
      const nextStatus = req.body.status.trim();
      const allowedNext = ALLOWED_STATUS_TRANSITIONS[log.status] || [];
      if (!allowedNext.includes(nextStatus)) {
        return res.status(400).json({
          status: 'fail',
          message: `Cannot transition AI action status from '${log.status}' to '${nextStatus}'`,
        });
      }
      log.status = nextStatus;
    }

    if (req.body.outputSummary !== undefined) {
      const validation = validateSummary(req.body.outputSummary, 'outputSummary');
      if (validation.error) {
        return res.status(400).json({
          status: 'fail',
          message: validation.error,
        });
      }
      log.outputSummary = validation.value;
    }

    for (const field of ['errorCode', 'errorMessage']) {
      if (req.body[field] === undefined) continue;
      const maximum = field === 'errorCode' ? 80 : 1000;
      if (
        req.body[field] !== null &&
        (typeof req.body[field] !== 'string' || req.body[field].trim().length > maximum)
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `${field} must be a string of at most ${maximum} characters or null`,
        });
      }
      log[field] =
        typeof req.body[field] === 'string' ? req.body[field].trim() || null : null;
    }

    if (req.body.durationMs !== undefined) {
      if (
        typeof req.body.durationMs !== 'number' ||
        !Number.isFinite(req.body.durationMs) ||
        req.body.durationMs < 0
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'durationMs must be a finite number greater than or equal to 0',
        });
      }
      log.durationMs = req.body.durationMs;
    }

    await log.save();
    const populatedLog = await populateLog(AiActionLog.findById(log._id));
    return res.status(200).json({
      status: 'success',
      message: 'AI action log updated successfully',
      aiActionLog: populatedLog,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createAiActionLog,
  listAiActionLogs,
  getAiActionLogById,
  updateAiActionLog,
};
