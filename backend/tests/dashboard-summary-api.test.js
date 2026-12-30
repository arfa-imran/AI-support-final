const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const Refund = require('../src/models/Refund');
const Ticket = require('../src/models/Ticket');
const Conversation = require('../src/models/Conversation');
const AiActionLog = require('../src/models/AiActionLog');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
const REQUEST_TIMEOUT_MS = 5000;
const CLOSE_TIMEOUT_MS = 3000;

const results = [];
const createdIds = {
  aiActionLogs: [],
  refunds: [],
  orders: [],
  conversations: [],
  tickets: [],
  users: [],
};
const deletedCounts = {
  aiActionLogs: 0,
  refunds: 0,
  orders: 0,
  conversations: 0,
  tickets: 0,
  users: 0,
};
let databaseVerified = false;
let server = null;
let forcedTeardown = false;

const record = (id, name, passed, details = {}) => {
  results.push({ id, name, status: passed ? 'PASS' : 'FAIL', details });
  if (!passed) process.exitCode = 1;
};

const assertTestDatabase = () => {
  if (mongoose.connection.name !== TEST_DB_NAME) {
    throw new Error('Safety abort: database name does not match ai-customer-support-test');
  }
};

const hasPasswordHash = (value) =>
  Boolean(value && JSON.stringify(value).toLowerCase().includes('passwordhash'));

const remember = (key, document) => {
  createdIds[key].push(document._id);
  return document;
};

const createUser = async (role, name, timestamp) => {
  assertTestDatabase();
  const user = await User.create({
    name,
    email: `test.dashboard.${role}.${timestamp}.${crypto.randomBytes(4).toString('hex')}@example.com`,
    passwordHash: await bcrypt.hash(crypto.randomBytes(18).toString('hex'), 10),
    role,
    status: 'active',
  });
  return remember('users', user);
};

const createOrder = async (userId, totalAmount, status) => {
  assertTestDatabase();
  const order = await Order.create({
    user: userId,
    items: [{ name: 'Dashboard test item', quantity: 1, unitPrice: totalAmount }],
    currency: 'USD',
    totalAmount,
    status,
  });
  return remember('orders', order);
};

const createRefund = async (order, userId, amount, status) => {
  assertTestDatabase();
  const refund = await Refund.create({
    order: order._id,
    user: userId,
    amount,
    currency: 'USD',
    reason: `Dashboard test ${status}`,
    status,
  });
  return remember('refunds', refund);
};

const createTicket = async (userId, ticketNumber, priority, status, timestamp) => {
  assertTestDatabase();
  const ticket = await Ticket.create({
    ticketNumber: `DASH-${timestamp}-${ticketNumber}`,
    user: userId,
    subject: 'Dashboard summary fixture',
    description: 'Temporary dashboard summary test ticket',
    priority,
    status,
  });
  return remember('tickets', ticket);
};

const createConversation = async (customerId, status) => {
  assertTestDatabase();
  const conversation = await Conversation.create({
    customer: customerId,
    channel: 'api',
    status,
    title: 'Dashboard summary fixture',
  });
  return remember('conversations', conversation);
};

const createActionLog = async (actorId, actorRole, actionName, status, riskLevel) => {
  assertTestDatabase();
  const log = await AiActionLog.create({
    actor: actorId,
    actorRole,
    actionName,
    category: 'system',
    status,
    riskLevel,
    inputSummary: {},
    outputSummary: {},
  });
  return remember('aiActionLogs', log);
};

const removeExactIds = async (Model, ids, countKey) => {
  for (const id of ids) {
    assertTestDatabase();
    const deletion = await Model.deleteOne({ _id: id }).maxTimeMS(5000);
    deletedCounts[countKey] += deletion.deletedCount || 0;
  }
};

const countFor = (rows, key, value) => {
  const row = rows.find((item) => item[key] === value);
  return row ? row.count : 0;
};

const currencyMetric = (rows, currency, metric) => {
  const row = rows.find((item) => item.currency === currency);
  return row ? row[metric] || 0 : 0;
};

const runDashboardSummaryApiTests = async () => {
  let tokens = {};
  let baseUrl = null;
  let baseline = null;

  try {
    if (!config.mongodbUri) throw new Error('MONGODB_URI is not configured');
    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 8000,
    });
    assertTestDatabase();
    databaseVerified = true;

    const timestamp = Date.now();
    const admin = await createUser(ROLES.ADMIN, 'Dashboard Test Admin', timestamp);
    const agent = await createUser(ROLES.AGENT, 'Dashboard Test Agent', timestamp);
    const customer = await createUser(ROLES.CUSTOMER, 'Dashboard Test Customer', timestamp);
    tokens = {
      admin: generateToken({ userId: admin._id, role: admin.role }),
      agent: generateToken({ userId: agent._id, role: agent.role }),
      customer: generateToken({ userId: customer._id, role: customer.role }),
    };

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/dashboard/summary`;

    const request = async (token, query = '') => {
      assertTestDatabase();
      const response = await fetch(`${baseUrl}${query}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, data: await response.json() };
    };

    const unauthenticated = await request(null);
    const customerForbidden = await request(tokens.customer);
    const invalidDays = await request(tokens.admin, '?days=91');
    const invalidLimit = await request(tokens.agent, '?limit=21');
    const unsupportedQuery = await request(tokens.admin, '?from=2026-01-01');
    record(
      'AUTH-VALIDATION',
      'Reject unauthenticated, customer, and invalid dashboard requests',
      unauthenticated.status === 401 &&
        customerForbidden.status === 403 &&
        invalidDays.status === 400 &&
        invalidLimit.status === 400 &&
        unsupportedQuery.status === 400 &&
        !hasPasswordHash(unauthenticated.data) &&
        !hasPasswordHash(customerForbidden.data),
      {
        unauthenticatedStatus: unauthenticated.status,
        customerStatus: customerForbidden.status,
        invalidDaysStatus: invalidDays.status,
        invalidLimitStatus: invalidLimit.status,
        unsupportedQueryStatus: unsupportedQuery.status,
      }
    );

    const baselineResponse = await request(tokens.agent, '?days=90&limit=2');
    if (baselineResponse.status !== 200 || !baselineResponse.data.summary) {
      throw new Error('Could not retrieve baseline dashboard summary');
    }
    baseline = baselineResponse.data.summary;
    record(
      'AGENT-SUMMARY',
      'Allow staff access to dashboard summary',
      baselineResponse.status === 200 && !hasPasswordHash(baselineResponse.data),
      { status: baselineResponse.status }
    );

    const customerOrder = await createOrder(customer._id, 120, 'confirmed');
    await createOrder(customer._id, 50, 'cancelled');
    await createRefund(customerOrder, customer._id, 30, 'pending');
    await createRefund(customerOrder, customer._id, 5, 'rejected');
    await createTicket(customer._id, 'OPEN', 'urgent', 'open', timestamp);
    await createTicket(customer._id, 'CLOSED', 'low', 'closed', timestamp);
    await createConversation(customer._id, 'active');
    await createConversation(customer._id, 'archived');
    await createActionLog(
      admin._id,
      admin.role,
      `dashboard-test-${timestamp}-older`,
      'succeeded',
      'high'
    );
    const latestActionName = `dashboard-test-${timestamp}-latest`;
    await createActionLog(
      agent._id,
      agent.role,
      latestActionName,
      'failed',
      'low'
    );

    const adminResponse = await request(tokens.admin, '?days=90&limit=1');
    const summary = adminResponse.data && adminResponse.data.summary;
    const expected =
      adminResponse.status === 200 &&
      summary &&
      summary.overview.orders - baseline.overview.orders === 2 &&
      summary.overview.refunds - baseline.overview.refunds === 2 &&
      summary.overview.tickets - baseline.overview.tickets === 2 &&
      summary.overview.conversations - baseline.overview.conversations === 2 &&
      summary.overview.aiActionLogs - baseline.overview.aiActionLogs === 2 &&
      currencyMetric(
        summary.orders.nonCancelledOrderTotalByCurrency,
        'USD',
        'amount'
      ) -
        currencyMetric(
          baseline.orders.nonCancelledOrderTotalByCurrency,
          'USD',
          'amount'
        ) ===
        120 &&
      summary.refunds.pendingCount - baseline.refunds.pendingCount === 1 &&
      currencyMetric(summary.refunds.currencyBreakdown, 'USD', 'pendingAmount') -
        currencyMetric(baseline.refunds.currencyBreakdown, 'USD', 'pendingAmount') ===
        30 &&
      currencyMetric(summary.refunds.currencyBreakdown, 'USD', 'requestedAmount') -
        currencyMetric(baseline.refunds.currencyBreakdown, 'USD', 'requestedAmount') ===
        35 &&
      currencyMetric(summary.refunds.currencyBreakdown, 'USD', 'activeAmount') -
        currencyMetric(baseline.refunds.currencyBreakdown, 'USD', 'activeAmount') ===
        30 &&
      summary.tickets.openCount - baseline.tickets.openCount === 1 &&
      summary.tickets.highPriorityOpenCount -
        baseline.tickets.highPriorityOpenCount ===
        1 &&
      countFor(summary.tickets.priorityBreakdown, 'priority', 'urgent') -
        countFor(baseline.tickets.priorityBreakdown, 'priority', 'urgent') ===
        1 &&
      countFor(summary.tickets.statusBreakdown, 'status', 'closed') -
        countFor(baseline.tickets.statusBreakdown, 'status', 'closed') ===
        1 &&
      summary.conversations.activeCount - baseline.conversations.activeCount === 1 &&
      countFor(summary.orders.statusBreakdown, 'status', 'confirmed') -
        countFor(baseline.orders.statusBreakdown, 'status', 'confirmed') ===
        1 &&
      countFor(summary.orders.statusBreakdown, 'status', 'cancelled') -
        countFor(baseline.orders.statusBreakdown, 'status', 'cancelled') ===
        1 &&
      countFor(summary.refunds.statusBreakdown, 'status', 'rejected') -
        countFor(baseline.refunds.statusBreakdown, 'status', 'rejected') ===
        1 &&
      countFor(summary.aiActions.statusBreakdown, 'status', 'failed') -
        countFor(baseline.aiActions.statusBreakdown, 'status', 'failed') ===
        1 &&
      countFor(summary.aiActions.statusBreakdown, 'status', 'succeeded') -
        countFor(baseline.aiActions.statusBreakdown, 'status', 'succeeded') ===
        1 &&
      countFor(summary.aiActions.riskBreakdown, 'riskLevel', 'high') -
        countFor(baseline.aiActions.riskBreakdown, 'riskLevel', 'high') ===
        1 &&
      countFor(summary.aiActions.riskBreakdown, 'riskLevel', 'low') -
        countFor(baseline.aiActions.riskBreakdown, 'riskLevel', 'low') ===
        1 &&
      summary.aiActions.recent.length === 1 &&
      summary.aiActions.recent[0].actionName === latestActionName &&
      !hasPasswordHash(adminResponse.data) &&
      !('inputSummary' in summary.aiActions.recent[0]) &&
      !('actor' in summary.aiActions.recent[0]);

    record(
      'SUMMARY-AGGREGATIONS',
      'Return correct period counts, revenue, status/risk breakdowns, and bounded safe activity',
      Boolean(expected),
      {
        status: adminResponse.status,
        period: summary && summary.period,
        overview: summary && summary.overview,
        nonCancelledOrderTotalByCurrency:
          summary && summary.orders.nonCancelledOrderTotalByCurrency,
        refundPendingCount: summary && summary.refunds.pendingCount,
        refundCurrencyBreakdown: summary && summary.refunds.currencyBreakdown,
        ticketOpenCount: summary && summary.tickets.openCount,
        highPriorityOpenTickets: summary && summary.tickets.highPriorityOpenCount,
        activeConversations: summary && summary.conversations.activeCount,
        recentActivityCount: summary && summary.aiActions.recent.length,
        recentActionName: summary && summary.aiActions.recent[0]?.actionName,
      }
    );

    const maxRecent = await request(tokens.admin, '?days=90&limit=20');
    record(
      'RECENT-LIMIT',
      'Honor bounded recent activity limit',
      maxRecent.status === 200 &&
        maxRecent.data.summary.aiActions.recent.length <= 20 &&
        maxRecent.data.summary.aiActions.recent.length >= 2 &&
        !hasPasswordHash(maxRecent.data),
      {
        status: maxRecent.status,
        requestedLimit: 20,
        returnedCount:
          maxRecent.data.summary.aiActions.recent.length,
      }
    );

    const badSmallLimit = await request(tokens.agent, '?limit=0');
    const badDaysFormat = await request(tokens.agent, '?days=1.5');
    record(
      'QUERY-BOUNDS',
      'Reject zero limits and non-integer time windows',
      badSmallLimit.status === 400 && badDaysFormat.status === 400,
      {
        zeroLimitStatus: badSmallLimit.status,
        fractionalDaysStatus: badDaysFormat.status,
      }
    );
  } catch (error) {
    process.exitCode = 1;
    record('UNEXPECTED-ERROR', 'Run dashboard summary API test suite', false, {
      name: error.name,
      message: error.message,
    });
  } finally {
    if (server) {
      const closed = new Promise((resolve) => {
        server.close(() => resolve(true));
      });
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      let closeTimer;
      const closeResult = await Promise.race([
        closed,
        new Promise((resolve) => {
          closeTimer = setTimeout(() => resolve(false), CLOSE_TIMEOUT_MS);
        }),
      ]);
      if (closeTimer) clearTimeout(closeTimer);
      if (!closeResult) {
        forcedTeardown = true;
        process.exitCode = 1;
        record('SERVER-CLEANUP', 'Close ephemeral test server', false, {
          timeoutMs: CLOSE_TIMEOUT_MS,
        });
      }
    }

    if (databaseVerified && mongoose.connection.readyState === 1) {
      try {
        assertTestDatabase();
        await removeExactIds(AiActionLog, createdIds.aiActionLogs, 'aiActionLogs');
        await removeExactIds(Refund, createdIds.refunds, 'refunds');
        await removeExactIds(Ticket, createdIds.tickets, 'tickets');
        await removeExactIds(Conversation, createdIds.conversations, 'conversations');
        await removeExactIds(Order, createdIds.orders, 'orders');
        await removeExactIds(User, createdIds.users, 'users');
        const cleanupPassed = Object.keys(createdIds).every(
          (key) => deletedCounts[key] === createdIds[key].length
        );
        record('EXACT-ID-CLEANUP', 'Delete all fixtures by exact _id', cleanupPassed, {
          expected: Object.fromEntries(
            Object.entries(createdIds).map(([key, ids]) => [key, ids.length])
          ),
          deleted: deletedCounts,
        });
      } catch (error) {
        process.exitCode = 1;
        record('EXACT-ID-CLEANUP', 'Delete all fixtures by exact _id', false, {
          deleted: deletedCounts,
          errorName: error.name,
          message: error.message,
        });
      }
    } else if (databaseVerified) {
      process.exitCode = 1;
      record('EXACT-ID-CLEANUP', 'Delete all fixtures by exact _id', false, {
        reason: 'Database connection is not available for cleanup',
        deleted: deletedCounts,
      });
    }

    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close(forcedTeardown).catch(() => {
        process.exitCode = 1;
      });
    }

    console.log(
      JSON.stringify(
        {
          database: TEST_DB_NAME,
          databaseGuardPassed: databaseVerified,
          testCount: results.length,
          passed: results.filter((item) => item.status === 'PASS').length,
          failed: results.filter((item) => item.status === 'FAIL').length,
          cleanup: deletedCounts,
          results,
        },
        null,
        2
      )
    );
  }
};

runDashboardSummaryApiTests();
