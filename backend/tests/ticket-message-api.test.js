const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const Refund = require('../src/models/Refund');
const Ticket = require('../src/models/Ticket');
const TicketMessage = require('../src/models/TicketMessage');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
const MAX_MESSAGE_LENGTH = 10000;
const TEST_TIMEOUT_MS = 30000;
const REQUEST_TIMEOUT_MS = 5000;
const DELETE_TIMEOUT_MS = 6000;

const hasPasswordHashField = (payload) =>
  Boolean(payload && typeof payload === 'object' && JSON.stringify(payload).includes('passwordHash'));

const raceWithTimeout = (promise, ms) => {
  let timer = null;
  return Promise.race([
    promise
      .then((value) => ({ timedOut: false, value }))
      .finally(() => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true, value: null }), ms);
    }),
  ]);
};

async function runTicketMessageApiTests() {
  const results = [];
  let server = null;
  const createdUserIds = [];
  const createdOrderIds = [];
  const createdRefundIds = [];
  const createdTicketIds = [];
  const createdMessageIds = [];
  const deletedViaApiIds = new Set();
  let deletedUsersCount = 0;
  let deletedOrdersCount = 0;
  let deletedRefundsCount = 0;
  let deletedTicketsCount = 0;
  let deletedMessagesByIdCount = 0;
  let deletedMessagesViaApiCount = 0;
  let cleanupStatus = 'NOT_RUN';
  let timeoutHandle = null;
  let timedOut = false;
  let executionSettled = false;
  let serverCloseTimedOut = false;
  let forcedTeardown = false;

  const abortController = new AbortController();

  const record = (id, name, passed, statusCode, details) => {
    const status = passed ? 'PASS' : 'FAIL';
    if (status === 'FAIL') {
      process.exitCode = 1;
    }
    results.push({ id, name, status, statusCode, details });
  };

  const throwIfAborted = () => {
    if (abortController.signal.aborted) {
      const error = new Error('Isolated Ticket Message API test aborted due to timeout');
      error.name = 'TestTimeoutError';
      throw error;
    }
  };

  const assertTestDatabase = () => {
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error('Safety abort: database name does not match the isolated test database');
    }
  };

  const timestamp = Date.now();
  const userSpecs = [
    {
      key: 'customer1',
      role: ROLES.CUSTOMER,
      name: 'Ticket Message Test Customer One',
      email: `test.ticket.message.c1.${timestamp}@example.com`,
      password: `C1P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'customer2',
      role: ROLES.CUSTOMER,
      name: 'Ticket Message Test Customer Two',
      email: `test.ticket.message.c2.${timestamp}@example.com`,
      password: `C2P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'agent',
      role: ROLES.AGENT,
      name: 'Ticket Message Test Agent',
      email: `test.ticket.message.agent.${timestamp}@example.com`,
      password: `AgP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'admin',
      role: ROLES.ADMIN,
      name: 'Ticket Message Test Admin',
      email: `test.ticket.message.admin.${timestamp}@example.com`,
      password: `AdP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
  ];

  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutError = new Error(
        `Isolated Ticket Message API test exceeded ${TEST_TIMEOUT_MS}ms`
      );
      timeoutError.name = 'TestTimeoutError';
      reject(timeoutError);
    }, TEST_TIMEOUT_MS);
  });

  const executeTests = async () => {
    if (!config.mongodbUri) {
      throw new Error('MONGODB_URI is not configured');
    }

    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 8000,
    });

    throwIfAborted();
    assertTestDatabase();

    const usersByKey = {};
    const tokensByKey = {};
    for (const spec of userSpecs) {
      throwIfAborted();
      assertTestDatabase();
      const passwordHash = await bcrypt.hash(spec.password, 10);
      const user = await User.create({
        name: spec.name,
        email: spec.email,
        passwordHash,
        role: spec.role,
        status: 'active',
      });
      createdUserIds.push(user._id);
      usersByKey[spec.key] = user;
      tokensByKey[spec.key] = generateToken({ userId: user._id, role: user.role });
    }

    assertTestDatabase();
    const customer1Order = await Order.create({
      user: usersByKey.customer1._id,
      items: [{ name: 'Support Plan', sku: 'TM-1', quantity: 1, unitPrice: 30 }],
      currency: 'USD',
      totalAmount: 30,
      status: 'confirmed',
    });
    createdOrderIds.push(customer1Order._id);

    assertTestDatabase();
    const customer2Order = await Order.create({
      user: usersByKey.customer2._id,
      items: [{ name: 'Starter Plan', sku: 'TM-2', quantity: 1, unitPrice: 20 }],
      currency: 'USD',
      totalAmount: 20,
      status: 'confirmed',
    });
    createdOrderIds.push(customer2Order._id);

    assertTestDatabase();
    const customer1Refund = await Refund.create({
      order: customer1Order._id,
      user: usersByKey.customer1._id,
      amount: 5,
      currency: 'USD',
      reason: 'Ticket message API test',
      status: 'pending',
    });
    createdRefundIds.push(customer1Refund._id);

    assertTestDatabase();
    const customer1Ticket = await Ticket.create({
      ticketNumber: `TMT-${timestamp}-C1`,
      user: usersByKey.customer1._id,
      subject: 'Customer one ticket',
      description: 'Ticket message API test ticket',
      status: 'open',
      order: customer1Order._id,
      refund: customer1Refund._id,
    });
    createdTicketIds.push(customer1Ticket._id);

    assertTestDatabase();
    const customer2Ticket = await Ticket.create({
      ticketNumber: `TMT-${timestamp}-C2`,
      user: usersByKey.customer2._id,
      subject: 'Customer two ticket',
      description: 'Cross-customer access test ticket',
      status: 'open',
      order: customer2Order._id,
    });
    createdTicketIds.push(customer2Ticket._id);

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });

    const { port } = server.address();
    const ticketMessagesUrl = (ticketId) =>
      `http://127.0.0.1:${port}/api/v1/tickets/${ticketId}/messages`;
    const request = async (ticketId, method, path, token, body = undefined) => {
      throwIfAborted();
      assertTestDatabase();
      const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      const signal = AbortSignal.any([
        abortController.signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]);
      const response = await fetch(`${ticketMessagesUrl(ticketId)}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      return { status: response.status, data: await response.json() };
    };

    const noToken = await request(String(customer1Ticket._id), 'GET', '', null);
    const invalidTicketId = await request('bad-id', 'GET', '', tokensByKey.customer1);
    const missingTicketId = new mongoose.Types.ObjectId().toString();
    const missingTicket = await request(missingTicketId, 'GET', '', tokensByKey.customer1);
    record(
      '1',
      'GET /api/v1/tickets/:id/messages checks authentication and ticket IDs -> 401/400/404',
      noToken.status === 401 &&
        invalidTicketId.status === 400 &&
        missingTicket.status === 404 &&
        !hasPasswordHashField(noToken.data),
      missingTicket.status,
      {
        unauthenticatedStatus: noToken.status,
        invalidTicketStatus: invalidTicketId.status,
        missingTicketStatus: missingTicket.status,
      }
    );

    const emptyBody = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: '   ' }
    );
    const invalidType = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: 'Invalid type', messageType: 'unknown' }
    );
    const tooLong = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: 'x'.repeat(MAX_MESSAGE_LENGTH + 1) }
    );
    const invalidAttachment = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: 'Invalid attachment', attachments: [{ url: 'javascript:alert(1)' }] }
    );
    record(
      '2',
      'POST /api/v1/tickets/:id/messages validates body, type, length, and attachment URL -> 400',
      emptyBody.status === 400 &&
        invalidType.status === 400 &&
        tooLong.status === 400 &&
        invalidAttachment.status === 400,
      invalidAttachment.status,
      {
        emptyBodyStatus: emptyBody.status,
        invalidTypeStatus: invalidType.status,
        tooLongStatus: tooLong.status,
        invalidAttachmentStatus: invalidAttachment.status,
      }
    );

    const customerInternalType = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: 'Internal note attempt', messageType: 'internal_note' }
    );
    const customerInternalFlag = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: 'Internal flag attempt', isInternal: true }
    );
    const crossCustomerPost = await request(
      String(customer2Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      { body: 'Cross-customer message' }
    );
    record(
      '3',
      'POST /api/v1/tickets/:id/messages blocks customer internal notes and cross-ticket access -> 403',
      customerInternalType.status === 403 &&
        customerInternalFlag.status === 403 &&
        crossCustomerPost.status === 403,
      crossCustomerPost.status,
      {
        internalTypeStatus: customerInternalType.status,
        internalFlagStatus: customerInternalFlag.status,
        crossCustomerStatus: crossCustomerPost.status,
      }
    );

    const customerReply = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.customer1,
      {
        body: '  I need help with my order.  ',
        attachments: [
          {
            url: 'https://example.com/order-details.pdf',
            name: 'order-details.pdf',
            mimeType: 'application/pdf',
          },
        ],
        sender: String(usersByKey.customer2._id),
        senderRole: 'admin',
        isInternal: false,
      }
    );
    if (customerReply.data.ticketMessage && customerReply.data.ticketMessage._id) {
      createdMessageIds.push(customerReply.data.ticketMessage._id);
    }
    const customerReplyMessage = customerReply.data.ticketMessage;
    record(
      '4',
      'POST /api/v1/tickets/:id/messages creates a customer reply without sensitive fields -> 201',
      customerReply.status === 201 &&
        Boolean(customerReplyMessage) &&
        String(customerReplyMessage.ticket) === String(customer1Ticket._id) &&
        String(customerReplyMessage.sender._id) === String(usersByKey.customer1._id) &&
        customerReplyMessage.senderRole === ROLES.CUSTOMER &&
        customerReplyMessage.messageType === 'reply' &&
        customerReplyMessage.isInternal === false &&
        customerReplyMessage.body === 'I need help with my order.' &&
        customerReplyMessage.attachments.length === 1 &&
        !hasPasswordHashField(customerReply.data),
      customerReply.status,
      {
        senderRole: customerReplyMessage ? customerReplyMessage.senderRole : null,
        messageType: customerReplyMessage ? customerReplyMessage.messageType : null,
        isInternal: customerReplyMessage ? customerReplyMessage.isInternal : null,
        attachmentCount: customerReplyMessage ? customerReplyMessage.attachments.length : 0,
        passwordHashAbsent: !hasPasswordHashField(customerReply.data),
      }
    );

    const agentInternal = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.agent,
      { body: 'Internal support note', messageType: 'internal_note' }
    );
    if (agentInternal.data.ticketMessage && agentInternal.data.ticketMessage._id) {
      createdMessageIds.push(agentInternal.data.ticketMessage._id);
    }
    const agentInternalMessage = agentInternal.data.ticketMessage;
    const agentReply = await request(
      String(customer1Ticket._id),
      'POST',
      '',
      tokensByKey.agent,
      { body: '  We are reviewing this.  ' }
    );
    if (agentReply.data.ticketMessage && agentReply.data.ticketMessage._id) {
      createdMessageIds.push(agentReply.data.ticketMessage._id);
    }
    record(
      '5',
      'POST /api/v1/tickets/:id/messages creates staff internal notes and public replies -> 201',
      agentInternal.status === 201 &&
        agentInternalMessage &&
        agentInternalMessage.isInternal === true &&
        agentInternalMessage.messageType === 'internal_note' &&
        agentReply.status === 201 &&
        agentReply.data.ticketMessage.isInternal === false &&
        !hasPasswordHashField(agentInternal.data) &&
        !hasPasswordHashField(agentReply.data),
      agentReply.status,
      {
        internalStatus: agentInternal.status,
        internalFlag: agentInternalMessage ? agentInternalMessage.isInternal : null,
        replyStatus: agentReply.status,
        replyInternalFlag: agentReply.data.ticketMessage
          ? agentReply.data.ticketMessage.isInternal
          : null,
      }
    );

    const customerList = await request(
      String(customer1Ticket._id),
      'GET',
      '?page=1&limit=10',
      tokensByKey.customer1
    );
    const customerPage1 = await request(
      String(customer1Ticket._id),
      'GET',
      '?page=1&limit=1',
      tokensByKey.customer1
    );
    const customerPage2 = await request(
      String(customer1Ticket._id),
      'GET',
      '?page=2&limit=1',
      tokensByKey.customer1
    );
    const staffList = await request(
      String(customer1Ticket._id),
      'GET',
      '?page=1&limit=10',
      tokensByKey.admin
    );
    const crossCustomerList = await request(
      String(customer1Ticket._id),
      'GET',
      '',
      tokensByKey.customer2
    );
    const invalidPagination = await request(
      String(customer1Ticket._id),
      'GET',
      '?page=0',
      tokensByKey.customer1
    );
    const customerMessages = customerList.data.messages || [];
    const staffMessages = staffList.data.messages || [];
    const chronologicallyOrdered = customerMessages.every(
      (message, index) =>
        index === 0 ||
        new Date(customerMessages[index - 1].createdAt) <= new Date(message.createdAt)
    );
    record(
      '6',
      'GET /api/v1/tickets/:id/messages filters internal notes, enforces ownership, and paginates -> 200/400/403',
      customerList.status === 200 &&
        customerList.data.results === 2 &&
        customerMessages.every((message) => !message.isInternal && message.messageType !== 'internal_note') &&
        chronologicallyOrdered &&
        customerPage1.status === 200 &&
        customerPage1.data.results === 1 &&
        customerPage1.data.pagination.total === 2 &&
        customerPage2.status === 200 &&
        customerPage2.data.results === 1 &&
        staffList.status === 200 &&
        staffList.data.results === 3 &&
        staffMessages.some((message) => message.isInternal) &&
        crossCustomerList.status === 403 &&
        invalidPagination.status === 400 &&
        !hasPasswordHashField(customerList.data) &&
        !hasPasswordHashField(staffList.data),
      staffList.status,
      {
        customerVisibleMessages: customerList.data.results,
        customerPage1: customerPage1.data.pagination,
        customerPage2Results: customerPage2.data.results,
        staffVisibleMessages: staffList.data.results,
        customerInternalNotesVisible: customerMessages.some((message) => message.isInternal),
        crossCustomerStatus: crossCustomerList.status,
        invalidPaginationStatus: invalidPagination.status,
        chronological: chronologicallyOrdered,
      }
    );

    const invalidMessageId = await request(
      String(customer1Ticket._id),
      'GET',
      '/bad-id',
      tokensByKey.customer1
    );
    const missingMessage = await request(
      String(customer1Ticket._id),
      'GET',
      `/${new mongoose.Types.ObjectId().toString()}`,
      tokensByKey.customer1
    );
    const ownMessage = await request(
      String(customer1Ticket._id),
      'GET',
      `/${customerReplyMessage._id}`,
      tokensByKey.customer1
    );
    const hiddenInternalMessage = await request(
      String(customer1Ticket._id),
      'GET',
      `/${agentInternalMessage._id}`,
      tokensByKey.customer1
    );
    const crossCustomerGet = await request(
      String(customer1Ticket._id),
      'GET',
      `/${customerReplyMessage._id}`,
      tokensByKey.customer2
    );
    const staffInternalMessage = await request(
      String(customer1Ticket._id),
      'GET',
      `/${agentInternalMessage._id}`,
      tokensByKey.agent
    );
    record(
      '7',
      'GET /api/v1/tickets/:id/messages/:messageId validates IDs and hides internal notes from customers',
      invalidMessageId.status === 400 &&
        missingMessage.status === 404 &&
        ownMessage.status === 200 &&
        hiddenInternalMessage.status === 404 &&
        crossCustomerGet.status === 403 &&
        staffInternalMessage.status === 200 &&
        !hasPasswordHashField(ownMessage.data) &&
        !hasPasswordHashField(staffInternalMessage.data),
      staffInternalMessage.status,
      {
        invalidMessageIdStatus: invalidMessageId.status,
        missingMessageStatus: missingMessage.status,
        ownMessageStatus: ownMessage.status,
        hiddenInternalMessageStatus: hiddenInternalMessage.status,
        crossCustomerStatus: crossCustomerGet.status,
        staffInternalMessageStatus: staffInternalMessage.status,
      }
    );

    const editOtherMessage = await request(
      String(customer1Ticket._id),
      'PATCH',
      `/${agentReply.data.ticketMessage._id}`,
      tokensByKey.customer1,
      { body: 'Cannot edit another sender message' }
    );
    const spoofInternalEdit = await request(
      String(customer1Ticket._id),
      'PATCH',
      `/${customerReplyMessage._id}`,
      tokensByKey.customer1,
      { body: 'Spoof internal state', isInternal: true }
    );
    const invalidEditBody = await request(
      String(customer1Ticket._id),
      'PATCH',
      `/${customerReplyMessage._id}`,
      tokensByKey.customer1,
      { body: '   ' }
    );
    const customerEdit = await request(
      String(customer1Ticket._id),
      'PATCH',
      `/${customerReplyMessage._id}`,
      tokensByKey.customer1,
      { body: 'Updated customer reply' }
    );
    const agentEditInternal = await request(
      String(customer1Ticket._id),
      'PATCH',
      `/${agentInternalMessage._id}`,
      tokensByKey.agent,
      { body: 'Updated internal note' }
    );
    record(
      '8',
      'PATCH /api/v1/tickets/:id/messages/:messageId allows own-body edits only -> 400/403/200',
      editOtherMessage.status === 403 &&
        spoofInternalEdit.status === 400 &&
        invalidEditBody.status === 400 &&
        customerEdit.status === 200 &&
        customerEdit.data.ticketMessage.body === 'Updated customer reply' &&
        Boolean(customerEdit.data.ticketMessage.editedAt) &&
        agentEditInternal.status === 200 &&
        agentEditInternal.data.ticketMessage.isInternal === true &&
        !hasPasswordHashField(customerEdit.data) &&
        !hasPasswordHashField(agentEditInternal.data),
      agentEditInternal.status,
      {
        editOtherSenderStatus: editOtherMessage.status,
        spoofInternalStatus: spoofInternalEdit.status,
        invalidBodyStatus: invalidEditBody.status,
        customerEditStatus: customerEdit.status,
        editedAtPresent: Boolean(customerEdit.data.ticketMessage.editedAt),
        staffInternalEditStatus: agentEditInternal.status,
      }
    );

    const customerDelete = await request(
      String(customer1Ticket._id),
      'DELETE',
      `/${agentReply.data.ticketMessage._id}`,
      tokensByKey.customer1
    );
    const invalidDeleteId = await request(
      String(customer1Ticket._id),
      'DELETE',
      '/bad-id',
      tokensByKey.admin
    );
    const missingDelete = await request(
      String(customer1Ticket._id),
      'DELETE',
      `/${new mongoose.Types.ObjectId().toString()}`,
      tokensByKey.agent
    );
    const staffDelete = await request(
      String(customer1Ticket._id),
      'DELETE',
      `/${agentReply.data.ticketMessage._id}`,
      tokensByKey.agent
    );
    const deletedMessageGet = await request(
      String(customer1Ticket._id),
      'GET',
      `/${agentReply.data.ticketMessage._id}`,
      tokensByKey.admin
    );
    if (staffDelete.status === 200 && deletedMessageGet.status === 404) {
      deletedViaApiIds.add(String(agentReply.data.ticketMessage._id));
      deletedMessagesViaApiCount += 1;
    }
    record(
      '9',
      'DELETE /api/v1/tickets/:id/messages/:messageId restricts deletion to staff and handles missing IDs',
      customerDelete.status === 403 &&
        invalidDeleteId.status === 400 &&
        missingDelete.status === 404 &&
        staffDelete.status === 200 &&
        deletedMessageGet.status === 404,
      staffDelete.status,
      {
        customerDeleteStatus: customerDelete.status,
        invalidIdStatus: invalidDeleteId.status,
        missingMessageStatus: missingDelete.status,
        staffDeleteStatus: staffDelete.status,
        deletedMessageReadStatus: deletedMessageGet.status,
      }
    );
  };

  const executionPromise = executeTests().finally(() => {
    executionSettled = true;
  });

  try {
    await Promise.race([executionPromise, timeoutPromise]);
  } catch (error) {
    process.exitCode = 1;
    record('ERROR', 'Test execution error', false, null, { errorName: error.name });
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }

    if (server) {
      try {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        const closeOutcome = await raceWithTimeout(
          new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          }),
          3000
        );
        if (closeOutcome.timedOut) {
          serverCloseTimedOut = true;
          forcedTeardown = true;
          process.exitCode = 1;
          record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
            reason: 'HTTP server close timed out after 3000ms',
          });
        }
      } catch (error) {
        serverCloseTimedOut = true;
        forcedTeardown = true;
        process.exitCode = 1;
        record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
          errorName: error.name,
        });
      }
    }

    const totalExpectedDeletes =
      createdMessageIds.length +
      createdTicketIds.length +
      createdRefundIds.length +
      createdOrderIds.length +
      createdUserIds.length;

    if (timedOut || !executionSettled || serverCloseTimedOut) {
      forcedTeardown = true;
      process.exitCode = 1;
      cleanupStatus =
        'FAIL/SKIPPED: Timeout, unsettled execution, or server close timeout; skipped DB cleanup';
      record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
        reason: cleanupStatus,
      });
    } else if (totalExpectedDeletes === 0) {
      cleanupStatus = 'SKIPPED: No temporary records were created';
    } else if (
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
    ) {
      let cleanupAborted = false;
      const deleteIds = async (ids, Model, counterName, label) => {
        for (const id of ids) {
          if (counterName === 'messages' && deletedViaApiIds.has(String(id))) {
            continue;
          }
          assertTestDatabase();
          const outcome = await raceWithTimeout(
            Model.deleteOne({ _id: id }).maxTimeMS(5000),
            DELETE_TIMEOUT_MS
          );
          if (outcome.timedOut) {
            cleanupAborted = true;
            forcedTeardown = true;
            process.exitCode = 1;
            cleanupStatus = `FAIL: ${label} deletion timed out; halted cleanup`;
            return;
          }
          if (counterName === 'messages') {
            deletedMessagesByIdCount += outcome.value.deletedCount || 0;
          }
          if (counterName === 'tickets') deletedTicketsCount += outcome.value.deletedCount || 0;
          if (counterName === 'refunds') deletedRefundsCount += outcome.value.deletedCount || 0;
          if (counterName === 'orders') deletedOrdersCount += outcome.value.deletedCount || 0;
          if (counterName === 'users') deletedUsersCount += outcome.value.deletedCount || 0;
        }
      };

      try {
        await deleteIds(createdMessageIds, TicketMessage, 'messages', 'Ticket message');
        if (!cleanupAborted) {
          await deleteIds(createdTicketIds, Ticket, 'tickets', 'Ticket');
        }
        if (!cleanupAborted) {
          await deleteIds(createdRefundIds, Refund, 'refunds', 'Refund');
        }
        if (!cleanupAborted) {
          await deleteIds(createdOrderIds, Order, 'orders', 'Order');
        }
        if (!cleanupAborted) {
          await deleteIds(createdUserIds, User, 'users', 'User');
        }

        if (!cleanupAborted) {
          const deletedMessagesCount = deletedMessagesByIdCount + deletedMessagesViaApiCount;
          const allDeleted =
            deletedMessagesCount === createdMessageIds.length &&
            deletedTicketsCount === createdTicketIds.length &&
            deletedRefundsCount === createdRefundIds.length &&
            deletedOrdersCount === createdOrderIds.length &&
            deletedUsersCount === createdUserIds.length;
          cleanupStatus = allDeleted ? 'PASS' : 'FAIL';
          record(
            'CLEANUP',
            'Delete temporary messages, tickets, refunds, orders, and users by exact _id',
            allDeleted,
            null,
            {
              expectedMessages: createdMessageIds.length,
              deletedMessagesCount,
              deletedMessagesViaApiCount,
              deletedMessagesByIdCount,
              expectedTickets: createdTicketIds.length,
              deletedTicketsCount,
              expectedRefunds: createdRefundIds.length,
              deletedRefundsCount,
              expectedOrders: createdOrderIds.length,
              deletedOrdersCount,
              expectedUsers: createdUserIds.length,
              deletedUsersCount,
            }
          );
        } else {
          record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
            reason: cleanupStatus,
            deletedMessagesByIdCount,
            deletedMessagesViaApiCount,
            deletedTicketsCount,
            deletedRefundsCount,
            deletedOrdersCount,
            deletedUsersCount,
          });
        }
      } catch (error) {
        forcedTeardown = true;
        process.exitCode = 1;
        cleanupStatus = 'FAIL: Cleanup query failed';
        record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
          errorName: error.name,
          deletedMessagesByIdCount,
          deletedMessagesViaApiCount,
          deletedTicketsCount,
          deletedRefundsCount,
          deletedOrdersCount,
          deletedUsersCount,
        });
      }
    } else {
      cleanupStatus = 'FAIL';
      process.exitCode = 1;
      record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
        reason: 'Database disconnected or failed isolated database name guard',
      });
    }

    if (mongoose.connection.readyState !== 0) {
      try {
        const closeOutcome = await raceWithTimeout(
          mongoose.connection.close(forcedTeardown),
          forcedTeardown ? 2000 : 5000
        );
        if (closeOutcome.timedOut) {
          process.exitCode = 1;
          record('CLEANUP-DB', 'Close MongoDB connection', false, null, {
            reason: 'MongoDB close timed out',
          });
        }
      } catch (error) {
        process.exitCode = 1;
        record('CLEANUP-DB', 'Close MongoDB connection', false, null, {
          errorName: error.name,
        });
      }
    }

    console.log(
      JSON.stringify(
        {
          database: TEST_DB_NAME,
          cleanupStatus,
          deletedMessagesCount: deletedMessagesByIdCount + deletedMessagesViaApiCount,
          deletedMessagesViaApiCount,
          deletedMessagesByIdCount,
          deletedTicketsCount,
          deletedRefundsCount,
          deletedOrdersCount,
          deletedUsersCount,
          results,
        },
        null,
        2
      )
    );

    if (forcedTeardown) {
      setTimeout(() => process.exit(1), 50);
    }
  }
}

runTicketMessageApiTests();
