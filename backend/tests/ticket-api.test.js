const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const Refund = require('../src/models/Refund');
const Ticket = require('../src/models/Ticket');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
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

async function runTicketApiTests() {
  const results = [];
  let server = null;
  const createdUserIds = [];
  const createdOrderIds = [];
  const createdRefundIds = [];
  const createdTicketIds = [];
  let deletedUsersCount = 0;
  let deletedOrdersCount = 0;
  let deletedRefundsCount = 0;
  let deletedTicketsCount = 0;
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
      const error = new Error('Isolated Ticket API test aborted due to timeout');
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
      name: 'Ticket Test Customer One',
      email: `test.ticket.c1.${timestamp}@example.com`,
      password: `C1P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'customer2',
      role: ROLES.CUSTOMER,
      name: 'Ticket Test Customer Two',
      email: `test.ticket.c2.${timestamp}@example.com`,
      password: `C2P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'agent',
      role: ROLES.AGENT,
      name: 'Ticket Test Agent',
      email: `test.ticket.agent.${timestamp}@example.com`,
      password: `AgP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'admin',
      role: ROLES.ADMIN,
      name: 'Ticket Test Admin',
      email: `test.ticket.admin.${timestamp}@example.com`,
      password: `AdP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'inactiveAgent',
      role: ROLES.AGENT,
      name: 'Ticket Test Inactive Agent',
      email: `test.ticket.inactive.${timestamp}@example.com`,
      password: `InP@ss_${crypto.randomBytes(6).toString('hex')}`,
      status: 'inactive',
    },
  ];

  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutError = new Error(`Isolated Ticket API test exceeded ${TEST_TIMEOUT_MS}ms`);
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
        status: spec.status || 'active',
      });
      createdUserIds.push(user._id);
      usersByKey[spec.key] = user;
      tokensByKey[spec.key] = generateToken({ userId: user._id, role: user.role });
    }

    throwIfAborted();
    assertTestDatabase();
    const customer1Order = await Order.create({
      user: usersByKey.customer1._id,
      items: [{ name: 'Support Plan', sku: 'TKT-1', quantity: 1, unitPrice: 25 }],
      currency: 'USD',
      totalAmount: 25,
      status: 'confirmed',
    });
    createdOrderIds.push(customer1Order._id);

    assertTestDatabase();
    const customer2Order = await Order.create({
      user: usersByKey.customer2._id,
      items: [{ name: 'Starter Plan', sku: 'TKT-2', quantity: 1, unitPrice: 15 }],
      currency: 'USD',
      totalAmount: 15,
      status: 'confirmed',
    });
    createdOrderIds.push(customer2Order._id);

    assertTestDatabase();
    const customer1Refund = await Refund.create({
      order: customer1Order._id,
      user: usersByKey.customer1._id,
      amount: 5,
      currency: 'USD',
      reason: 'Ticket test refund',
      status: 'pending',
    });
    createdRefundIds.push(customer1Refund._id);

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1/tickets`;
    const request = async (method, path, token, body = undefined) => {
      throwIfAborted();
      const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      const signal = AbortSignal.any([
        abortController.signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]);
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      return { status: response.status, data: await response.json() };
    };

    const unauthenticated = await request('GET', '', null);
    record(
      '1',
      'GET /api/v1/tickets without token -> 401',
      unauthenticated.status === 401 &&
        unauthenticated.data.status === 'fail' &&
        !hasPasswordHashField(unauthenticated.data),
      unauthenticated.status,
      { responseStatus: unauthenticated.data.status }
    );

    const missingFields = await request('POST', '', tokensByKey.customer1, {});
    const invalidPriority = await request('POST', '', tokensByKey.customer1, {
      subject: 'Invalid priority',
      description: 'Invalid priority payload',
      priority: 'critical',
    });
    const invalidCategory = await request('POST', '', tokensByKey.customer1, {
      subject: 'Invalid category',
      description: 'Invalid category payload',
      category: '   ',
    });
    const invalidOrder = await request('POST', '', tokensByKey.customer1, {
      subject: 'Invalid order',
      description: 'Invalid order reference',
      orderId: 'not-an-objectid',
    });
    record(
      '2',
      'POST /api/v1/tickets validates required fields, priority, and references -> 400',
      missingFields.status === 400 &&
        invalidPriority.status === 400 &&
        invalidCategory.status === 400 &&
        invalidOrder.status === 400,
      invalidOrder.status,
      {
        missingFieldsStatus: missingFields.status,
        invalidPriorityStatus: invalidPriority.status,
        invalidCategoryStatus: invalidCategory.status,
        invalidOrderStatus: invalidOrder.status,
      }
    );

    const missingOrder = await request('POST', '', tokensByKey.customer1, {
      subject: 'Missing order',
      description: 'Order should not exist',
      orderId: new mongoose.Types.ObjectId().toString(),
    });
    const missingRefund = await request('POST', '', tokensByKey.customer1, {
      subject: 'Missing refund',
      description: 'Refund should not exist',
      refundId: new mongoose.Types.ObjectId().toString(),
    });
    record(
      '3',
      'POST /api/v1/tickets with missing order or refund -> 404',
      missingOrder.status === 404 && missingRefund.status === 404,
      missingRefund.status,
      { missingOrderStatus: missingOrder.status, missingRefundStatus: missingRefund.status }
    );

    const crossOrder = await request('POST', '', tokensByKey.customer1, {
      subject: 'Cross-customer order',
      description: 'Cannot attach another customer order',
      orderId: String(customer2Order._id),
    });
    const crossRefund = await request('POST', '', tokensByKey.customer2, {
      subject: 'Cross-customer refund',
      description: 'Cannot attach another customer refund',
      refundId: String(customer1Refund._id),
    });
    record(
      '4',
      'POST /api/v1/tickets rejects cross-customer order/refund attachments -> 403',
      crossOrder.status === 403 && crossRefund.status === 403,
      crossRefund.status,
      { crossOrderStatus: crossOrder.status, crossRefundStatus: crossRefund.status }
    );

    const customer1Create = await request('POST', '', tokensByKey.customer1, {
      subject: '  Billing question  ',
      description: '  Please explain this charge.  ',
      priority: 'high',
      category: '  billing  ',
      orderId: String(customer1Order._id),
      refundId: String(customer1Refund._id),
      user: String(usersByKey.customer2._id),
      status: 'closed',
      assignedTo: String(usersByKey.agent._id),
    });
    if (customer1Create.data.ticket && customer1Create.data.ticket._id) {
      createdTicketIds.push(customer1Create.data.ticket._id);
    }

    const ticket1 = customer1Create.data.ticket;
    const createPassed =
      customer1Create.status === 201 &&
      customer1Create.data.status === 'success' &&
      Boolean(ticket1) &&
      String(ticket1.user) === String(usersByKey.customer1._id) &&
      ticket1.status === 'open' &&
      ticket1.priority === 'high' &&
      ticket1.category === 'billing' &&
      ticket1.subject === 'Billing question' &&
      ticket1.description === 'Please explain this charge.' &&
      ticket1.order === String(customer1Order._id) &&
      ticket1.refund === String(customer1Refund._id) &&
      !ticket1.assignedTo &&
      !hasPasswordHashField(customer1Create.data);
    record(
      '5',
      'POST /api/v1/tickets creates a normalized customer-owned ticket -> 201',
      createPassed,
      customer1Create.status,
      {
        status: ticket1 ? ticket1.status : null,
        priority: ticket1 ? ticket1.priority : null,
        category: ticket1 ? ticket1.category : null,
        ownerMatches: Boolean(ticket1 && String(ticket1.user) === String(usersByKey.customer1._id)),
        passwordHashAbsent: !hasPasswordHashField(customer1Create.data),
      }
    );

    const customer2Create = await request('POST', '', tokensByKey.customer2, {
      subject: 'General question',
      description: 'How do I update my profile?',
    });
    if (customer2Create.data.ticket && customer2Create.data.ticket._id) {
      createdTicketIds.push(customer2Create.data.ticket._id);
    }
    const ticket2 = customer2Create.data.ticket;
    record(
      '6',
      'POST /api/v1/tickets applies default category and priority -> 201',
      customer2Create.status === 201 &&
        Boolean(ticket2) &&
        ticket2.category === 'general' &&
        ticket2.priority === 'medium' &&
        ticket2.status === 'open',
      customer2Create.status,
      {
        category: ticket2 ? ticket2.category : null,
        priority: ticket2 ? ticket2.priority : null,
        status: ticket2 ? ticket2.status : null,
      }
    );

    const customer1List = await request('GET', '', tokensByKey.customer1);
    const adminList = await request(
      'GET',
      '?status=open&priority=high&assignedTo=unassigned&page=1&limit=1',
      tokensByKey.admin
    );
    const invalidFilter = await request('GET', '?priority=critical', tokensByKey.admin);
    record(
      '7',
      'GET /api/v1/tickets scopes customers and supports filters/pagination -> 200',
      customer1List.status === 200 &&
        customer1List.data.results === 1 &&
        customer1List.data.tickets.every(
          (item) => String(item.user._id || item.user) === String(usersByKey.customer1._id)
        ) &&
        adminList.status === 200 &&
        adminList.data.results === 1 &&
        adminList.data.pagination.total >= 1 &&
        adminList.data.pagination.page === 1 &&
        adminList.data.pagination.limit === 1 &&
        invalidFilter.status === 400 &&
        !hasPasswordHashField(customer1List.data) &&
        !hasPasswordHashField(adminList.data),
      adminList.status,
      {
        customer1Results: customer1List.data.results,
        adminResults: adminList.data.results,
        pagination: adminList.data.pagination,
        invalidFilterStatus: invalidFilter.status,
      }
    );

    const invalidTicketId = await request('GET', '/invalid-id', tokensByKey.customer1);
    const missingTicket = await request(
      'GET',
      `/${new mongoose.Types.ObjectId().toString()}`,
      tokensByKey.customer1
    );
    const crossView = await request('GET', `/${ticket2._id}`, tokensByKey.customer1);
    const ownView = await request('GET', `/${ticket1._id}`, tokensByKey.customer1);
    const agentView = await request('GET', `/${ticket2._id}`, tokensByKey.agent);
    record(
      '8',
      'GET /api/v1/tickets/:id validates IDs and enforces customer ownership -> 400/404/403/200',
      invalidTicketId.status === 400 &&
        missingTicket.status === 404 &&
        crossView.status === 403 &&
        ownView.status === 200 &&
        agentView.status === 200 &&
        !hasPasswordHashField(ownView.data) &&
        !hasPasswordHashField(agentView.data),
      agentView.status,
      {
        invalidIdStatus: invalidTicketId.status,
        missingStatus: missingTicket.status,
        crossCustomerStatus: crossView.status,
        ownerStatus: ownView.status,
        staffStatus: agentView.status,
      }
    );

    const crossUpdate = await request('PATCH', `/${ticket2._id}`, tokensByKey.customer1, {
      description: 'Unauthorized update',
    });
    const spoofStatus = await request('PATCH', `/${ticket1._id}`, tokensByKey.customer1, {
      status: 'closed',
    });
    const spoofAssignment = await request('PATCH', `/${ticket1._id}`, tokensByKey.customer1, {
      assignedTo: String(usersByKey.agent._id),
    });
    const customerUpdate = await request('PATCH', `/${ticket1._id}`, tokensByKey.customer1, {
      description: 'Updated description',
      priority: 'urgent',
    });
    record(
      '9',
      'PATCH /api/v1/tickets/:id limits customer updates and prevents spoofing -> 403/200',
      crossUpdate.status === 403 &&
        spoofStatus.status === 403 &&
        spoofAssignment.status === 403 &&
        customerUpdate.status === 200 &&
        customerUpdate.data.ticket.description === 'Updated description' &&
        customerUpdate.data.ticket.priority === 'urgent' &&
        customerUpdate.data.ticket.status === 'open' &&
        !hasPasswordHashField(customerUpdate.data),
      customerUpdate.status,
      {
        crossCustomerStatus: crossUpdate.status,
        spoofStatus: spoofStatus.status,
        spoofAssignmentStatus: spoofAssignment.status,
        validUpdateStatus: customerUpdate.status,
        ticketStatus: customerUpdate.data.ticket.status,
      }
    );

    const invalidStatus = await request('PATCH', `/${ticket1._id}`, tokensByKey.admin, {
      status: 'unknown',
    });
    const invalidTransition = await request('PATCH', `/${ticket1._id}`, tokensByKey.agent, {
      status: 'closed',
    });
    const firstTransition = await request('PATCH', `/${ticket1._id}`, tokensByKey.agent, {
      status: 'in_progress',
      resolutionNotes: '  Investigating  ',
    });
    const secondTransition = await request('PATCH', `/${ticket1._id}`, tokensByKey.admin, {
      status: 'resolved',
      resolutionNotes: 'Issue explained',
    });
    const thirdTransition = await request('PATCH', `/${ticket1._id}`, tokensByKey.admin, {
      status: 'closed',
    });
    const terminalTransition = await request('PATCH', `/${ticket1._id}`, tokensByKey.admin, {
      status: 'open',
    });
    const customerClosedUpdate = await request(
      'PATCH',
      `/${ticket1._id}`,
      tokensByKey.customer1,
      { description: 'Should not edit closed ticket' }
    );
    record(
      '10',
      'PATCH /api/v1/tickets/:id validates status transitions and closed-ticket restrictions',
      invalidStatus.status === 400 &&
        invalidTransition.status === 400 &&
        firstTransition.status === 200 &&
        firstTransition.data.ticket.resolutionNotes === 'Investigating' &&
        secondTransition.status === 200 &&
        thirdTransition.status === 200 &&
        terminalTransition.status === 400 &&
        customerClosedUpdate.status === 400,
      terminalTransition.status,
      {
        invalidStatus: invalidStatus.status,
        invalidTransition: invalidTransition.status,
        openToInProgress: firstTransition.status,
        inProgressToResolved: secondTransition.status,
        resolvedToClosed: thirdTransition.status,
        closedTerminalStatus: terminalTransition.status,
        customerClosedUpdate: customerClosedUpdate.status,
      }
    );

    const customerAssign = await request(
      'PATCH',
      `/${ticket2._id}/assign`,
      tokensByKey.customer1,
      { assigneeId: String(usersByKey.agent._id) }
    );
    const invalidTicketAssign = await request(
      'PATCH',
      '/bad-id/assign',
      tokensByKey.admin,
      { assigneeId: String(usersByKey.agent._id) }
    );
    const missingTicketAssign = await request(
      'PATCH',
      `/${new mongoose.Types.ObjectId().toString()}/assign`,
      tokensByKey.admin,
      { assigneeId: String(usersByKey.agent._id) }
    );
    const invalidAssignee = await request('PATCH', `/${ticket2._id}/assign`, tokensByKey.admin, {
      assigneeId: 'not-an-objectid',
    });
    const missingAssignee = await request('PATCH', `/${ticket2._id}/assign`, tokensByKey.admin, {
      assigneeId: new mongoose.Types.ObjectId().toString(),
    });
    const customerAssignee = await request('PATCH', `/${ticket2._id}/assign`, tokensByKey.admin, {
      assigneeId: String(usersByKey.customer1._id),
    });
    const inactiveAssignee = await request('PATCH', `/${ticket2._id}/assign`, tokensByKey.admin, {
      assigneeId: String(usersByKey.inactiveAgent._id),
    });
    record(
      '11',
      'PATCH /api/v1/tickets/:id/assign enforces role, IDs, and active staff assignees',
      customerAssign.status === 403 &&
        invalidTicketAssign.status === 400 &&
        missingTicketAssign.status === 404 &&
        invalidAssignee.status === 400 &&
        missingAssignee.status === 404 &&
        customerAssignee.status === 400 &&
        inactiveAssignee.status === 400,
      inactiveAssignee.status,
      {
        customerRequestStatus: customerAssign.status,
        invalidTicketStatus: invalidTicketAssign.status,
        missingTicketStatus: missingTicketAssign.status,
        invalidAssigneeStatus: invalidAssignee.status,
        missingAssigneeStatus: missingAssignee.status,
        customerAssigneeStatus: customerAssignee.status,
        inactiveAssigneeStatus: inactiveAssignee.status,
      }
    );

    const validAssignment = await request('PATCH', `/${ticket2._id}/assign`, tokensByKey.admin, {
      assigneeId: String(usersByKey.agent._id),
    });
    const assignedFilter = await request(
      'GET',
      `?assignedTo=${String(usersByKey.agent._id)}&page=1&limit=10`,
      tokensByKey.admin
    );
    record(
      '12',
      'PATCH /api/v1/tickets/:id/assign assigns active staff and supports assignedTo filter -> 200',
      validAssignment.status === 200 &&
        String(validAssignment.data.ticket.assignedTo._id) === String(usersByKey.agent._id) &&
        assignedFilter.status === 200 &&
        assignedFilter.data.results === 1 &&
        !hasPasswordHashField(validAssignment.data) &&
        !hasPasswordHashField(assignedFilter.data),
      validAssignment.status,
      {
        assignmentStatus: validAssignment.status,
        assigneeRole: validAssignment.data.ticket.assignedTo.role,
        assignedFilterResults: assignedFilter.data.results,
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
          if (counterName === 'tickets') deletedTicketsCount += outcome.value.deletedCount || 0;
          if (counterName === 'refunds') deletedRefundsCount += outcome.value.deletedCount || 0;
          if (counterName === 'orders') deletedOrdersCount += outcome.value.deletedCount || 0;
          if (counterName === 'users') deletedUsersCount += outcome.value.deletedCount || 0;
        }
      };

      try {
        await deleteIds(createdTicketIds, Ticket, 'tickets', 'Ticket');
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
          const allDeleted =
            deletedTicketsCount === createdTicketIds.length &&
            deletedRefundsCount === createdRefundIds.length &&
            deletedOrdersCount === createdOrderIds.length &&
            deletedUsersCount === createdUserIds.length;
          cleanupStatus = allDeleted ? 'PASS' : 'FAIL';
          record('CLEANUP', 'Delete temporary tickets, refunds, orders, and users by exact _id', allDeleted, null, {
            expectedTickets: createdTicketIds.length,
            deletedTicketsCount,
            expectedRefunds: createdRefundIds.length,
            deletedRefundsCount,
            expectedOrders: createdOrderIds.length,
            deletedOrdersCount,
            expectedUsers: createdUserIds.length,
            deletedUsersCount,
          });
        } else {
          record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
            reason: cleanupStatus,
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

runTicketApiTests();
