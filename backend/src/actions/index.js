const crypto = require('crypto');
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Refund = require('../models/Refund');
const Ticket = require('../models/Ticket');
const Conversation = require('../models/Conversation');
const AiActionLog = require('../models/AiActionLog');
const { TICKET_PRIORITIES } = require('../models/Ticket');
const { AI_ACTION_ACTOR_ROLES } = require('../models/AiActionLog');
const { ROLES } = require('../middlewares/auth.middleware');
const {
  normalizeRefundAmount,
  validateRefundableOrder,
  hasRefundCapacity,
} = require('../services/refundPolicy');

const ACTION_NAMES = Object.freeze({
  GET_ORDER: 'orders.get',
  CREATE_REFUND: 'refunds.create',
  CREATE_TICKET: 'tickets.create',
});

const ACTIVE_REFUND_STATUSES = ['pending', 'approved', 'processed'];
const MAX_SUMMARY_LENGTH = 10000;

const isObjectPayload = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const toObjectId = (value) => {
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (
    typeof value !== 'string' ||
    !/^[0-9a-fA-F]{24}$/.test(value) ||
    !mongoose.Types.ObjectId.isValid(value)
  ) {
    return null;
  }
  return new mongoose.Types.ObjectId(value);
};

const createResult = ({
  ok,
  code,
  actionName,
  data = null,
  actionLogId = null,
  error = null,
}) => ({
  ok,
  code,
  actionName,
  data,
  actionLogId: actionLogId ? String(actionLogId) : null,
  error,
});

const validateActorContext = (ctx, actionName) => {
  if (!isObjectPayload(ctx)) {
    return {
      error: createResult({
        ok: false,
        code: 'INVALID_ACTOR_CONTEXT',
        actionName,
        error: 'A valid authenticated actor context is required',
      }),
    };
  }

  const nestedActor =
    isObjectPayload(ctx.user) ? ctx.user : isObjectPayload(ctx.actor) ? ctx.actor : null;
  const actorSource = nestedActor || ctx;
  const actorId =
    toObjectId(actorSource._id || actorSource.id || actorSource.userId) ||
    toObjectId(ctx.actorId || ctx.userId);
  const actorRole = actorSource.role || ctx.actorRole || ctx.role;
  const explicitActorIdValue = ctx.actorId || ctx.userId;
  const explicitActorId = toObjectId(explicitActorIdValue);

  if (
    !actorId ||
    typeof actorRole !== 'string' ||
    !AI_ACTION_ACTOR_ROLES.includes(actorRole) ||
    ![ROLES.CUSTOMER, ROLES.AGENT, ROLES.ADMIN].includes(actorRole) ||
    (actorSource.status !== undefined && actorSource.status !== 'active') ||
    (explicitActorIdValue !== undefined && explicitActorIdValue !== null && !explicitActorId)
  ) {
    return {
      error: createResult({
        ok: false,
        code: 'INVALID_ACTOR_CONTEXT',
        actionName,
        error: 'A valid active customer, agent, or admin actor is required',
      }),
    };
  }

  if (
    (ctx.actorRole !== undefined && ctx.actorRole !== actorRole) ||
    (ctx.role !== undefined && ctx.role !== actorRole) ||
    (explicitActorId && String(explicitActorId) !== String(actorId))
  ) {
    return {
      error: createResult({
        ok: false,
        code: 'ACTOR_ROLE_MISMATCH',
        actionName,
        error: 'Actor identity or role does not match the authenticated context',
      }),
    };
  }

  return {
    actor: {
      id: actorId,
      role: actorRole,
      isCustomer: actorRole === ROLES.CUSTOMER,
      isStaff: actorRole === ROLES.AGENT || actorRole === ROLES.ADMIN,
    },
  };
};

const sanitizeSummaryValue = (value, depth = 0) => {
  if (depth > 5) return '[truncated]';
  if (typeof value === 'string') {
    return value.length > 2000 ? `${value.slice(0, 1997)}...` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeSummaryValue(item, depth + 1));
  }
  if (!isObjectPayload(value)) return String(value);

  const result = {};
  for (const [key, nested] of Object.entries(value)) {
    if (/passwordhash|password|token|secret/i.test(key)) continue;
    result[key.slice(0, 100)] = sanitizeSummaryValue(nested, depth + 1);
  }
  return result;
};

const buildBoundedSummary = (source, allowedKeys = Object.keys(source || {})) => {
  const summary = {};
  if (!isObjectPayload(source)) return summary;
  for (const key of allowedKeys) {
    if (/passwordhash|password|token|secret/i.test(key)) continue;
    if (source[key] === undefined) continue;
    summary[key] = sanitizeSummaryValue(source[key]);
    if (JSON.stringify(summary).length > MAX_SUMMARY_LENGTH) {
      delete summary[key];
      summary.truncated = true;
      break;
    }
  }
  return summary;
};

const startActionLog = async ({
  actor,
  actionName,
  category,
  riskLevel,
  inputSummary,
  targetType = null,
  targetId = null,
  idempotencyKey = null,
}) =>
  AiActionLog.create({
    actor: actor.id,
    actorRole: actor.role,
    actionName,
    category,
    riskLevel,
    inputSummary: buildBoundedSummary(inputSummary),
    outputSummary: {},
    targetType,
    targetId,
    idempotencyKey,
    status: 'pending',
  });

const finishAction = async ({
  log,
  actionName,
  status,
  code,
  data = null,
  error = null,
  targetId,
  startedAt,
}) => {
  const safeError = error ? String(error).slice(0, 1000) : null;
  try {
    log.status = status;
    log.outputSummary = buildBoundedSummary(data ? { result: data } : {});
    log.errorCode = status === 'succeeded' ? null : code;
    log.errorMessage = status === 'succeeded' ? null : safeError;
    log.durationMs = Math.max(0, Date.now() - startedAt);
    if (targetId !== undefined) log.targetId = targetId;
    await log.save();
  } catch (logError) {
    return createResult({
      ok: false,
      code: 'ACTION_LOG_FINALIZATION_FAILED',
      actionName,
      data,
      actionLogId: log._id,
      error: 'Action result could not be finalized in the audit log',
    });
  }

  return createResult({
    ok: status === 'succeeded',
    code,
    actionName,
    data,
    actionLogId: log._id,
    error: safeError,
  });
};

const failBeforeLog = (actor, actionName, category, riskLevel, input, code, error, status = 'failed') =>
  startActionLog({
    actor,
    actionName,
    category,
    riskLevel,
    inputSummary: buildBoundedSummary(input),
  })
    .then((log) =>
      finishAction({
        log,
        actionName,
        status,
        code,
        error,
        startedAt: Date.now(),
      })
    )
    .catch(() =>
      createResult({
        ok: false,
        code: 'ACTION_LOG_FAILED',
        actionName,
        error: 'Unable to create the required action audit log',
      })
    );

const validatePayload = (input, allowedFields) => {
  if (!isObjectPayload(input)) {
    return { error: 'Action input must be an object' };
  }
  if (Object.keys(input).some((field) => !allowedFields.includes(field))) {
    return { error: 'Action input contains unsupported or server-managed fields' };
  }
  return { value: input };
};

const safeOrderSummary = (order) => ({
  id: String(order._id),
  userId: String(order.user),
  items: (order.items || []).slice(0, 50).map((item) => ({
    name: item.name,
    sku: item.sku || null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
  })),
  currency: order.currency,
  totalAmount: order.totalAmount,
  status: order.status,
  notes: order.notes ? order.notes.slice(0, 500) : null,
  createdAt: order.createdAt,
  updatedAt: order.updatedAt,
});

const safeRefundSummary = (refund) => ({
  id: String(refund._id),
  orderId: String(refund.order),
  userId: String(refund.user),
  amount: refund.amount,
  currency: refund.currency,
  reason: refund.reason,
  status: refund.status,
  createdAt: refund.createdAt,
});

const safeTicketSummary = (ticket) => ({
  id: String(ticket._id),
  ticketNumber: ticket.ticketNumber,
  userId: String(ticket.user),
  subject: ticket.subject,
  description: ticket.description,
  category: ticket.category,
  priority: ticket.priority,
  status: ticket.status,
  orderId: ticket.order ? String(ticket.order) : null,
  createdAt: ticket.createdAt,
});

const finishFailure = (log, actionName, code, error, startedAt, status = 'failed', targetId) =>
  finishAction({
    log,
    actionName,
    status,
    code,
    error,
    startedAt,
    targetId,
  });

const getOrderAction = async (ctx, input) => {
  const actionName = ACTION_NAMES.GET_ORDER;
  const context = validateActorContext(ctx, actionName);
  if (context.error) return context.error;
  const { actor } = context;
  const summary = buildBoundedSummary(input, ['orderId']);
  let log;
  const startedAt = Date.now();

  try {
    log = await startActionLog({
      actor,
      actionName,
      category: 'order',
      riskLevel: 'low',
      inputSummary: summary,
      targetType: 'Order',
      targetId: toObjectId(input && input.orderId),
    });
  } catch (error) {
    return createResult({
      ok: false,
      code: 'ACTION_LOG_FAILED',
      actionName,
      error: 'Unable to create the required action audit log',
    });
  }

  const payload = validatePayload(input, ['orderId']);
  if (payload.error) {
    return finishFailure(log, actionName, 'INVALID_INPUT', payload.error, startedAt);
  }

  const orderId = toObjectId(input.orderId);
  if (!orderId) {
    return finishFailure(log, actionName, 'INVALID_ORDER_ID', 'A valid orderId is required', startedAt);
  }

  try {
    const order = await Order.findById(orderId).select(
      'user items currency totalAmount status notes createdAt updatedAt'
    );
    if (!order) {
      return finishFailure(log, actionName, 'ORDER_NOT_FOUND', 'Order not found', startedAt, 'failed', orderId);
    }
    if (actor.isCustomer && String(order.user) !== String(actor.id)) {
      return finishFailure(
        log,
        actionName,
        'ORDER_ACCESS_DENIED',
        'You do not have permission to access this order',
        startedAt,
        'denied',
        orderId
      );
    }

    const data = { order: safeOrderSummary(order) };
    return finishAction({
      log,
      actionName,
      status: 'succeeded',
      code: 'OK',
      data,
      startedAt,
      targetId: orderId,
    });
  } catch (error) {
    return finishFailure(
      log,
      actionName,
      'ORDER_LOOKUP_FAILED',
      'Unable to retrieve the order',
      startedAt,
      'failed',
      orderId
    );
  }
};

const normalizeIdempotencyKey = (value) => {
  if (value === undefined || value === null) return { value: null };
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    return { error: 'idempotencyKey must be a non-empty string of at most 200 characters' };
  }
  return { value: value.trim() };
};

const refundRequestMatches = (existingLog, requestSummary) =>
  existingLog.inputSummary &&
  String(existingLog.inputSummary.orderId) === String(requestSummary.orderId) &&
  Number(existingLog.inputSummary.amount) === Number(requestSummary.amount) &&
  String(existingLog.inputSummary.reason) === String(requestSummary.reason);

const replayRefundAction = async (existingLog, requestSummary) => {
  if (!refundRequestMatches(existingLog, requestSummary)) {
    return createResult({
      ok: false,
      code: 'IDEMPOTENCY_CONFLICT',
      actionName: ACTION_NAMES.CREATE_REFUND,
      actionLogId: existingLog._id,
      error: 'idempotencyKey was already used for a different refund request',
    });
  }
  if (existingLog.status === 'pending') {
    return createResult({
      ok: false,
      code: 'ACTION_IN_PROGRESS',
      actionName: ACTION_NAMES.CREATE_REFUND,
      actionLogId: existingLog._id,
      error: 'A refund action with this idempotencyKey is still in progress',
    });
  }

  const data =
    existingLog.outputSummary &&
    existingLog.outputSummary.result &&
    typeof existingLog.outputSummary.result === 'object'
      ? existingLog.outputSummary.result
      : null;
  return createResult({
    ok: existingLog.status === 'succeeded',
    code: existingLog.status === 'succeeded' ? 'IDEMPOTENT_REPLAY' : existingLog.errorCode,
    actionName: ACTION_NAMES.CREATE_REFUND,
    data,
    actionLogId: existingLog._id,
    error: existingLog.status === 'succeeded' ? null : existingLog.errorMessage,
  });
};

const createRefundAction = async (ctx, input) => {
  const actionName = ACTION_NAMES.CREATE_REFUND;
  const context = validateActorContext(ctx, actionName);
  if (context.error) return context.error;
  const { actor } = context;
  const inputSummary = buildBoundedSummary(input, [
    'orderId',
    'amount',
    'reason',
    'idempotencyKey',
  ]);
  const startedAt = Date.now();
  const payload = validatePayload(input, ['orderId', 'amount', 'reason', 'idempotencyKey']);

  if (payload.error) {
    return failBeforeLog(
      actor,
      actionName,
      'refund',
      'high',
      inputSummary,
      'INVALID_INPUT',
      payload.error
    );
  }

  const orderId = toObjectId(input.orderId);
  if (!orderId) {
    return failBeforeLog(
      actor,
      actionName,
      'refund',
      'high',
      inputSummary,
      'INVALID_ORDER_ID',
      'A valid orderId is required'
    );
  }
  const amountValidation = normalizeRefundAmount(input.amount);
  if (amountValidation.error) {
    return failBeforeLog(
      actor,
      actionName,
      'refund',
      'high',
      inputSummary,
      'INVALID_AMOUNT',
      amountValidation.error
    );
  }
  if (typeof input.reason !== 'string' || !input.reason.trim()) {
    return failBeforeLog(
      actor,
      actionName,
      'refund',
      'high',
      inputSummary,
      'INVALID_REASON',
      'Refund reason is required'
    );
  }
  if (input.reason.trim().length > 1000) {
    return failBeforeLog(
      actor,
      actionName,
      'refund',
      'high',
      inputSummary,
      'INVALID_REASON',
      'Refund reason cannot exceed 1000 characters'
    );
  }

  const idempotency = normalizeIdempotencyKey(input.idempotencyKey);
  if (idempotency.error) {
    return failBeforeLog(
      actor,
      actionName,
      'refund',
      'high',
      inputSummary,
      'INVALID_IDEMPOTENCY_KEY',
      idempotency.error
    );
  }

  const normalizedRequest = {
    orderId: String(orderId),
    amount: amountValidation.normalizedAmount,
    reason: input.reason.trim(),
  };

  if (idempotency.value) {
    try {
      const existingLog = await AiActionLog.findOne({
        actor: actor.id,
        actionName,
        category: 'refund',
        idempotencyKey: idempotency.value,
      });
      if (existingLog) return replayRefundAction(existingLog, normalizedRequest);
    } catch (error) {
      return createResult({
        ok: false,
        code: 'IDEMPOTENCY_LOOKUP_FAILED',
        actionName,
        error: 'Unable to verify refund idempotency',
      });
    }
  }

  let log;
  try {
    log = await startActionLog({
      actor,
      actionName,
      category: 'refund',
      riskLevel: 'high',
      inputSummary: normalizedRequest,
      targetType: 'Order',
      targetId: orderId,
      idempotencyKey: idempotency.value,
    });
  } catch (error) {
    return createResult({
      ok: false,
      code: 'ACTION_LOG_FAILED',
      actionName,
      error: 'Unable to create the required action audit log',
    });
  }

  try {
    const order = await Order.findById(orderId).select(
      'user currency totalAmount status'
    );
    if (!order) {
      return finishFailure(log, actionName, 'ORDER_NOT_FOUND', 'Order not found', startedAt, 'failed', orderId);
    }
    if (actor.isCustomer && String(order.user) !== String(actor.id)) {
      return finishFailure(
        log,
        actionName,
        'ORDER_ACCESS_DENIED',
        'You do not have permission to request a refund for this order',
        startedAt,
        'denied',
        orderId
      );
    }

    const orderError = validateRefundableOrder(order);
    if (orderError.error) {
      return finishFailure(
        log,
        actionName,
        orderError.code,
        orderError.error,
        startedAt,
        'failed',
        orderId
      );
    }

    const existingRefunds = await Refund.find({
      order: order._id,
      status: { $in: ACTIVE_REFUND_STATUSES },
    }).select('amount reason status');
    const duplicateRefund = existingRefunds.some(
      (refund) =>
        Math.round(refund.amount * 100) === amountValidation.amountCents &&
        refund.reason.trim().toLowerCase() === normalizedRequest.reason.toLowerCase()
    );
    if (duplicateRefund) {
      return finishFailure(
        log,
        actionName,
        'DUPLICATE_REFUND',
        'An active refund with the same amount and reason already exists for this order',
        startedAt,
        'denied',
        orderId
      );
    }
    if (!hasRefundCapacity(order, existingRefunds, amountValidation.amountCents)) {
      return finishFailure(
        log,
        actionName,
        'REFUND_LIMIT_EXCEEDED',
        'Total refund amount exceeds the order total',
        startedAt,
        'denied',
        orderId
      );
    }

    const refund = await Refund.create({
      order: order._id,
      user: order.user,
      amount: amountValidation.normalizedAmount,
      currency: order.currency || 'USD',
      reason: normalizedRequest.reason,
      status: 'pending',
      reviewedBy: null,
      reviewNotes: null,
    });
    const data = { refund: safeRefundSummary(refund) };
    return finishAction({
      log,
      actionName,
      status: 'succeeded',
      code: 'OK',
      data,
      startedAt,
      targetId: order._id,
    });
  } catch (error) {
    return finishFailure(
      log,
      actionName,
      'REFUND_CREATION_FAILED',
      'Unable to create the refund request',
      startedAt,
      'failed',
      orderId
    );
  }
};

const createTicketAction = async (ctx, input) => {
  const actionName = ACTION_NAMES.CREATE_TICKET;
  const context = validateActorContext(ctx, actionName);
  if (context.error) return context.error;
  const { actor } = context;
  const inputSummary = buildBoundedSummary(input, [
    'subject',
    'description',
    'priority',
    'category',
    'conversationId',
    'orderId',
  ]);
  const startedAt = Date.now();
  let log;

  try {
    log = await startActionLog({
      actor,
      actionName,
      category: 'ticket',
      riskLevel: 'medium',
      inputSummary,
    });
  } catch (error) {
    return createResult({
      ok: false,
      code: 'ACTION_LOG_FAILED',
      actionName,
      error: 'Unable to create the required action audit log',
    });
  }

  const payload = validatePayload(input, [
    'subject',
    'description',
    'priority',
    'category',
    'conversationId',
    'orderId',
  ]);
  if (payload.error) {
    return finishFailure(log, actionName, 'INVALID_INPUT', payload.error, startedAt);
  }
  if (typeof input.subject !== 'string' || !input.subject.trim()) {
    return finishFailure(
      log,
      actionName,
      'INVALID_SUBJECT',
      'Ticket subject is required',
      startedAt
    );
  }
  if (input.subject.trim().length > 200) {
    return finishFailure(
      log,
      actionName,
      'INVALID_SUBJECT',
      'Ticket subject cannot exceed 200 characters',
      startedAt
    );
  }
  if (typeof input.description !== 'string' || !input.description.trim()) {
    return finishFailure(
      log,
      actionName,
      'INVALID_DESCRIPTION',
      'Ticket description is required',
      startedAt
    );
  }
  if (input.description.trim().length > 10000) {
    return finishFailure(
      log,
      actionName,
      'INVALID_DESCRIPTION',
      'Ticket description cannot exceed 10000 characters',
      startedAt
    );
  }

  let priority = 'medium';
  if (input.priority !== undefined) {
    if (typeof input.priority !== 'string' || !TICKET_PRIORITIES.includes(input.priority.trim())) {
      return finishFailure(
        log,
        actionName,
        'INVALID_PRIORITY',
        `Priority must be one of: ${TICKET_PRIORITIES.join(', ')}`,
        startedAt
      );
    }
    priority = input.priority.trim();
  }

  let category = 'general';
  if (input.category !== undefined) {
    if (typeof input.category !== 'string' || !input.category.trim()) {
      return finishFailure(
        log,
        actionName,
        'INVALID_CATEGORY',
        'Ticket category must be a non-empty string',
        startedAt
      );
    }
    category = input.category.trim();
  }

  const conversationId =
    input.conversationId === undefined || input.conversationId === null
      ? null
      : toObjectId(input.conversationId);
  if (input.conversationId !== undefined && input.conversationId !== null && !conversationId) {
    return finishFailure(
      log,
      actionName,
      'INVALID_CONVERSATION_ID',
      'A valid conversationId is required',
      startedAt
    );
  }

  const orderId =
    input.orderId === undefined || input.orderId === null ? null : toObjectId(input.orderId);
  if (input.orderId !== undefined && input.orderId !== null && !orderId) {
    return finishFailure(
      log,
      actionName,
      'INVALID_ORDER_ID',
      'A valid orderId is required',
      startedAt
    );
  }

  let createdTicket = null;
  let linkedConversationId = null;
  try {
    const [conversation, order] = await Promise.all([
      conversationId ? Conversation.findById(conversationId).select('customer linkedTicket') : null,
      orderId ? Order.findById(orderId).select('user') : null,
    ]);
    if (conversationId && !conversation) {
      return finishFailure(
        log,
        actionName,
        'CONVERSATION_NOT_FOUND',
        'Conversation not found',
        startedAt
      );
    }
    if (orderId && !order) {
      return finishFailure(log, actionName, 'ORDER_NOT_FOUND', 'Order not found', startedAt);
    }
    if (conversation) log.conversation = conversation._id;

    const linkedCustomerId = conversation
      ? conversation.customer
      : order
        ? order.user
        : actor.id;
    if (conversation && order && String(conversation.customer) !== String(order.user)) {
      return finishFailure(
        log,
        actionName,
        'LINKED_RESOURCE_OWNER_MISMATCH',
        'The linked conversation and order belong to different customers',
        startedAt,
        'denied'
      );
    }
    if (
      actor.isCustomer &&
      String(linkedCustomerId) !== String(actor.id)
    ) {
      return finishFailure(
        log,
        actionName,
        'LINKED_RESOURCE_ACCESS_DENIED',
        'You do not have permission to create a ticket for the linked resource',
        startedAt,
        'denied'
      );
    }
    if (conversation && conversation.linkedTicket) {
      return finishFailure(
        log,
        actionName,
        'CONVERSATION_ALREADY_LINKED',
        'Conversation already has a linked ticket',
        startedAt,
        'denied'
      );
    }

    const ticket = await Ticket.create({
      ticketNumber: `ACT-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      user: linkedCustomerId,
      subject: input.subject.trim(),
      description: input.description.trim(),
      category,
      priority,
      status: 'open',
      order: order ? order._id : null,
    });
    createdTicket = ticket;
    log.ticket = ticket._id;

    if (conversation) {
      const linkResult = await Conversation.updateOne(
        { _id: conversation._id, linkedTicket: null },
        { $set: { linkedTicket: ticket._id } }
      );
      if (linkResult.matchedCount !== 1) {
        await Ticket.deleteOne({ _id: ticket._id });
        createdTicket = null;
        log.ticket = null;
        return finishFailure(
          log,
          actionName,
          'CONVERSATION_ALREADY_LINKED',
          'Conversation already has a linked ticket',
          startedAt,
          'denied'
        );
      }
      linkedConversationId = conversation._id;
    }

    const data = { ticket: safeTicketSummary(ticket) };
    return finishAction({
      log,
      actionName,
      status: 'succeeded',
      code: 'OK',
      data,
      startedAt,
      targetId: ticket._id,
    });
  } catch (error) {
    if (createdTicket) {
      try {
        if (linkedConversationId) {
          await Conversation.updateOne(
            { _id: linkedConversationId, linkedTicket: createdTicket._id },
            { $set: { linkedTicket: null } }
          );
        }
        await Ticket.deleteOne({ _id: createdTicket._id });
        log.ticket = null;
      } catch (cleanupError) {
        return finishFailure(
          log,
          actionName,
          'TICKET_COMPENSATION_FAILED',
          'Ticket creation failed and its exact-record cleanup also failed',
          startedAt,
          'failed',
          createdTicket._id
        );
      }
    }
    return finishFailure(
      log,
      actionName,
      'TICKET_CREATION_FAILED',
      'Unable to create the ticket',
      startedAt
    );
  }
};

const actions = Object.freeze({
  getOrder: getOrderAction,
  createRefund: createRefundAction,
  createTicket: createTicketAction,
});

module.exports = {
  ACTION_NAMES,
  actions,
  getOrderAction,
  createRefundAction,
  createTicketAction,
  helpers: {
    toObjectId,
    validateActorContext,
    buildBoundedSummary,
    createResult,
  },
};
