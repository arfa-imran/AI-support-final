const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const Refund = require('../src/models/Refund');
const Ticket = require('../src/models/Ticket');
const Conversation = require('../src/models/Conversation');
const AiActionLog = require('../src/models/AiActionLog');
const {
  ACTION_NAMES,
  getOrderAction,
  createRefundAction,
  createTicketAction,
  helpers,
} = require('../src/actions');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';

const testResults = [];
const actionResults = [];
const createdIds = {
  users: [],
  orders: [],
  refunds: [],
  conversations: [],
  tickets: [],
  logs: [],
};
const deletedCounts = {
  users: 0,
  orders: 0,
  refunds: 0,
  conversations: 0,
  tickets: 0,
  logs: 0,
};
let databaseVerified = false;

const record = (id, name, passed, details = {}) => {
  testResults.push({
    id,
    name,
    status: passed ? 'PASS' : 'FAIL',
    details,
  });
  if (!passed) process.exitCode = 1;
};

const hasPasswordHash = (value) =>
  Boolean(value && JSON.stringify(value).toLowerCase().includes('passwordhash'));

const trackResultLog = (result) => {
  if (
    result &&
    result.actionLogId &&
    !createdIds.logs.some((id) => String(id) === String(result.actionLogId))
  ) {
    createdIds.logs.push(result.actionLogId);
  }
};

const createUser = async (role, suffix) => {
  const password = crypto.randomBytes(16).toString('hex');
  const user = await User.create({
    name: `AI Actions ${suffix}`,
    email: `test.ai-actions.${suffix}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}@example.com`,
    passwordHash: await bcrypt.hash(password, 10),
    role,
    status: 'active',
  });
  createdIds.users.push(user._id);
  return { _id: user._id, id: user._id, role, status: 'active' };
};

const createOrder = async (userId, amount, status = 'confirmed') => {
  const order = await Order.create({
    user: userId,
    items: [{ name: 'Test item', sku: 'AI-ACTIONS-TEST', quantity: 1, unitPrice: amount }],
    currency: 'USD',
    totalAmount: amount,
    status,
  });
  createdIds.orders.push(order._id);
  return order;
};

const createConversation = async (customerId) => {
  const conversation = await Conversation.create({
    customer: customerId,
    channel: 'api',
    status: 'active',
    title: 'AI actions test conversation',
  });
  createdIds.conversations.push(conversation._id);
  return conversation;
};

const callAction = async (action, context, input) => {
  const result = await action(context, input);
  actionResults.push(result);
  trackResultLog(result);
  return result;
};

const exactDelete = async (ids, Model, key) => {
  for (const id of ids) {
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error('Safety abort: database name changed during exact-_id cleanup');
    }
    const deletion = await Model.deleteOne({ _id: id }).maxTimeMS(5000);
    deletedCounts[key] += deletion.deletedCount || 0;
  }
};

const runAiActionsTests = async () => {
  try {
    const summaryProbe = helpers.buildBoundedSummary({
      passwordHash: 'must-not-be-recorded',
      nested: { accessToken: 'must-not-be-recorded-either' },
      safe: 'kept',
    });
    record('SUMMARY-SANITIZATION', 'Remove credential fields from bounded summaries', !hasPasswordHash(summaryProbe) && !JSON.stringify(summaryProbe).includes('accessToken'), {
      summary: summaryProbe,
    });

    if (!config.mongodbUri) throw new Error('MONGODB_URI is not configured');
    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 8000,
    });
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error('Safety abort: connected database is not ai-customer-support-test');
    }
    databaseVerified = true;

    const customer = await createUser(ROLES.CUSTOMER, 'customer');
    const otherCustomer = await createUser(ROLES.CUSTOMER, 'other-customer');
    const agent = await createUser(ROLES.AGENT, 'agent');
    const customerOrder = await createOrder(customer._id, 100);
    const otherOrder = await createOrder(otherCustomer._id, 50);
    const cancelledOrder = await createOrder(customer._id, 30, 'cancelled');
    const customerConversation = await createConversation(customer._id);
    const otherConversation = await createConversation(otherCustomer._id);

    let result = await callAction(getOrderAction, customer, {});
    record('ORDER-MISSING-ID', 'Reject missing order ID', !result.ok && result.code === 'INVALID_ORDER_ID', {
      code: result.code,
    });

    result = await callAction(getOrderAction, customer, { orderId: 'bad-id' });
    record('ORDER-INVALID-ID', 'Reject invalid order ID', !result.ok && result.code === 'INVALID_ORDER_ID', {
      code: result.code,
      actionLogId: result.actionLogId,
    });

    result = await callAction(getOrderAction, customer, { orderId: new mongoose.Types.ObjectId().toString() });
    record('ORDER-MISSING', 'Return missing-order failure', !result.ok && result.code === 'ORDER_NOT_FOUND', {
      code: result.code,
    });

    result = await callAction(getOrderAction, customer, { orderId: otherOrder._id.toString() });
    record('ORDER-CROSS-CUSTOMER', 'Deny cross-customer order access', !result.ok && result.code === 'ORDER_ACCESS_DENIED', {
      code: result.code,
      logged: Boolean(result.actionLogId),
    });

    result = await callAction(getOrderAction, customer, { orderId: customerOrder._id.toString() });
    record('ORDER-OWNER', 'Allow order owner lookup without sensitive fields', result.ok && !hasPasswordHash(result), {
      code: result.code,
      containsPasswordHash: hasPasswordHash(result),
    });

    result = await callAction(getOrderAction, agent, { orderId: otherOrder._id.toString() });
    record('ORDER-STAFF', 'Allow staff order lookup', result.ok && result.data.order.id === String(otherOrder._id), {
      code: result.code,
    });

    result = await callAction(createRefundAction, customer, {
      orderId: customerOrder._id.toString(),
      amount: -1,
      reason: 'Invalid amount',
    });
    record('REFUND-INVALID-AMOUNT', 'Reject invalid refund amount', !result.ok && result.code === 'INVALID_AMOUNT', {
      code: result.code,
    });

    result = await callAction(createRefundAction, customer, {
      orderId: otherOrder._id.toString(),
      amount: 10,
      reason: 'Cross customer',
    });
    record('REFUND-CROSS-CUSTOMER', 'Deny refund against another customer order', !result.ok && result.code === 'ORDER_ACCESS_DENIED', {
      code: result.code,
    });

    result = await callAction(createRefundAction, customer, {
      orderId: cancelledOrder._id.toString(),
      amount: 10,
      reason: 'Cancelled order',
    });
    record('REFUND-INVALID-STATE', 'Reject refund for cancelled order', !result.ok && result.code === 'ORDER_CANCELLED', {
      code: result.code,
    });

    const refundInput = {
      orderId: customerOrder._id.toString(),
      amount: 25,
      reason: 'Damaged item',
      idempotencyKey: `refund-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    };
    result = await callAction(createRefundAction, customer, refundInput);
    const createdRefundId = result.data && result.data.refund && result.data.refund.id;
    if (createdRefundId) createdIds.refunds.push(createdRefundId);
    record('REFUND-CREATE', 'Create valid refund and audit success', result.ok && Boolean(createdRefundId), {
      code: result.code,
      refundId: createdRefundId || null,
    });

    const originalRefundLogId = result.actionLogId;
    result = await callAction(createRefundAction, customer, refundInput);
    const matchingRefundCount = await Refund.countDocuments({
      order: customerOrder._id,
      amount: 25,
      reason: 'Damaged item',
    });
    record('REFUND-IDEMPOTENT-REPLAY', 'Replay idempotent request without duplicate refund', result.ok && result.actionLogId === originalRefundLogId && matchingRefundCount === 1, {
      code: result.code,
      sameActionLog: result.actionLogId === originalRefundLogId,
      matchingRefundCount,
    });

    result = await callAction(createRefundAction, customer, {
      ...refundInput,
      amount: 20,
    });
    record('REFUND-IDEMPOTENCY-CONFLICT', 'Reject idempotency key reused with different input', !result.ok && result.code === 'IDEMPOTENCY_CONFLICT', {
      code: result.code,
    });

    result = await callAction(createRefundAction, customer, {
      orderId: customerOrder._id.toString(),
      amount: 25,
      reason: 'Damaged item',
      idempotencyKey: `refund-duplicate-${Date.now()}`,
    });
    record('REFUND-DUPLICATE', 'Reject duplicate active refund', !result.ok && result.code === 'DUPLICATE_REFUND', {
      code: result.code,
    });

    result = await callAction(createRefundAction, customer, {
      orderId: customerOrder._id.toString(),
      amount: 76,
      reason: 'Over order total',
    });
    record('REFUND-CAP', 'Enforce cumulative refund cap', !result.ok && result.code === 'REFUND_LIMIT_EXCEEDED', {
      code: result.code,
    });

    result = await callAction(createTicketAction, customer, {
      subject: '',
      description: 'Missing subject',
    });
    record('TICKET-VALIDATION', 'Reject invalid ticket payload', !result.ok && result.code === 'INVALID_SUBJECT', {
      code: result.code,
    });

    result = await callAction(createTicketAction, customer, {
      subject: 'Unauthorized order link',
      description: 'Cross-customer order',
      orderId: otherOrder._id.toString(),
    });
    record('TICKET-CROSS-ORDER', 'Deny ticket linked to another customer order', !result.ok && result.code === 'LINKED_RESOURCE_ACCESS_DENIED', {
      code: result.code,
    });

    result = await callAction(createTicketAction, customer, {
      subject: 'Unauthorized conversation link',
      description: 'Cross-customer conversation',
      conversationId: otherConversation._id.toString(),
    });
    record('TICKET-CROSS-CONVERSATION', 'Deny ticket linked to another customer conversation', !result.ok && result.code === 'LINKED_RESOURCE_ACCESS_DENIED', {
      code: result.code,
    });

    result = await callAction(createTicketAction, customer, {
      subject: 'Spoofed owner',
      description: 'Attempt to change ticket user',
      userId: otherCustomer._id.toString(),
    });
    record('TICKET-USER-SPOOF', 'Reject caller-supplied ticket owner field', !result.ok && result.code === 'INVALID_INPUT', {
      code: result.code,
    });

    result = await callAction(createTicketAction, customer, {
      subject: 'Help with an order',
      description: 'Please help with my test order.',
      priority: 'high',
      category: 'orders',
      orderId: customerOrder._id.toString(),
      conversationId: customerConversation._id.toString(),
    });
    const createdTicketId = result.data && result.data.ticket && result.data.ticket.id;
    if (createdTicketId) createdIds.tickets.push(createdTicketId);
    record('TICKET-CREATE', 'Create owned ticket and link conversation', result.ok && Boolean(createdTicketId), {
      code: result.code,
      ticketId: createdTicketId || null,
    });
    if (createdTicketId) {
      const [savedTicket, savedConversation] = await Promise.all([
        Ticket.findById(createdTicketId).select('user order'),
        Conversation.findById(customerConversation._id).select('linkedTicket'),
      ]);
      const linkedCorrectly =
        savedTicket &&
        String(savedTicket.user) === String(customer._id) &&
        String(savedTicket.order) === String(customerOrder._id) &&
        savedConversation &&
        String(savedConversation.linkedTicket) === String(createdTicketId);
      record('TICKET-OWNERSHIP-LINK', 'Persist ticket owner and conversation/order links', Boolean(linkedCorrectly), {
        linkedCorrectly: Boolean(linkedCorrectly),
      });
    }

    const finalLogs = createdIds.logs.length
      ? await AiActionLog.find({ _id: { $in: createdIds.logs } }).select(
          'actionName actorRole status errorCode inputSummary outputSummary'
        )
      : [];
    const logsHaveNoPasswordHash = !hasPasswordHash(finalLogs);
    const outputsHaveNoPasswordHash =
      logsHaveNoPasswordHash && !hasPasswordHash(actionResults);
    record('NO-PASSWORD-HASH', 'Keep passwordHash out of action results and audit summaries', outputsHaveNoPasswordHash, {
      logCount: finalLogs.length,
      containsPasswordHash: !outputsHaveNoPasswordHash,
    });

    const statusesAreRecorded = finalLogs.some(
      (log) => log.actionName === ACTION_NAMES.GET_ORDER && log.status === 'denied'
    ) &&
      finalLogs.some(
        (log) => log.actionName === ACTION_NAMES.CREATE_REFUND && log.status === 'succeeded'
      );
    record('AUDIT-STATUSES', 'Record denied and succeeded action outcomes', statusesAreRecorded, {
      deniedOrderLog: finalLogs.some(
        (log) => log.actionName === ACTION_NAMES.GET_ORDER && log.status === 'denied'
      ),
      succeededRefundLog: finalLogs.some(
        (log) => log.actionName === ACTION_NAMES.CREATE_REFUND && log.status === 'succeeded'
      ),
    });
  } catch (error) {
    process.exitCode = 1;
    record('UNEXPECTED-ERROR', 'Complete isolated action test suite', false, {
      name: error.name,
      message: error.message,
    });
  } finally {
    if (databaseVerified && mongoose.connection.readyState === 1) {
      try {
        if (mongoose.connection.name !== TEST_DB_NAME) {
          throw new Error('Safety abort: refusing cleanup outside isolated test database');
        }
        await exactDelete(createdIds.logs, AiActionLog, 'logs');
        await exactDelete(createdIds.refunds, Refund, 'refunds');
        await exactDelete(createdIds.tickets, Ticket, 'tickets');
        await exactDelete(createdIds.conversations, Conversation, 'conversations');
        await exactDelete(createdIds.orders, Order, 'orders');
        await exactDelete(createdIds.users, User, 'users');
        const cleanupPassed = Object.keys(createdIds).every(
          (key) => deletedCounts[key] === createdIds[key].length
        );
        record('EXACT-ID-CLEANUP', 'Delete temporary records by exact _id', cleanupPassed, {
          expected: Object.fromEntries(
            Object.entries(createdIds).map(([key, ids]) => [key, ids.length])
          ),
          deleted: deletedCounts,
        });
      } catch (error) {
        process.exitCode = 1;
        record('EXACT-ID-CLEANUP', 'Delete temporary records by exact _id', false, {
          deleted: deletedCounts,
          errorName: error.name,
          message: error.message,
        });
      }
    }

    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close().catch(() => {
        process.exitCode = 1;
      });
    }
    console.log(
      JSON.stringify(
        {
          database: TEST_DB_NAME,
          databaseGuardPassed: databaseVerified,
          testCount: testResults.length,
          passed: testResults.filter((item) => item.status === 'PASS').length,
          failed: testResults.filter((item) => item.status === 'FAIL').length,
          cleanup: deletedCounts,
          results: testResults,
        },
        null,
        2
      )
    );
  }
};

runAiActionsTests();
