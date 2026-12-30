const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Ticket = require('../src/models/Ticket');
const Conversation = require('../src/models/Conversation');
const AiActionLog = require('../src/models/AiActionLog');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
const MAX_SUMMARY_LENGTH = 10000;
const TEST_TIMEOUT_MS = 60000;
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

async function runAiActionLogApiTests() {
  const results = [];
  let server = null;
  const createdUserIds = [];
  const createdTicketIds = [];
  const createdConversationIds = [];
  const createdLogIds = [];
  let deletedUsersCount = 0;
  let deletedTicketsCount = 0;
  let deletedConversationsCount = 0;
  let deletedLogsCount = 0;
  let cleanupStatus = 'NOT_RUN';
  let timeoutHandle = null;
  let timedOut = false;
  let executionSettled = false;
  let serverCloseTimedOut = false;
  let forcedTeardown = false;

  const abortController = new AbortController();

  const record = (id, name, passed, statusCode, details) => {
    const status = passed ? 'PASS' : 'FAIL';
    if (status === 'FAIL') process.exitCode = 1;
    results.push({ id, name, status, statusCode, details });
  };

  const throwIfAborted = () => {
    if (abortController.signal.aborted) {
      const error = new Error('Isolated AI Action Log API test aborted due to timeout');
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
      name: 'AI Action Test Customer One',
      email: `test.ai-action.c1.${timestamp}@example.com`,
      password: `C1P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'customer2',
      role: ROLES.CUSTOMER,
      name: 'AI Action Test Customer Two',
      email: `test.ai-action.c2.${timestamp}@example.com`,
      password: `C2P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'agent',
      role: ROLES.AGENT,
      name: 'AI Action Test Agent',
      email: `test.ai-action.agent.${timestamp}@example.com`,
      password: `AgP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'admin',
      role: ROLES.ADMIN,
      name: 'AI Action Test Admin',
      email: `test.ai-action.admin.${timestamp}@example.com`,
      password: `AdP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
  ];

  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutError = new Error(
        `Isolated AI Action Log API test exceeded ${TEST_TIMEOUT_MS}ms`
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
    const customer1Conversation = await Conversation.create({
      customer: usersByKey.customer1._id,
      title: 'AI action log test conversation',
      channel: 'api',
    });
    createdConversationIds.push(customer1Conversation._id);

    assertTestDatabase();
    const customer2Conversation = await Conversation.create({
      customer: usersByKey.customer2._id,
      title: 'Cross-customer AI action log conversation',
      channel: 'web',
    });
    createdConversationIds.push(customer2Conversation._id);

    const ticketMarker = crypto.randomBytes(4).toString('hex').toUpperCase();
    assertTestDatabase();
    const customer1Ticket = await Ticket.create({
      ticketNumber: `AIA-${timestamp}-${ticketMarker}-1`,
      user: usersByKey.customer1._id,
      subject: 'AI action test ticket',
      description: 'Temporary test ticket',
    });
    createdTicketIds.push(customer1Ticket._id);

    assertTestDatabase();
    const customer2Ticket = await Ticket.create({
      ticketNumber: `AIA-${timestamp}-${ticketMarker}-2`,
      user: usersByKey.customer2._id,
      subject: 'Cross-customer AI action test ticket',
      description: 'Temporary test ticket',
    });
    createdTicketIds.push(customer2Ticket._id);

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1/ai-actions`;
    const request = async (method, path, token, body = undefined) => {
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
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      return { status: response.status, data: await response.json() };
    };

    const unauthenticated = await request('GET', '', null);
    const invalidId = await request('GET', '/bad-id', tokensByKey.customer1);
    const missingId = await request(
      'GET',
      `/${new mongoose.Types.ObjectId().toString()}`,
      tokensByKey.customer1
    );
    record(
      '1',
      'GET /api/v1/ai-actions checks authentication and ID errors -> 401/400/404',
      unauthenticated.status === 401 &&
        invalidId.status === 400 &&
        missingId.status === 404 &&
        !hasPasswordHashField(unauthenticated.data),
      missingId.status,
      {
        unauthenticatedStatus: unauthenticated.status,
        invalidIdStatus: invalidId.status,
        missingIdStatus: missingId.status,
      }
    );

    const emptyName = await request('POST', '', tokensByKey.customer1, {});
    const invalidCategory = await request('POST', '', tokensByKey.customer1, {
      actionName: 'invalid category',
      category: 'payments',
    });
    const invalidRisk = await request('POST', '', tokensByKey.customer1, {
      actionName: 'invalid risk',
      riskLevel: 'critical',
    });
    const invalidTargetId = await request('POST', '', tokensByKey.customer1, {
      actionName: 'invalid target',
      targetId: 'not-an-objectid',
    });
    const invalidSummary = await request('POST', '', tokensByKey.customer1, {
      actionName: 'invalid summary',
      inputSummary: ['not', 'an', 'object'],
    });
    const oversizedSummary = await request('POST', '', tokensByKey.customer1, {
      actionName: 'oversized summary',
      inputSummary: { data: 'x'.repeat(MAX_SUMMARY_LENGTH) },
    });
    const sensitiveSummary = await request('POST', '', tokensByKey.customer1, {
      actionName: 'sensitive summary',
      inputSummary: { credentials: { passwordHash: 'should-not-be-stored' } },
    });
    record(
      '2',
      'POST /api/v1/ai-actions validates names, enums, IDs, and summaries -> 400',
      emptyName.status === 400 &&
        invalidCategory.status === 400 &&
        invalidRisk.status === 400 &&
        invalidTargetId.status === 400 &&
        invalidSummary.status === 400 &&
        oversizedSummary.status === 400 &&
        sensitiveSummary.status === 400,
      sensitiveSummary.status,
      {
        emptyName: emptyName.status,
        invalidCategory: invalidCategory.status,
        invalidRisk: invalidRisk.status,
        invalidTargetId: invalidTargetId.status,
        invalidSummary: invalidSummary.status,
        oversizedSummary: oversizedSummary.status,
        passwordHashSummaryRejected: sensitiveSummary.status,
      }
    );

    const actorSpoof = await request('POST', '', tokensByKey.customer1, {
      actionName: 'spoof actor',
      actor: String(usersByKey.customer2._id),
    });
    const roleSpoof = await request('POST', '', tokensByKey.customer1, {
      actionName: 'spoof role',
      actorRole: 'admin',
    });
    const statusSpoof = await request('POST', '', tokensByKey.customer1, {
      actionName: 'spoof status',
      status: 'succeeded',
    });
    const systemCategory = await request('POST', '', tokensByKey.customer1, {
      actionName: 'system action',
      category: 'system',
    });
    const highRisk = await request('POST', '', tokensByKey.customer1, {
      actionName: 'high risk action',
      riskLevel: 'high',
    });
    record(
      '3',
      'POST /api/v1/ai-actions prevents customer actor, role, status, and restricted-field spoofing -> 400/403',
      actorSpoof.status === 400 &&
        roleSpoof.status === 400 &&
        statusSpoof.status === 400 &&
        systemCategory.status === 403 &&
        highRisk.status === 403,
      highRisk.status,
      {
        actorSpoof: actorSpoof.status,
        actorRoleSpoof: roleSpoof.status,
        statusSpoof: statusSpoof.status,
        systemCategory: systemCategory.status,
        highRiskCategory: highRisk.status,
      }
    );

    const missingConversation = await request('POST', '', tokensByKey.customer1, {
      actionName: 'missing conversation',
      conversation: new mongoose.Types.ObjectId().toString(),
    });
    const invalidConversation = await request('POST', '', tokensByKey.customer1, {
      actionName: 'invalid conversation',
      conversation: 'bad-id',
    });
    const crossConversation = await request('POST', '', tokensByKey.customer1, {
      actionName: 'cross conversation',
      conversation: String(customer2Conversation._id),
    });
    const missingTicket = await request('POST', '', tokensByKey.customer1, {
      actionName: 'missing ticket',
      ticket: new mongoose.Types.ObjectId().toString(),
    });
    const crossTicket = await request('POST', '', tokensByKey.customer1, {
      actionName: 'cross ticket',
      ticket: String(customer2Ticket._id),
    });
    record(
      '4',
      'POST /api/v1/ai-actions validates linked resource ownership and existence -> 400/403/404',
      missingConversation.status === 404 &&
        invalidConversation.status === 400 &&
        crossConversation.status === 403 &&
        missingTicket.status === 404 &&
        crossTicket.status === 403,
      crossTicket.status,
      {
        missingConversation: missingConversation.status,
        invalidConversation: invalidConversation.status,
        crossConversation: crossConversation.status,
        missingTicket: missingTicket.status,
        crossTicket: crossTicket.status,
      }
    );

    const customerLogOne = await request('POST', '', tokensByKey.customer1, {
      actionName: '  refund.requested  ',
      category: 'refund',
      targetType: 'Refund',
      targetId: String(customer1Ticket._id),
      conversation: String(customer1Conversation._id),
      ticket: String(customer1Ticket._id),
      riskLevel: 'medium',
      inputSummary: { amount: 12.5, currency: 'USD' },
      idempotencyKey: `refund-${timestamp}`,
      metadata: { source: 'customer-portal' },
    });
    if (customerLogOne.data.aiActionLog && customerLogOne.data.aiActionLog._id) {
      createdLogIds.push(customerLogOne.data.aiActionLog._id);
    }
    const firstLog = customerLogOne.data.aiActionLog;

    const customerLogTwo = await request('POST', '', tokensByKey.customer1, {
      actionName: 'order.lookup',
      category: 'order',
      conversation: String(customer1Conversation._id),
    });
    if (customerLogTwo.data.aiActionLog && customerLogTwo.data.aiActionLog._id) {
      createdLogIds.push(customerLogTwo.data.aiActionLog._id);
    }
    const secondLog = customerLogTwo.data.aiActionLog;
    record(
      '5',
      'POST /api/v1/ai-actions creates customer-owned pending logs with server-derived actor -> 201',
      customerLogOne.status === 201 &&
        firstLog &&
        String(firstLog.actor._id) === String(usersByKey.customer1._id) &&
        firstLog.actorRole === ROLES.CUSTOMER &&
        firstLog.actionName === 'refund.requested' &&
        firstLog.category === 'refund' &&
        firstLog.status === 'pending' &&
        firstLog.riskLevel === 'medium' &&
        customerLogTwo.status === 201 &&
        secondLog &&
        secondLog.status === 'pending' &&
        secondLog.category === 'order' &&
        !hasPasswordHashField(customerLogOne.data) &&
        !hasPasswordHashField(customerLogTwo.data),
      customerLogTwo.status,
      {
        firstStatus: customerLogOne.status,
        firstActorRole: firstLog ? firstLog.actorRole : null,
        firstLogStatus: firstLog ? firstLog.status : null,
        secondStatus: customerLogTwo.status,
        passwordHashAbsent:
          !hasPasswordHashField(customerLogOne.data) &&
          !hasPasswordHashField(customerLogTwo.data),
      }
    );

    const agentLog = await request('POST', '', tokensByKey.agent, {
      actionName: 'system.maintenance',
      category: 'system',
      riskLevel: 'high',
      inputSummary: { operation: 'test-only' },
    });
    if (agentLog.data.aiActionLog && agentLog.data.aiActionLog._id) {
      createdLogIds.push(agentLog.data.aiActionLog._id);
    }
    const agentLogDoc = agentLog.data.aiActionLog;
    record(
      '6',
      'POST /api/v1/ai-actions permits staff system/high-risk logs with authenticated actor -> 201',
      agentLog.status === 201 &&
        agentLogDoc &&
        String(agentLogDoc.actor._id) === String(usersByKey.agent._id) &&
        agentLogDoc.actorRole === ROLES.AGENT &&
        agentLogDoc.category === 'system' &&
        agentLogDoc.riskLevel === 'high' &&
        agentLogDoc.status === 'pending',
      agentLog.status,
      {
        status: agentLog.status,
        actorRole: agentLogDoc ? agentLogDoc.actorRole : null,
        category: agentLogDoc ? agentLogDoc.category : null,
        riskLevel: agentLogDoc ? agentLogDoc.riskLevel : null,
      }
    );

    const customerList = await request('GET', '', tokensByKey.customer1);
    const staffFilteredList = await request(
      'GET',
      `?actor=${usersByKey.customer1._id}&category=refund&status=pending&riskLevel=medium&conversation=${customer1Conversation._id}&ticket=${customer1Ticket._id}&page=1&limit=1`,
      tokensByKey.admin
    );
    const invalidFilter = await request('GET', '?category=invalid', tokensByKey.admin);
    const invalidPagination = await request('GET', '?limit=101', tokensByKey.admin);
    const crossActorFilter = await request(
      'GET',
      `?actor=${usersByKey.customer2._id}`,
      tokensByKey.customer1
    );
    const customerLogs = customerList.data.aiActionLogs || [];
    const newestFirst = customerLogs.every(
      (log, index) =>
        index === 0 ||
        new Date(customerLogs[index - 1].createdAt) > new Date(log.createdAt) ||
        (new Date(customerLogs[index - 1].createdAt).getTime() ===
          new Date(log.createdAt).getTime() &&
          String(customerLogs[index - 1]._id) > String(log._id))
    );
    record(
      '7',
      'GET /api/v1/ai-actions scopes customers and supports staff filters/pagination -> 200/400/403',
      customerList.status === 200 &&
        customerList.data.results === 2 &&
        customerList.data.aiActionLogs.every(
          (log) => String(log.actor._id || log.actor) === String(usersByKey.customer1._id)
        ) &&
        staffFilteredList.status === 200 &&
        staffFilteredList.data.results === 1 &&
        staffFilteredList.data.pagination.total === 1 &&
        staffFilteredList.data.pagination.limit === 1 &&
        invalidFilter.status === 400 &&
        invalidPagination.status === 400 &&
        crossActorFilter.status === 403 &&
        newestFirst &&
        !hasPasswordHashField(customerList.data) &&
        !hasPasswordHashField(staffFilteredList.data),
      staffFilteredList.status,
      {
        customerResults: customerList.data.results,
        staffResults: staffFilteredList.data.results,
        pagination: staffFilteredList.data.pagination,
        invalidFilter: invalidFilter.status,
        invalidPagination: invalidPagination.status,
        crossActorFilter: crossActorFilter.status,
        newestFirst,
      }
    );

    const crossCustomerRead = await request(
      'GET',
      `/${firstLog._id}`,
      tokensByKey.customer2
    );
    const customerRead = await request('GET', `/${firstLog._id}`, tokensByKey.customer1);
    const staffRead = await request('GET', `/${firstLog._id}`, tokensByKey.agent);
    record(
      '8',
      'GET /api/v1/ai-actions/:id enforces customer ownership and permits staff -> 403/200',
      crossCustomerRead.status === 403 &&
        customerRead.status === 200 &&
        staffRead.status === 200 &&
        !hasPasswordHashField(customerRead.data) &&
        !hasPasswordHashField(staffRead.data),
      staffRead.status,
      {
        crossCustomerStatus: crossCustomerRead.status,
        customerStatus: customerRead.status,
        staffStatus: staffRead.status,
      }
    );

    const customerUpdate = await request(
      'PATCH',
      `/${firstLog._id}`,
      tokensByKey.customer1,
      { status: 'succeeded' }
    );
    const invalidIdUpdate = await request(
      'PATCH',
      '/bad-id',
      tokensByKey.admin,
      { status: 'succeeded' }
    );
    const missingUpdate = await request(
      'PATCH',
      `/${new mongoose.Types.ObjectId().toString()}`,
      tokensByKey.admin,
      { status: 'succeeded' }
    );
    const invalidStatusUpdate = await request(
      'PATCH',
      `/${firstLog._id}`,
      tokensByKey.agent,
      { status: 'unknown' }
    );
    const invalidSummaryUpdate = await request(
      'PATCH',
      `/${firstLog._id}`,
      tokensByKey.agent,
      { outputSummary: ['invalid'] }
    );
    const invalidDurationUpdate = await request(
      'PATCH',
      `/${firstLog._id}`,
      tokensByKey.agent,
      { durationMs: -1 }
    );
    record(
      '9',
      'PATCH /api/v1/ai-actions/:id restricts updates to staff and validates fields -> 400/403/404',
      customerUpdate.status === 403 &&
        invalidIdUpdate.status === 400 &&
        missingUpdate.status === 404 &&
        invalidStatusUpdate.status === 400 &&
        invalidSummaryUpdate.status === 400 &&
        invalidDurationUpdate.status === 400,
      invalidDurationUpdate.status,
      {
        customerUpdate: customerUpdate.status,
        invalidId: invalidIdUpdate.status,
        missingLog: missingUpdate.status,
        invalidStatus: invalidStatusUpdate.status,
        invalidSummary: invalidSummaryUpdate.status,
        invalidDuration: invalidDurationUpdate.status,
      }
    );

    const completedLog = await request(
      'PATCH',
      `/${firstLog._id}`,
      tokensByKey.agent,
      {
        status: 'succeeded',
        outputSummary: { result: 'approved', reference: 'test-only' },
        durationMs: 125,
      }
    );
    const terminalStatusUpdate = await request(
      'PATCH',
      `/${firstLog._id}`,
      tokensByKey.admin,
      { status: 'failed' }
    );
    const failedLog = await request(
      'PATCH',
      `/${secondLog._id}`,
      tokensByKey.admin,
      {
        status: 'failed',
        errorCode: 'TEST_FAILURE',
        errorMessage: 'Expected test failure',
        durationMs: 25,
      }
    );
    const rollbackLog = await request(
      'PATCH',
      `/${secondLog._id}`,
      tokensByKey.agent,
      { status: 'rolled_back' }
    );
    record(
      '10',
      'PATCH /api/v1/ai-actions/:id applies staff status transitions and result fields -> 200/400',
      completedLog.status === 200 &&
        completedLog.data.aiActionLog.status === 'succeeded' &&
        completedLog.data.aiActionLog.outputSummary.result === 'approved' &&
        completedLog.data.aiActionLog.durationMs === 125 &&
        terminalStatusUpdate.status === 400 &&
        failedLog.status === 200 &&
        failedLog.data.aiActionLog.status === 'failed' &&
        failedLog.data.aiActionLog.errorCode === 'TEST_FAILURE' &&
        failedLog.data.aiActionLog.durationMs === 25 &&
        rollbackLog.status === 200 &&
        rollbackLog.data.aiActionLog.status === 'rolled_back' &&
        !hasPasswordHashField(completedLog.data) &&
        !hasPasswordHashField(failedLog.data),
      rollbackLog.status,
      {
        succeededStatus: completedLog.status,
        terminalTransition: terminalStatusUpdate.status,
        failedStatus: failedLog.status,
        rollbackStatus: rollbackLog.status,
        finalState: rollbackLog.data.aiActionLog
          ? rollbackLog.data.aiActionLog.status
          : null,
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
    if (timeoutHandle) clearTimeout(timeoutHandle);

    if (server) {
      try {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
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
      createdLogIds.length +
      createdConversationIds.length +
      createdTicketIds.length +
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
          if (counterName === 'logs') deletedLogsCount += outcome.value.deletedCount || 0;
          if (counterName === 'conversations') {
            deletedConversationsCount += outcome.value.deletedCount || 0;
          }
          if (counterName === 'tickets') deletedTicketsCount += outcome.value.deletedCount || 0;
          if (counterName === 'users') deletedUsersCount += outcome.value.deletedCount || 0;
        }
      };

      try {
        await deleteIds(createdLogIds, AiActionLog, 'logs', 'AI action log');
        if (!cleanupAborted) {
          await deleteIds(
            createdConversationIds,
            Conversation,
            'conversations',
            'Conversation'
          );
        }
        if (!cleanupAborted) {
          await deleteIds(createdTicketIds, Ticket, 'tickets', 'Ticket');
        }
        if (!cleanupAborted) {
          await deleteIds(createdUserIds, User, 'users', 'User');
        }

        if (!cleanupAborted) {
          const allDeleted =
            deletedLogsCount === createdLogIds.length &&
            deletedConversationsCount === createdConversationIds.length &&
            deletedTicketsCount === createdTicketIds.length &&
            deletedUsersCount === createdUserIds.length;
          cleanupStatus = allDeleted ? 'PASS' : 'FAIL';
          record(
            'CLEANUP',
            'Delete temporary AI action logs, conversations, tickets, and users by exact _id',
            allDeleted,
            null,
            {
              expectedLogs: createdLogIds.length,
              deletedLogsCount,
              expectedConversations: createdConversationIds.length,
              deletedConversationsCount,
              expectedTickets: createdTicketIds.length,
              deletedTicketsCount,
              expectedUsers: createdUserIds.length,
              deletedUsersCount,
            }
          );
        } else {
          record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
            reason: cleanupStatus,
            deletedLogsCount,
            deletedConversationsCount,
            deletedTicketsCount,
            deletedUsersCount,
          });
        }
      } catch (error) {
        forcedTeardown = true;
        process.exitCode = 1;
        cleanupStatus = 'FAIL: Cleanup query failed';
        record('CLEANUP', 'Delete temporary records by exact _id', false, null, {
          errorName: error.name,
          deletedLogsCount,
          deletedConversationsCount,
          deletedTicketsCount,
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
          deletedLogsCount,
          deletedConversationsCount,
          deletedTicketsCount,
          deletedUsersCount,
          results,
        },
        null,
        2
      )
    );

    if (forcedTeardown) setTimeout(() => process.exit(1), 50);
  }
}

runAiActionLogApiTests();
