const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const Refund = require('../src/models/Refund');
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

async function runRefundApiTests() {
  const results = [];
  let server = null;
  const createdUserIds = [];
  const createdOrderIds = [];
  const createdRefundIds = [];
  let deletedRefundsCount = 0;
  let deletedOrdersCount = 0;
  let deletedUsersCount = 0;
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
      const err = new Error('Isolated Refund API test aborted due to timeout');
      err.name = 'TestTimeoutError';
      throw err;
    }
  };

  const timestamp = Date.now();
  const tempUserSpecs = [
    {
      key: 'customer1',
      role: ROLES.CUSTOMER,
      name: 'Refund Test Customer One',
      email: `test.refund.c1.${timestamp}@example.com`,
      password: `C1P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'customer2',
      role: ROLES.CUSTOMER,
      name: 'Refund Test Customer Two',
      email: `test.refund.c2.${timestamp}@example.com`,
      password: `C2P@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'agent',
      role: ROLES.AGENT,
      name: 'Refund Test Agent',
      email: `test.refund.agent.${timestamp}@example.com`,
      password: `AgP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      key: 'admin',
      role: ROLES.ADMIN,
      name: 'Refund Test Admin',
      email: `test.refund.admin.${timestamp}@example.com`,
      password: `AdP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
  ];

  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutErr = new Error(`Isolated Refund API test exceeded ${TEST_TIMEOUT_MS}ms`);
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

    // Seed temporary orders directly in ai-customer-support-test
    const c1Order = await Order.create({
      user: usersByKey.customer1._id,
      items: [{ name: 'Pro Subscription', sku: 'PRO-1', quantity: 1, unitPrice: 50 }],
      currency: 'USD',
      totalAmount: 50,
      status: 'confirmed',
    });
    createdOrderIds.push(c1Order._id);

    const c1CancelledOrder = await Order.create({
      user: usersByKey.customer1._id,
      items: [{ name: 'Cancelled Addon', sku: 'CAN-1', quantity: 1, unitPrice: 20 }],
      currency: 'USD',
      totalAmount: 20,
      status: 'cancelled',
    });
    createdOrderIds.push(c1CancelledOrder._id);

    const c2Order = await Order.create({
      user: usersByKey.customer2._id,
      items: [{ name: 'Starter Pack', sku: 'STR-1', quantity: 2, unitPrice: 20 }],
      currency: 'USD',
      totalAmount: 40,
      status: 'delivered',
    });
    createdOrderIds.push(c2Order._id);

    throwIfAborted();

    server = await new Promise((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1/refunds`;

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
      'GET /api/v1/refunds without token -> 401',
      unauth.status === 401 && unauth.data.status === 'fail' && !hasPasswordHashField(unauth.data),
      unauth.status,
      { responseStatus: unauth.data.status }
    );

    // 2a. Invalid orderId -> 400
    const badOrderId = await request('POST', '', tokensByKey.customer1, {
      orderId: 'not-an-objectid',
      amount: 10,
      reason: 'Wrong item',
    });
    record(
      '2a',
      'POST /api/v1/refunds with invalid orderId -> 400',
      badOrderId.status === 400 && badOrderId.data.status === 'fail',
      badOrderId.status,
      { responseStatus: badOrderId.data.status }
    );

    // 2b. Missing orderId (non-existent ObjectId) -> 404
    const missingOrderId = new mongoose.Types.ObjectId().toString();
    const missingOrderRes = await request('POST', '', tokensByKey.customer1, {
      orderId: missingOrderId,
      amount: 10,
      reason: 'Missing order test',
    });
    record(
      '2b',
      'POST /api/v1/refunds for missing order -> 404',
      missingOrderRes.status === 404 && missingOrderRes.data.status === 'fail',
      missingOrderRes.status,
      { responseStatus: missingOrderRes.data.status }
    );

    // 2c. Cancelled order -> 400
    const cancelledOrderRes = await request('POST', '', tokensByKey.customer1, {
      orderId: String(c1CancelledOrder._id),
      amount: 10,
      reason: 'Cancelled order refund attempt',
    });
    record(
      '2c',
      'POST /api/v1/refunds on cancelled order -> 400',
      cancelledOrderRes.status === 400 && cancelledOrderRes.data.status === 'fail',
      cancelledOrderRes.status,
      { responseStatus: cancelledOrderRes.data.status }
    );

    // 2d. Non-positive amount -> 400
    const badAmountRes = await request('POST', '', tokensByKey.customer1, {
      orderId: String(c1Order._id),
      amount: 0,
      reason: 'Zero amount',
    });
    record(
      '2d',
      'POST /api/v1/refunds with amount <= 0 -> 400',
      badAmountRes.status === 400 && badAmountRes.data.status === 'fail',
      badAmountRes.status,
      { responseStatus: badAmountRes.data.status }
    );

    // 3. Cross-customer refund submission -> 403
    const crossSubmit = await request('POST', '', tokensByKey.customer1, {
      orderId: String(c2Order._id),
      amount: 10,
      reason: 'Unauthorized cross-user refund',
    });
    record(
      '3',
      'POST /api/v1/refunds on another customer order -> 403',
      crossSubmit.status === 403 && crossSubmit.data.status === 'fail',
      crossSubmit.status,
      { responseStatus: crossSubmit.data.status }
    );

    // 4. Valid partial refund 1 by customer1 (spoofed status ignored) -> 201
    const r1Res = await request('POST', '', tokensByKey.customer1, {
      orderId: String(c1Order._id),
      amount: 20.5,
      reason: 'Partial refund 1',
      status: 'approved',
    });
    if (r1Res.data.refund && r1Res.data.refund._id) {
      createdRefundIds.push(r1Res.data.refund._id);
    }
    const r1 = r1Res.data.refund;
    record(
      '4',
      'POST /api/v1/refunds valid partial refund 1 (spoofed status ignored) -> 201',
      r1Res.status === 201 &&
        r1Res.data.status === 'success' &&
        Boolean(r1) &&
        String(r1.user) === String(usersByKey.customer1._id) &&
        r1.amount === 20.5 &&
        r1.status === 'pending' &&
        r1.currency === 'USD',
      r1Res.status,
      {
        amount: r1 ? r1.amount : null,
        refundStatus: r1 ? r1.status : null,
        currency: r1 ? r1.currency : null,
      }
    );

    // 5. Second valid partial refund (20) -> 201; exceeding remaining (15 => 55.5 > 50) -> 400
    const r2Res = await request('POST', '', tokensByKey.customer1, {
      orderId: String(c1Order._id),
      amount: 20,
      reason: 'Partial refund 2',
    });
    if (r2Res.data.refund && r2Res.data.refund._id) {
      createdRefundIds.push(r2Res.data.refund._id);
    }
    const r2 = r2Res.data.refund;

    const overCapRes = await request('POST', '', tokensByKey.customer1, {
      orderId: String(c1Order._id),
      amount: 15,
      reason: 'Exceeds order total',
    });
    if (overCapRes.data.refund && overCapRes.data.refund._id) {
      createdRefundIds.push(overCapRes.data.refund._id);
    }
    record(
      '5',
      'POST /api/v1/refunds cumulative cap enforcement (20 OK, +15 > 50 rejected) -> 201 / 400',
      r2Res.status === 201 && overCapRes.status === 400 && overCapRes.data.status === 'fail',
      overCapRes.status,
      { secondStatus: r2Res.status, overCapStatus: overCapRes.status }
    );

    // 6. Customer2 submits refund on own order -> 201
    const c2RefundRes = await request('POST', '', tokensByKey.customer2, {
      orderId: String(c2Order._id),
      amount: 10,
      reason: 'Damaged item',
    });
    if (c2RefundRes.data.refund && c2RefundRes.data.refund._id) {
      createdRefundIds.push(c2RefundRes.data.refund._id);
    }
    const c2Refund = c2RefundRes.data.refund;
    record(
      '6',
      'POST /api/v1/refunds as customer2 -> 201',
      c2RefundRes.status === 201 && Boolean(c2Refund && c2Refund._id),
      c2RefundRes.status,
      { amount: c2Refund ? c2Refund.amount : null }
    );

    // 7. List refunds: customer1 sees only own (2), admin sees all with filter + pagination
    const c1List = await request('GET', '', tokensByKey.customer1);
    const c1OwnOnly =
      Array.isArray(c1List.data.refunds) &&
      c1List.data.refunds.length === 2 &&
      c1List.data.refunds.every(
        (ref) => String(ref.user._id || ref.user) === String(usersByKey.customer1._id)
      );

    const adminList = await request('GET', '?status=pending&page=1&limit=2', tokensByKey.admin);
    record(
      '7',
      'GET /api/v1/refunds role scoping, status filter & pagination -> 200',
      c1List.status === 200 &&
        c1OwnOnly &&
        !hasPasswordHashField(c1List.data) &&
        adminList.status === 200 &&
        adminList.data.results === 2 &&
        adminList.data.pagination &&
        adminList.data.pagination.total >= 3 &&
        !hasPasswordHashField(adminList.data),
      adminList.status,
      {
        customer1Count: c1List.data.results,
        adminResults: adminList.data.results,
        adminPagination: adminList.data.pagination,
      }
    );

    // 8. Get refund by ID: invalid (400), missing (404), cross-customer (403), owner/agent (200)
    const badId = await request('GET', '/bad-id', tokensByKey.customer1);
    const missingId = new mongoose.Types.ObjectId().toString();
    const notFound = await request('GET', `/${missingId}`, tokensByKey.customer1);
    const crossView = await request('GET', `/${c2Refund._id}`, tokensByKey.customer1);
    const ownView = await request('GET', `/${r1._id}`, tokensByKey.customer1);
    const agentView = await request('GET', `/${c2Refund._id}`, tokensByKey.agent);
    record(
      '8',
      'GET /api/v1/refunds/:id checks (400, 404, 403, 200)',
      badId.status === 400 &&
        notFound.status === 404 &&
        crossView.status === 403 &&
        ownView.status === 200 &&
        agentView.status === 200 &&
        !hasPasswordHashField(ownView.data) &&
        !hasPasswordHashField(agentView.data),
      agentView.status,
      {
        badIdStatus: badId.status,
        notFoundStatus: notFound.status,
        crossViewStatus: crossView.status,
        ownViewStatus: ownView.status,
        agentViewStatus: agentView.status,
      }
    );

    // 9. Customer PATCH status -> 403
    const custPatch = await request('PATCH', `/${r1._id}/status`, tokensByKey.customer1, {
      status: 'approved',
    });
    record(
      '9',
      'PATCH /api/v1/refunds/:id/status as customer -> 403',
      custPatch.status === 403 && custPatch.data.status === 'fail',
      custPatch.status,
      { responseStatus: custPatch.data.status }
    );

    // 10. Invalid status enum & invalid transition (pending -> processed) -> 400
    const invalidEnum = await request('PATCH', `/${r1._id}/status`, tokensByKey.agent, {
      status: 'unknown',
    });
    const invalidJump = await request('PATCH', `/${r1._id}/status`, tokensByKey.agent, {
      status: 'processed',
    });
    record(
      '10',
      'PATCH /api/v1/refunds/:id/status invalid status & pending->processed -> 400',
      invalidEnum.status === 400 && invalidJump.status === 400,
      invalidJump.status,
      { invalidEnumStatus: invalidEnum.status, invalidJumpStatus: invalidJump.status }
    );

    // 11. Valid transitions: agent pending->approved, admin approved->processed, terminal rejected->400
    const approveRes = await request('PATCH', `/${r1._id}/status`, tokensByKey.agent, {
      status: 'approved',
      reviewNotes: 'Verified receipt',
    });
    const processRes = await request('PATCH', `/${r1._id}/status`, tokensByKey.admin, {
      status: 'processed',
      reviewNotes: 'Refund issued',
    });
    const terminalProcessed = await request('PATCH', `/${r1._id}/status`, tokensByKey.admin, {
      status: 'rejected',
    });

    const rejectRes = await request('PATCH', `/${r2._id}/status`, tokensByKey.admin, {
      status: 'rejected',
      reviewNotes: 'Duplicate claim',
    });
    const terminalRejected = await request('PATCH', `/${r2._id}/status`, tokensByKey.admin, {
      status: 'approved',
    });

    record(
      '11',
      'PATCH /api/v1/refunds/:id/status valid transitions, reviewedBy & terminal checks -> 200 / 400',
      approveRes.status === 200 &&
        String(approveRes.data.refund.reviewedBy) === String(usersByKey.agent._id) &&
        processRes.status === 200 &&
        processRes.data.refund.status === 'processed' &&
        String(processRes.data.refund.reviewedBy) === String(usersByKey.admin._id) &&
        terminalProcessed.status === 400 &&
        rejectRes.status === 200 &&
        rejectRes.data.refund.status === 'rejected' &&
        terminalRejected.status === 400,
      processRes.status,
      {
        approveStatus: approveRes.status,
        processStatus: processRes.status,
        terminalProcessedStatus: terminalProcessed.status,
        rejectStatus: rejectRes.status,
        terminalRejectedStatus: terminalRejected.status,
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
    const totalExpectedDeletes =
      createdRefundIds.length + createdOrderIds.length + createdUserIds.length;

    if (timedOut || !executionSettled || serverCloseTimedOut) {
      forcedTeardown = true;
      process.exitCode = 1;
      cleanupStatus =
        'FAIL/SKIPPED: Timeout, unsettled execution, or server close timeout; skipped DB cleanup';
      record('CLEANUP', 'Delete temporary refunds, orders, and users by exact _id', false, null, {
        reason: cleanupStatus,
      });
    } else if (totalExpectedDeletes === 0) {
      cleanupStatus = 'SKIPPED: No temporary records were created';
    } else if (
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
    ) {
      try {
        for (const refundId of createdRefundIds) {
          const outcome = await raceWithTimeout(
            Refund.deleteOne({ _id: refundId }).maxTimeMS(5000),
            DELETE_TIMEOUT_MS
          );
          if (outcome.timedOut) {
            cleanupAbortedMidway = true;
            forcedTeardown = true;
            process.exitCode = 1;
            cleanupStatus = 'FAIL: Refund.deleteOne timed out; halted remaining deletions';
            break;
          }
          deletedRefundsCount += (outcome.value && outcome.value.deletedCount) || 0;
        }

        if (!cleanupAbortedMidway) {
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
            deletedRefundsCount === createdRefundIds.length &&
            deletedOrdersCount === createdOrderIds.length &&
            deletedUsersCount === createdUserIds.length;
          cleanupStatus = allDeleted ? 'PASS' : 'FAIL';
          record(
            'CLEANUP',
            'Delete temporary refunds, orders, and users by exact _id',
            allDeleted,
            null,
            {
              expectedRefunds: createdRefundIds.length,
              deletedRefundsCount,
              expectedOrders: createdOrderIds.length,
              deletedOrdersCount,
              expectedUsers: createdUserIds.length,
              deletedUsersCount,
            }
          );
        } else {
          record(
            'CLEANUP',
            'Delete temporary refunds, orders, and users by exact _id',
            false,
            null,
            {
              reason: cleanupStatus,
              deletedRefundsCount,
              deletedOrdersCount,
              deletedUsersCount,
            }
          );
        }
      } catch (cleanupErr) {
        cleanupAbortedMidway = true;
        forcedTeardown = true;
        process.exitCode = 1;
        cleanupStatus = 'FAIL: Cleanup query failed';
        record(
          'CLEANUP',
          'Delete temporary refunds, orders, and users by exact _id',
          false,
          null,
          {
            errorName: cleanupErr.name,
            deletedRefundsCount,
            deletedOrdersCount,
            deletedUsersCount,
          }
        );
      }
    } else {
      cleanupStatus = 'FAIL';
      record('CLEANUP', 'Delete temporary refunds, orders, and users by exact _id', false, null, {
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

runRefundApiTests();
