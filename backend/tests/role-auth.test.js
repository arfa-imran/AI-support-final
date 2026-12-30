const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('../src/config/env');
const User = require('../src/models/User');
const { generateToken } = require('../src/utils/jwt');
const notFoundHandler = require('../src/middlewares/notFoundHandler');
const errorHandler = require('../src/middlewares/errorHandler');
const {
  ROLES,
  authenticate,
  authorizeRoles,
  requireAdmin,
  requireAgent,
  requireCustomer,
} = require('../src/middlewares/auth.middleware');

const TEST_DB_NAME = 'ai-customer-support-test';
const TEST_TIMEOUT_MS = 30000;
const REQUEST_TIMEOUT_MS = 5000;
const DELETE_TIMEOUT_MS = 6000;

const hasPasswordHashField = (payload) => {
  if (!payload || typeof payload !== 'object') return false;
  return JSON.stringify(payload).includes('passwordHash');
};

/**
 * Race an async operation against a bounded timeout, always clearing the timer when settled.
 */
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

/**
 * Build an isolated test-only Express app using the real auth & RBAC middleware.
 */
const createIsolatedTestApp = () => {
  const testApp = express();
  testApp.use(express.json());

  testApp.get('/api/v1/test-rbac/admin-only', authenticate, requireAdmin, (req, res) => {
    res.status(200).json({ status: 'success', access: 'admin-only', role: req.user.role });
  });

  testApp.get('/api/v1/test-rbac/agent-only', authenticate, requireAgent, (req, res) => {
    res.status(200).json({ status: 'success', access: 'agent-only', role: req.user.role });
  });

  testApp.get(
    '/api/v1/test-rbac/staff-only',
    authenticate,
    authorizeRoles([ROLES.AGENT, ROLES.ADMIN]),
    (req, res) => {
      res.status(200).json({ status: 'success', access: 'staff-only', role: req.user.role });
    }
  );

  testApp.get('/api/v1/test-rbac/customer-only', authenticate, requireCustomer, (req, res) => {
    res.status(200).json({ status: 'success', access: 'customer-only', role: req.user.role });
  });

  testApp.use(notFoundHandler);
  testApp.use(errorHandler);

  return testApp;
};

async function runRbacTests() {
  const results = [];
  let server = null;
  const createdAccounts = []; // { id, role }
  let cleanupDeletedCount = 0;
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
      const err = new Error('Isolated RBAC test aborted due to timeout');
      err.name = 'TestTimeoutError';
      throw err;
    }
  };

  const timestamp = Date.now();
  const tempSpecs = [
    {
      role: ROLES.ADMIN,
      name: 'RBAC Test Admin',
      email: `test.rbac.admin.${timestamp}@example.com`,
      password: `Adm1nP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      role: ROLES.AGENT,
      name: 'RBAC Test Agent',
      email: `test.rbac.agent.${timestamp}@example.com`,
      password: `Ag3ntP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
    {
      role: ROLES.CUSTOMER,
      name: 'RBAC Test Customer',
      email: `test.rbac.customer.${timestamp}@example.com`,
      password: `Cust0mP@ss_${crypto.randomBytes(6).toString('hex')}`,
    },
  ];

  // Server-side query execution limit for Mongoose queries in this isolated test process
  mongoose.set('maxTimeMS', 5000);

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      const timeoutErr = new Error(`Isolated RBAC test exceeded ${TEST_TIMEOUT_MS}ms`);
      timeoutErr.name = 'TestTimeoutError';
      reject(timeoutErr);
    }, TEST_TIMEOUT_MS);
  });

  const executeTests = async () => {
    if (!config.mongodbUri) {
      throw new Error('MONGODB_URI is not configured');
    }

    // 1. Connect strictly to isolated test database
    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 8000,
    });

    throwIfAborted();

    // 2. Verify database name before any database write
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error(
        `Safety abort: connected database "${mongoose.connection.name}" does not match "${TEST_DB_NAME}"`
      );
    }

    // 3. Create 3 temporary test accounts and generate JWTs via src/utils/jwt.js
    const tokens = {};
    let customerId = null;

    for (const spec of tempSpecs) {
      throwIfAborted();
      if (mongoose.connection.name !== TEST_DB_NAME) {
        throw new Error('Safety abort before creating test account: wrong database');
      }

      const passwordHash = await bcrypt.hash(spec.password, 10);
      const userDoc = await User.create({
        name: spec.name,
        email: spec.email,
        passwordHash,
        role: spec.role,
        status: 'active',
      });

      createdAccounts.push({ id: userDoc._id, role: userDoc.role });
      tokens[spec.role] = generateToken({ userId: userDoc._id, role: userDoc.role });

      if (userDoc.role === ROLES.CUSTOMER) {
        customerId = userDoc._id;
      }
    }

    // Security test token: valid signature for customer's userId, but spoofed role: 'admin'
    const spoofedCustomerAsAdminToken = generateToken({
      userId: customerId,
      role: ROLES.ADMIN,
    });

    throwIfAborted();

    // 4. Start isolated test-only Express server on ephemeral localhost port
    const testApp = createIsolatedTestApp();
    server = await new Promise((resolve, reject) => {
      const srv = testApp.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    const runAccessCheck = async (
      id,
      label,
      path,
      token,
      expectedStatus,
      expectedAccess = null,
      expectedRole = null
    ) => {
      throwIfAborted();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const requestSignal = AbortSignal.any([
        abortController.signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]);

      const res = await fetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers,
        signal: requestSignal,
      });
      const data = await res.json();
      const hashExposed = hasPasswordHashField(data);

      const expectedBodyMatches =
        expectedStatus === 200
          ? data.status === 'success' &&
            data.access === expectedAccess &&
            data.role === expectedRole
          : data.status === 'fail' &&
            typeof data.message === 'string' &&
            data.message.length > 0 &&
            !data.access &&
            !data.role;

      const passed = res.status === expectedStatus && expectedBodyMatches && !hashExposed;

      record(id, label, passed, res.status, {
        expectedStatus,
        responseStatus: data.status,
        ...(expectedRole ? { returnedRole: data.role } : {}),
        passwordHashExposed: hashExposed,
      });
    };

    // 5. Execute RBAC & authentication checks
    await runAccessCheck('1', 'Admin accessing admin-only route -> 200', '/test-rbac/admin-only', tokens.admin, 200, 'admin-only', ROLES.ADMIN);
    await runAccessCheck('2', 'Agent accessing admin-only route -> 403', '/test-rbac/admin-only', tokens.agent, 403);
    await runAccessCheck('3', 'Customer accessing admin-only route -> 403', '/test-rbac/admin-only', tokens.customer, 403);

    await runAccessCheck('4', 'Agent accessing agent-only route -> 200', '/test-rbac/agent-only', tokens.agent, 200, 'agent-only', ROLES.AGENT);
    await runAccessCheck('5a', 'Admin accessing agent-only route (admin not configured) -> 403', '/test-rbac/agent-only', tokens.admin, 403);
    await runAccessCheck('5b', 'Admin accessing staff-only route (agent+admin configured) -> 200', '/test-rbac/staff-only', tokens.admin, 200, 'staff-only', ROLES.ADMIN);
    await runAccessCheck('5c', 'Customer accessing staff-only route -> 403', '/test-rbac/staff-only', tokens.customer, 403);

    await runAccessCheck('6a', 'Customer accessing customer-only route -> 200', '/test-rbac/customer-only', tokens.customer, 200, 'customer-only', ROLES.CUSTOMER);
    await runAccessCheck('6b', 'Agent accessing customer-only route -> 403', '/test-rbac/customer-only', tokens.agent, 403);

    await runAccessCheck('7', 'Missing token on protected route -> 401', '/test-rbac/admin-only', null, 401);
    await runAccessCheck('8', 'Invalid token on protected route -> 401', '/test-rbac/admin-only', 'invalid.jwt.token', 401);
    await runAccessCheck(
      '9',
      'Customer JWT with spoofed admin role claim accessing admin-only route -> 403',
      '/test-rbac/admin-only',
      spoofedCustomerAsAdminToken,
      403
    );
  };

  const executionPromise = executeTests().finally(() => {
    executionSettled = true;
  });

  try {
    await Promise.race([executionPromise, timeoutPromise]);
  } catch (err) {
    process.exitCode = 1;
    record('ERROR', 'Test execution error', false, null, {
      errorName: err.name,
    });
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }

    // 1. Close ephemeral HTTP server (bounded to 3s) and track close timeout explicitly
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
            reason: 'HTTP server close timed out after 3000ms; forced teardown required',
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

    // 2. Skip DB cleanup if test timed out, execution did not settle, or HTTP server close timed out
    let cleanupAbortedMidway = false;

    if (timedOut || !executionSettled || serverCloseTimedOut) {
      forcedTeardown = true;
      process.exitCode = 1;
      const skipReason = serverCloseTimedOut
        ? 'HTTP server close timed out or failed; unfinished handler may still use DB'
        : 'Test timeout or unsettled operation occurred';
      cleanupStatus = `FAIL/SKIPPED: ${skipReason}; skipped DB cleanup`;
      record('CLEANUP', 'Delete temporary test users by exact _id', false, null, {
        reason: skipReason,
      });
    } else if (createdAccounts.length === 0) {
      cleanupStatus = 'SKIPPED: No temporary user records were created';
    } else if (
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
    ) {
      try {
        for (const account of createdAccounts) {
          const deleteOutcome = await raceWithTimeout(
            User.deleteOne({ _id: account.id }).maxTimeMS(5000),
            DELETE_TIMEOUT_MS
          );

          if (deleteOutcome.timedOut) {
            cleanupAbortedMidway = true;
            forcedTeardown = true;
            process.exitCode = 1;
            cleanupStatus = 'FAIL: User.deleteOne timed out; stopped remaining deletions';
            record('CLEANUP', 'Delete temporary test users by exact _id', false, null, {
              expectedDeleted: createdAccounts.length,
              deletedCount: cleanupDeletedCount,
              reason: `User.deleteOne exceeded ${DELETE_TIMEOUT_MS}ms; halted remaining deletions`,
            });
            break;
          }

          cleanupDeletedCount += (deleteOutcome.value && deleteOutcome.value.deletedCount) || 0;
        }

        if (!cleanupAbortedMidway) {
          if (cleanupDeletedCount === createdAccounts.length) {
            cleanupStatus = 'PASS';
            record('CLEANUP', 'Delete temporary test users by exact _id', true, null, {
              expectedDeleted: createdAccounts.length,
              deletedCount: cleanupDeletedCount,
            });
          } else {
            cleanupStatus = 'FAIL';
            record('CLEANUP', 'Delete temporary test users by exact _id', false, null, {
              expectedDeleted: createdAccounts.length,
              deletedCount: cleanupDeletedCount,
            });
          }
        }
      } catch (cleanupErr) {
        cleanupAbortedMidway = true;
        forcedTeardown = true;
        process.exitCode = 1;
        cleanupStatus = 'FAIL: User.deleteOne failed; stopped remaining deletions';
        record('CLEANUP', 'Delete temporary test users by exact _id', false, null, {
          deletedCount: cleanupDeletedCount,
          errorName: cleanupErr.name,
        });
      }
    } else {
      cleanupStatus = 'FAIL';
      record('CLEANUP', 'Delete temporary test users by exact _id', false, null, {
        reason: 'Database disconnected or failed isolated database name guard',
      });
    }

    // 3. Single non-overlapping MongoDB connection close
    const readyState = mongoose.connection.readyState;
    if (readyState !== 0) {
      if (timedOut || !executionSettled || serverCloseTimedOut || cleanupAbortedMidway) {
        forcedTeardown = true;
        if (readyState === 1) {
          try {
            const forceOutcome = await raceWithTimeout(mongoose.connection.close(true), 2000);
            if (forceOutcome.timedOut) {
              record('CLEANUP-DB-FORCE', 'Force-close MongoDB connection', false, null, {
                reason: 'Forced close exceeded 2000ms; terminating process after report',
              });
            }
          } catch (forceCloseErr) {
            record('CLEANUP-DB-FORCE', 'Force-close MongoDB connection', false, null, {
              errorName: forceCloseErr.name,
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
              reason: 'Graceful close exceeded 5000ms; terminating process after report',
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
          cleanupDeletedCount,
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

runRbacTests();
