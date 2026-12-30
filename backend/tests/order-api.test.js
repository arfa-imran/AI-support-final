const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
const TEST_TIMEOUT_MS = 30000;
const REQUEST_TIMEOUT_MS = 5000;
const DELETE_TIMEOUT_MS = 6000;

const hasPasswordHashField = (payload) => {
  if (!payload || typeof payload !== 'object') return false;
  return JSON.stringify(payload).includes('passwordHash');
};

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

async function runOrderApiTests() {
  const results = [];
  let server = null;
  const createdUserIds = [];
  const createdOrderIds = [];
  let deletedUsersCount = 0;
  let deletedOrdersCount = 0;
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
      const err = new Error('Isolated Order API test aborted due to timeout');
      err.name = 'TestTimeoutError';
      throw err;
    }
  };

  const timestamp = Date.now();
  const tempUserSpecs = [
    {
      key: 'customer1',
      role: ROLES.CUSTOMER,
      name: 'Order Test Customer One',
      email: `test.order.c1.${timestamp}@example.com`,
      password: `C1P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'customer2',
      role: ROLES.CUSTOMER,
      name: 'Order Test Customer Two',
      email: `test.order.c2.${timestamp}@example.com`,
      password: `C2P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'agent',
      role: ROLES.AGENT,
      name: 'Order Test Agent',
      email: `test.order.agent.${timestamp}@example.com`,
      password: `AgP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'admin',
      role: ROLES.ADMIN,
      name: 'Order Test Admin',
      email: `test.order.admin.${timestamp}@example.com`,
      password: `AdP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
  ];

  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutErr = new Error(`Isolated Order API test exceeded ${TEST_TIMEOUT_MS}ms`);
      timeoutErr.name = 'TestTimeoutError';
      reject(timeoutErr);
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

    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error(
        `Safety abort: connected database "${mongoose.connection.name}" does not match "${TEST_DB_NAME}"`
      );
    }

    const usersByKey = {};
    const tokensByKey = {};

    for (const spec of tempUserSpecs) {
      throwIfAborted();
      if (mongoose.connection.name !== TEST_DB_NAME) {
        throw new Error('Safety abort before creating test user: wrong database');
      }

      const passwordHash = await bcrypt.hash(spec.password, 10);
      const userDoc = await User.create({
        name: spec.name,
        email: spec.email,
        passwordHash,
        role: spec.role,
        status: 'active',
      });

      createdUserIds.push(userDoc._id);
      usersByKey[spec.key] = userDoc;
      tokensByKey[spec.key] = generateToken({ userId: userDoc._id, role: userDoc.role });
    }

    throwIfAborted();

    server = await new Promise((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1/orders`;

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
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      const data = await res.json();
      return { status: res.status, data };
    };

    // 1. Unauthenticated request -> 401
    const unauth = await request('GET', '', null);
    record(
      '1',
      'GET /api/v1/orders without token -> 401',
      unauth.status === 401 && unauth.data.status === 'fail' && !hasPasswordHashField(unauth.data),
      unauth.status,
      { responseStatus: unauth.data.status }
    );

    // 2. Invalid payload (empty items) -> 400
    const badPayload = await request('POST', '', tokensByKey.customer1, { items: [] });
    record(
      '2',
      'POST /api/v1/orders with empty items -> 400',
      badPayload.status === 400 && badPayload.data.status === 'fail',
      badPayload.status,
      { responseStatus: badPayload.data.status }
    );

    // 3. Create order as customer1 (spoofed totalAmount/status ignored) -> 201
    const c1OrderRes = await request('POST', '', tokensByKey.customer1, {
      items: [
        { name: 'Support Plan', sku: 'SUP-01', quantity: 2, unitPrice: 19.99 },
        { name: 'Priority Addon', quantity: 1, unitPrice: 10 },
      ],
      currency: 'usd',
      totalAmount: 1,
      status: 'delivered',
      notes: 'Deliver asap',
    });
    if (c1OrderRes.data.order && c1OrderRes.data.order._id) {
      createdOrderIds.push(c1OrderRes.data.order._id);
    }
    const c1Order = c1OrderRes.data.order;
    record(
      '3',
      'POST /api/v1/orders as customer1 computes total server-side -> 201',
      c1OrderRes.status === 201 &&
        c1OrderRes.data.status === 'success' &&
        Boolean(c1Order) &&
        String(c1Order.user) === String(usersByKey.customer1._id) &&
        c1Order.totalAmount === 49.98 &&
        c1Order.status === 'pending' &&
        c1Order.currency === 'USD',
      c1OrderRes.status,
      {
        totalAmount: c1Order ? c1Order.totalAmount : null,
        orderStatus: c1Order ? c1Order.status : null,
        currency: c1Order ? c1Order.currency : null,
      }
    );

    // 4. Create order as customer2 -> 201
    const c2OrderRes = await request('POST', '', tokensByKey.customer2, {
      items: [{ name: 'Onboarding Pack', quantity: 1, unitPrice: 25 }],
    });
    if (c2OrderRes.data.order && c2OrderRes.data.order._id) {
      createdOrderIds.push(c2OrderRes.data.order._id);
    }
    const c2Order = c2OrderRes.data.order;
    record(
      '4',
      'POST /api/v1/orders as customer2 -> 201',
      c2OrderRes.status === 201 && Boolean(c2Order && c2Order._id),
      c2OrderRes.status,
      { totalAmount: c2Order ? c2Order.totalAmount : null }
    );

    // 5. Customer1 lists orders -> sees only own order(s)
    const c1List = await request('GET', '', tokensByKey.customer1);
    const c1OnlyOwn =
      Array.isArray(c1List.data.orders) &&
      c1List.data.orders.length === 1 &&
      String(c1List.data.orders[0]._id) === String(c1Order._id);
    record(
      '5',
      'GET /api/v1/orders as customer1 returns only own orders -> 200',
      c1List.status === 200 && c1OnlyOwn && !hasPasswordHashField(c1List.data),
      c1List.status,
      { count: c1List.data.results }
    );

    // 6. Admin lists orders with status filter + pagination -> 200
    const adminList = await request('GET', '?status=pending&page=1&limit=1', tokensByKey.admin);
    record(
      '6',
      'GET /api/v1/orders?status=pending&page=1&limit=1 as admin -> 200',
      adminList.status === 200 &&
        adminList.data.results === 1 &&
        adminList.data.pagination &&
        adminList.data.pagination.total >= 2,
      adminList.status,
      {
        results: adminList.data.results,
        pagination: adminList.data.pagination,
      }
    );

    // 7a. Invalid ObjectId -> 400
    const badId = await request('GET', '/not-an-objectid', tokensByKey.customer1);
    record(
      '7a',
      'GET /api/v1/orders/:id with invalid ObjectId -> 400',
      badId.status === 400 && badId.data.status === 'fail',
      badId.status,
      { responseStatus: badId.data.status }
    );

    // 7b. Non-existent ObjectId -> 404
    const missingId = new mongoose.Types.ObjectId().toString();
    const notFound = await request('GET', `/${missingId}`, tokensByKey.customer1);
    record(
      '7b',
      'GET /api/v1/orders/:id for missing order -> 404',
      notFound.status === 404 && notFound.data.status === 'fail',
      notFound.status,
      { responseStatus: notFound.data.status }
    );

    // 8. Customer1 viewing customer2's order -> 403
    const forbiddenView = await request('GET', `/${c2Order._id}`, tokensByKey.customer1);
    record(
      '8',
      'GET /api/v1/orders/:id cross-customer access -> 403',
      forbiddenView.status === 403 && forbiddenView.data.status === 'fail',
      forbiddenView.status,
      { responseStatus: forbiddenView.data.status }
    );

    // 9. Customer1 viewing own order & Agent viewing customer2 order -> 200
    const ownView = await request('GET', `/${c1Order._id}`, tokensByKey.customer1);
    const agentView = await request('GET', `/${c2Order._id}`, tokensByKey.agent);
    record(
      '9',
      'GET /api/v1/orders/:id owner and agent access -> 200',
      ownView.status === 200 && agentView.status === 200 && !hasPasswordHashField(agentView.data),
      agentView.status,
      { ownStatus: ownView.status, agentStatus: agentView.status }
    );

    // 10. Customer updating order status -> 403
    const custPatch = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.customer1, {
      status: 'confirmed',
    });
    record(
      '10',
      'PATCH /api/v1/orders/:id/status as customer -> 403',
      custPatch.status === 403 && custPatch.data.status === 'fail',
      custPatch.status,
      { responseStatus: custPatch.data.status }
    );

    // 11. Invalid transition (pending -> delivered) -> 400
    const badTransition = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.agent, {
      status: 'delivered',
    });
    record(
      '11',
      'PATCH /api/v1/orders/:id/status invalid transition pending->delivered -> 400',
      badTransition.status === 400 && badTransition.data.status === 'fail',
      badTransition.status,
      { responseStatus: badTransition.data.status }
    );

    // 12. Valid transitions (agent pending->confirmed, admin confirmed->processing->shipped->delivered) -> 200
    const step1 = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.agent, {
      status: 'confirmed',
    });
    const step2 = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.admin, {
      status: 'processing',
    });
    const step3 = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.admin, {
      status: 'shipped',
    });
    const step4 = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.admin, {
      status: 'delivered',
    });
    const terminalFail = await request('PATCH', `/${c1Order._id}/status`, tokensByKey.admin, {
      status: 'cancelled',
    });
    record(
      '12',
      'PATCH /api/v1/orders/:id/status valid lifecycle & terminal rejection -> 200 / 400',
      step1.status === 200 &&
        step2.status === 200 &&
        step3.status === 200 &&
        step4.status === 200 &&
        step4.data.order.status === 'delivered' &&
        terminalFail.status === 400,
      step4.status,
      {
        finalStatus: step4.data.order ? step4.data.order.status : null,
        terminalRejectStatus: terminalFail.status,
      }
    );
  };

  const executionPromise = executeTests().finally(() => {
    executionSettled = true;
  });

  try {
    await Promise.race([executionPromise, timeoutPromise]);
  } catch (err) {
    process.exitCode = 1;
    record('ERROR', 'Test execution error', false, null, { errorName: err.name });
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }

    if (server) {
      try {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        const serverCloseOutcome = await raceWithTimeout(
          new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
          }),
          3000
        );
        if (serverCloseOutcome.timedOut) {
          serverCloseTimedOut = true;
          forcedTeardown = true;
          process.exitCode = 1;
          record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
            reason: 'HTTP server close timed out after 3000ms',
          });
        }
      } catch (serverCloseErr) {
        serverCloseTimedOut = true;
        forcedTeardown = true;
        process.exitCode = 1;
        record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
          errorName: serverCloseErr.name,
        });
      }
    }

    let cleanupAbortedMidway = false;
    const totalExpectedDeletes = createdOrderIds.length + createdUserIds.length;

    if (timedOut || !executionSettled || serverCloseTimedOut) {
      forcedTeardown = true;
      process.exitCode = 1;
      cleanupStatus = 'FAIL/SKIPPED: Timeout, unsettled execution, or server close timeout; skipped DB cleanup';
      record('CLEANUP', 'Delete temporary orders and users by exact _id', false, null, {
        reason: cleanupStatus,
      });
    } else if (totalExpectedDeletes === 0) {
      cleanupStatus = 'SKIPPED: No temporary records were created';
    } else if (
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
    ) {
      try {
        for (const orderId of createdOrderIds) {
          const outcome = await raceWithTimeout(
            Order.deleteOne({ _id: orderId }).maxTimeMS(5000),
            DELETE_TIMEOUT_MS
          );
          if (outcome.timedOut) {
            cleanupAbortedMidway = true;
            forcedTeardown = true;
            process.exitCode = 1;
            cleanupStatus = 'FAIL: Order.deleteOne timed out; halted remaining deletions';
            break;
          }
          deletedOrdersCount += (outcome.value && outcome.value.deletedCount) || 0;
        }

        if (!cleanupAbortedMidway) {
          for (const userId of createdUserIds) {
            const outcome = await raceWithTimeout(
              User.deleteOne({ _id: userId }).maxTimeMS(5000),
              DELETE_TIMEOUT_MS
            );
            if (outcome.timedOut) {
              cleanupAbortedMidway = true;
              forcedTeardown = true;
              process.exitCode = 1;
              cleanupStatus = 'FAIL: User.deleteOne timed out; halted remaining deletions';
              break;
            }
            deletedUsersCount += (outcome.value && outcome.value.deletedCount) || 0;
          }
        }

        if (!cleanupAbortedMidway) {
          const allDeleted =
            deletedOrdersCount === createdOrderIds.length &&
            deletedUsersCount === createdUserIds.length;
          cleanupStatus = allDeleted ? 'PASS' : 'FAIL';
          record('CLEANUP', 'Delete temporary orders and users by exact _id', allDeleted, null, {
            expectedOrders: createdOrderIds.length,
            deletedOrdersCount,
            expectedUsers: createdUserIds.length,
            deletedUsersCount,
          });
        } else {
          record('CLEANUP', 'Delete temporary orders and users by exact _id', false, null, {
            reason: cleanupStatus,
            deletedOrdersCount,
            deletedUsersCount,
          });
        }
      } catch (cleanupErr) {
        cleanupAbortedMidway = true;
        forcedTeardown = true;
        process.exitCode = 1;
        cleanupStatus = 'FAIL: Cleanup query failed';
        record('CLEANUP', 'Delete temporary orders and users by exact _id', false, null, {
          errorName: cleanupErr.name,
          deletedOrdersCount,
          deletedUsersCount,
        });
      }
    } else {
      cleanupStatus = 'FAIL';
      record('CLEANUP', 'Delete temporary orders and users by exact _id', false, null, {
        reason: 'Database disconnected or failed isolated database name guard',
      });
    }

    const readyState = mongoose.connection.readyState;
    if (readyState !== 0) {
      if (timedOut || !executionSettled || serverCloseTimedOut || cleanupAbortedMidway) {
        forcedTeardown = true;
        if (readyState === 1) {
          try {
            await raceWithTimeout(mongoose.connection.close(true), 2000);
          } catch (forceErr) {
            record('CLEANUP-DB-FORCE', 'Force-close MongoDB connection', false, null, {
              errorName: forceErr.name,
            });
          }
        }
      } else {
        try {
          const closeOutcome = await raceWithTimeout(mongoose.connection.close(false), 5000);
          if (closeOutcome.timedOut) {
            forcedTeardown = true;
            process.exitCode = 1;
            record('CLEANUP-DB', 'Graceful MongoDB close timed out', false, null, {
              reason: 'Graceful close exceeded 5000ms',
            });
          }
        } catch (dbCloseErr) {
          forcedTeardown = true;
          process.exitCode = 1;
          record('CLEANUP-DB', 'Close MongoDB connection', false, null, {
            errorName: dbCloseErr.name,
          });
        }
      }
    }

    console.log(
      JSON.stringify(
        {
          database: TEST_DB_NAME,
          cleanupStatus,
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

runOrderApiTests();
