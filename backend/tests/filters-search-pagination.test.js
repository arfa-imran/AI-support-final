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
const LISTS = [
  { key: 'orders', path: '/orders', Model: Order },
  { key: 'refunds', path: '/refunds', Model: Refund },
  { key: 'tickets', path: '/tickets', Model: Ticket },
  { key: 'conversations', path: '/conversations', Model: Conversation },
  { key: 'aiActionLogs', path: '/ai-actions', Model: AiActionLog },
];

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

const track = (key, document) => {
  createdIds[key].push(document._id);
  return document;
};

const createUser = async (role, marker) => {
  assertTestDatabase();
  const user = await User.create({
    name: `Filter Pagination ${role}`,
    email: `test.filters.${role}.${marker}.${crypto.randomBytes(4).toString('hex')}@example.com`,
    passwordHash: await bcrypt.hash(crypto.randomBytes(18).toString('hex'), 10),
    role,
    status: 'active',
  });
  return track('users', user);
};

const createOrder = async (userId, marker, index, status) => {
  assertTestDatabase();
  const totalAmount = (index + 1) * 10;
  const order = await Order.create({
    user: userId,
    items: [{ name: `${marker} order item ${index}`, sku: `${marker}-${index}`, quantity: 1, unitPrice: totalAmount }],
    currency: 'USD',
    totalAmount,
    status,
    notes: `${marker} order note ${index}`,
  });
  return track('orders', order);
};

const createRefund = async (order, userId, marker, index, status) => {
  assertTestDatabase();
  const refund = await Refund.create({
    order: order._id,
    user: userId,
    amount: index + 1,
    currency: 'USD',
    reason: `${marker} refund reason ${index}`,
    status,
  });
  return track('refunds', refund);
};

const createTicket = async (userId, marker, index, status, priority, category) => {
  assertTestDatabase();
  const ticket = await Ticket.create({
    ticketNumber: `FLT-${marker}-${index}`,
    user: userId,
    subject: `${marker} ticket subject ${index}`,
    description: `${marker} ticket description ${index}`,
    status,
    priority,
    category,
  });
  return track('tickets', ticket);
};

const createConversation = async (userId, marker, index, status, channel) => {
  assertTestDatabase();
  const conversation = await Conversation.create({
    customer: userId,
    title: `${marker} conversation title ${index}`,
    status,
    channel,
  });
  return track('conversations', conversation);
};

const createActionLog = async (userId, role, marker, index, category, status, riskLevel) => {
  assertTestDatabase();
  const actionLog = await AiActionLog.create({
    actor: userId,
    actorRole: role,
    actionName: `${marker}-action-${index}`,
    category,
    status,
    riskLevel,
    inputSummary: {},
    outputSummary: {},
  });
  return track('aiActionLogs', actionLog);
};

const deleteExactIds = async (Model, ids, key) => {
  for (const id of ids) {
    assertTestDatabase();
    const deletion = await Model.deleteOne({ _id: id })
      .maxTimeMS(5000)
      .exec();
    deletedCounts[key] += deletion.deletedCount || 0;
  }
};

const requestUrl = (baseUrl, path, query = {}) => {
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
};

const runFiltersSearchPaginationTests = async () => {
  let tokens = {};
  let customer1 = null;
  let customer2 = null;
  let request = null;
  let baseUrl = null;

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

    const marker = `flt${Date.now()}${crypto.randomBytes(3).toString('hex')}`;
    const [admin, customerOne, customerTwo] = await Promise.all([
      createUser(ROLES.ADMIN, marker),
      createUser(ROLES.CUSTOMER, `${marker}a`),
      createUser(ROLES.CUSTOMER, `${marker}b`),
    ]);
    customer1 = customerOne;
    customer2 = customerTwo;
    tokens = {
      admin: generateToken({ userId: admin._id, role: admin.role }),
      customer1: generateToken({ userId: customer1._id, role: customer1.role }),
      customer2: generateToken({ userId: customer2._id, role: customer2.role }),
    };

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
    request = async (path, token, query = {}) => {
      assertTestDatabase();
      const url = requestUrl(baseUrl, path, query);
      const response = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, data: await response.json() };
    };

    const authStatuses = {};
    for (const list of LISTS) {
      authStatuses[list.key] = (await request(list.path, null)).status;
    }
    record(
      'AUTH-401',
      'Require authentication on all list endpoints',
      LISTS.every((list) => authStatuses[list.key] === 401),
      authStatuses
    );

    const commonInvalidStatus = {};
    for (const list of LISTS) {
      const badPage = await request(list.path, tokens.admin, { page: '1x' });
      const badLimit = await request(list.path, tokens.admin, { limit: '101' });
      const badSort = await request(list.path, tokens.admin, { sort: 'constructor' });
      commonInvalidStatus[list.key] = {
        page: badPage.status,
        limit: badLimit.status,
        sort: badSort.status,
      };
    }
    record(
      'QUERY-400',
      'Reject invalid page, limit, and sort on every list',
      LISTS.every(
        (list) =>
          commonInvalidStatus[list.key].page === 400 &&
          commonInvalidStatus[list.key].limit === 400 &&
          commonInvalidStatus[list.key].sort === 400
      ),
      commonInvalidStatus
    );

    const invalidFilters = {
      orderStatus: await request('/orders', tokens.admin, { status: 'unknown' }),
      refundOrderId: await request('/refunds', tokens.admin, { orderId: 'not-an-objectid' }),
      ticketPriority: await request('/tickets', tokens.admin, { priority: '$ne' }),
      conversationDate: await request('/conversations', tokens.admin, {
        from: '2026-02-30',
        to: '2026-03-01',
      }),
      partialDateRange: await request('/ai-actions', tokens.admin, {
        from: '2026-01-01',
      }),
      operatorKey: await request('/tickets', tokens.admin, { 'status[$ne]': 'closed' }),
      badAmount: await request('/orders', tokens.admin, { minTotal: '1e6' }),
      pageCap: await request('/orders', tokens.admin, { page: '10001' }),
    };
    const invalidFilterStatuses = Object.fromEntries(
      Object.entries(invalidFilters).map(([key, response]) => [key, response.status])
    );
    record(
      'FILTER-VALIDATION-400',
      'Reject invalid enum, ObjectId, date, range, amount, and operator-shaped filters',
      Object.values(invalidFilterStatuses).every((status) => status === 400),
      invalidFilterStatuses
    );

    const orders = [];
    const refunds = [];
    const tickets = [];
    const conversations = [];
    const actionLogs = [];
    const orderStatuses = ['pending', 'confirmed', 'shipped', 'confirmed', 'cancelled'];
    const refundStatuses = ['pending', 'approved', 'rejected', 'pending', 'processed'];
    const ticketSpecs = [
      ['open', 'high', 'billing'],
      ['in_progress', 'medium', 'billing'],
      ['resolved', 'high', 'technical'],
      ['open', 'urgent', 'billing'],
      ['closed', 'low', 'billing'],
    ];
    const conversationSpecs = [
      ['active', 'api'],
      ['resolved', 'web'],
      ['active', 'api'],
      ['escalated', 'voice'],
      ['archived', 'web'],
    ];
    const actionSpecs = [
      ['order', 'succeeded', 'high'],
      ['refund', 'pending', 'medium'],
      ['ticket', 'failed', 'low'],
      ['order', 'denied', 'high'],
      ['conversation', 'succeeded', 'low'],
    ];

    for (let index = 0; index < 5; index += 1) {
      const order = await createOrder(customer1._id, marker, index, orderStatuses[index]);
      orders.push(order);
      refunds.push(
        await createRefund(order, customer1._id, marker, index, refundStatuses[index])
      );
      tickets.push(
        await createTicket(
          customer1._id,
          marker,
          index,
          ticketSpecs[index][0],
          ticketSpecs[index][1],
          ticketSpecs[index][2]
        )
      );
      conversations.push(
        await createConversation(
          customer1._id,
          marker,
          index,
          conversationSpecs[index][0],
          conversationSpecs[index][1]
        )
      );
      actionLogs.push(
        await createActionLog(
          customer1._id,
          customer1.role,
          marker,
          index,
          actionSpecs[index][0],
          actionSpecs[index][1],
          actionSpecs[index][2]
        )
      );
    }

    const otherOrder = await createOrder(customer2._id, marker, 9, 'confirmed');
    await createRefund(otherOrder, customer2._id, marker, 9, 'pending');
    await createTicket(customer2._id, marker, 9, 'open', 'urgent', 'billing');
    await createConversation(customer2._id, marker, 9, 'active', 'api');
    await createActionLog(
      customer2._id,
      customer2.role,
      marker,
      9,
      'order',
      'succeeded',
      'high'
    );

    const listCases = [
      { key: 'orders', path: '/orders', property: 'orders', expected: orders },
      { key: 'refunds', path: '/refunds', property: 'refunds', expected: refunds },
      { key: 'tickets', path: '/tickets', property: 'tickets', expected: tickets },
      {
        key: 'conversations',
        path: '/conversations',
        property: 'conversations',
        expected: conversations,
      },
      {
        key: 'aiActionLogs',
        path: '/ai-actions',
        property: 'aiActionLogs',
        expected: actionLogs,
      },
    ];
    const pageResults = {};
    for (const list of listCases) {
      const pageResponses = [];
      for (const page of [1, 2, 3]) {
        pageResponses.push(
          await request(list.path, tokens.customer1, {
            search: marker,
            page: String(page),
            limit: '2',
            sort: 'createdAt',
          })
        );
      }
      const arrays = pageResponses.map((response) => response.data[list.property] || []);
      const ids = arrays.flat().map((document) => String(document._id));
      const expectedIds = list.expected.map((document) => String(document._id));
      const lastPagination = pageResponses[2].data.pagination;
      pageResults[list.key] = {
        statuses: pageResponses.map((response) => response.status),
        pageLengths: arrays.map((items) => items.length),
        total: pageResponses[0].data.pagination && pageResponses[0].data.pagination.total,
        totalPages:
          pageResponses[0].data.pagination &&
          pageResponses[0].data.pagination.totalPages,
        duplicateCount: ids.length - new Set(ids).size,
        allExpectedIdsFound:
          expectedIds.every((id) => ids.includes(id)) &&
          ids.every((id) => expectedIds.includes(id)),
        passwordHashFound: pageResponses.some((response) =>
          hasPasswordHash(response.data)
        ),
        lastPageHasNext: lastPagination && lastPagination.hasNextPage,
        lastPageHasPrevious: lastPagination && lastPagination.hasPreviousPage,
      };
    }
    record(
      'PAGINATION-BOUNDARIES',
      'Traverse all result pages without duplicates or missing records',
      listCases.every((list) => {
        const result = pageResults[list.key];
        return (
          result.statuses.every((status) => status === 200) &&
          result.pageLengths.join(',') === '2,2,1' &&
          result.total === 5 &&
          result.totalPages === 3 &&
          result.duplicateCount === 0 &&
          result.allExpectedIdsFound &&
          !result.passwordHashFound &&
          result.lastPageHasNext === false &&
          result.lastPageHasPrevious === true
        );
      }),
      pageResults
    );

    const orderFilter = await request('/orders', tokens.customer1, {
      search: marker,
      status: 'confirmed',
      minTotal: '20',
      maxTotal: '40',
    });
    const refundFilter = await request('/refunds', tokens.customer1, {
      search: marker,
      status: 'pending',
      minAmount: '2',
      maxAmount: '4',
    });
    const ticketFilter = await request('/tickets', tokens.customer1, {
      search: marker,
      status: 'open',
      priority: 'urgent',
      category: 'billing',
    });
    const conversationFilter = await request('/conversations', tokens.customer1, {
      search: marker,
      status: 'active',
      channel: 'api',
    });
    const actionFilter = await request('/ai-actions', tokens.customer1, {
      search: marker,
      category: 'order',
      status: 'succeeded',
      riskLevel: 'high',
    });
    const today = new Date().toISOString().slice(0, 10);
    const dateFilter = await request('/orders', tokens.customer1, {
      search: marker,
      from: today,
      to: today,
    });
    const filterResults = {
      orders: {
        status: orderFilter.status,
        count: orderFilter.data.results,
        ids: (orderFilter.data.orders || []).map((item) => String(item._id)),
      },
      refunds: {
        status: refundFilter.status,
        count: refundFilter.data.results,
        ids: (refundFilter.data.refunds || []).map((item) => String(item._id)),
      },
      tickets: {
        status: ticketFilter.status,
        count: ticketFilter.data.results,
        ids: (ticketFilter.data.tickets || []).map((item) => String(item._id)),
      },
      conversations: {
        status: conversationFilter.status,
        count: conversationFilter.data.results,
        ids: (conversationFilter.data.conversations || []).map((item) => String(item._id)),
      },
      aiActionLogs: {
        status: actionFilter.status,
        count: actionFilter.data.results,
        ids: (actionFilter.data.aiActionLogs || []).map((item) => String(item._id)),
      },
      dateRange: {
        status: dateFilter.status,
        count: dateFilter.data.results,
      },
    };
    const expectedFilterIds = {
      orders: [orders[1], orders[3]].map((item) => String(item._id)),
      refunds: [refunds[3]].map((item) => String(item._id)),
      tickets: [tickets[3]].map((item) => String(item._id)),
      conversations: [conversations[0], conversations[2]].map((item) => String(item._id)),
      aiActionLogs: [actionLogs[0]].map((item) => String(item._id)),
    };
    record(
      'FILTERS-AND-SEARCH',
      'Combine validated filters and safe literal search',
      Object.keys(expectedFilterIds).every(
        (key) =>
          filterResults[key].status === 200 &&
          filterResults[key].ids.length === expectedFilterIds[key].length &&
          filterResults[key].ids.every((id) => expectedFilterIds[key].includes(id))
      ) &&
        filterResults.dateRange.status === 200 &&
        filterResults.dateRange.count === 5,
      filterResults
    );

    const literalRegex = await request('/orders', tokens.customer1, { search: '.*' });
    const customerCrossScope = await request('/orders', tokens.customer1, {
      search: marker,
      status: 'confirmed',
    });
    const staffCrossScope = await request('/orders', tokens.admin, {
      search: marker,
      status: 'confirmed',
      limit: '100',
    });
    record(
      'SEARCH-OWNERSHIP-SAFETY',
      'Treat search as literal and preserve customer ownership under filters',
      literalRegex.status === 200 &&
        literalRegex.data.pagination.total === 0 &&
        customerCrossScope.status === 200 &&
        customerCrossScope.data.orders.every(
          (item) => String(item.user._id || item.user) === String(customer1._id)
        ) &&
        customerCrossScope.data.pagination.total === 2 &&
        staffCrossScope.status === 200 &&
        staffCrossScope.data.pagination.total === 3 &&
        !hasPasswordHash(customerCrossScope.data) &&
        !hasPasswordHash(staffCrossScope.data),
      {
        literalRegexStatus: literalRegex.status,
        literalRegexTotal: literalRegex.data.pagination.total,
        customerTotal: customerCrossScope.data.pagination.total,
        staffTotal: staffCrossScope.data.pagination.total,
      }
    );

    const outOfRangePage = await request('/orders', tokens.customer1, {
      search: marker,
      page: '4',
      limit: '2',
    });
    record(
      'PAGE-OUT-OF-RANGE',
      'Return an empty page with correct metadata beyond the last page',
      outOfRangePage.status === 200 &&
        outOfRangePage.data.orders.length === 0 &&
        outOfRangePage.data.pagination.total === 5 &&
        outOfRangePage.data.pagination.totalPages === 3 &&
        outOfRangePage.data.pagination.hasPreviousPage === true &&
        outOfRangePage.data.pagination.hasNextPage === false,
      outOfRangePage.data.pagination
    );
  } catch (error) {
    process.exitCode = 1;
    record('UNEXPECTED-ERROR', 'Run isolated filters/search/pagination suite', false, {
      name: error.name,
      message: error.message,
    });
  } finally {
    if (server) {
      const closed = new Promise((resolve) => server.close(() => resolve(true)));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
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
        await deleteExactIds(AiActionLog, createdIds.aiActionLogs, 'aiActionLogs');
        await deleteExactIds(Refund, createdIds.refunds, 'refunds');
        await deleteExactIds(Ticket, createdIds.tickets, 'tickets');
        await deleteExactIds(Conversation, createdIds.conversations, 'conversations');
        await deleteExactIds(Order, createdIds.orders, 'orders');
        await deleteExactIds(User, createdIds.users, 'users');
        const cleanupPassed = Object.keys(createdIds).every(
          (key) => createdIds[key].length === deletedCounts[key]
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
        reason: 'Database connection unavailable for cleanup',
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

runFiltersSearchPaginationTests();
