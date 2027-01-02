const crypto = require('crypto');
const mongoose = require('mongoose');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const { generateToken } = require('../src/utils/jwt');

const TEST_DB_NAME = 'ai-customer-support-test';

const isJwtFormat = (token) =>
  typeof token === 'string' && token.split('.').length === 3 && token.length > 20;

const hasPasswordHashField = (payload) => {
  if (!payload || typeof payload !== 'object') return false;
  return JSON.stringify(payload).includes('passwordHash');
};

async function runJwtTests() {
  const results = [];
  let server = null;
  let createdUserId = null;
  let cleanupDeletedCount = 0;
  let cleanupStatus = 'NOT_RUN';
  let timeoutHandle = null;

  const abortController = new AbortController();

  const record = (id, name, passed, statusCode, details) => {
    const status = passed ? 'PASS' : 'FAIL';
    if (status === 'FAIL') {
      process.exitCode = 1;
    }
    results.push({
      id,
      name,
      status,
      statusCode,
      details,
    });
  };

  // Unique temporary test customer credentials (held only in memory, never logged)
  const timestamp = Date.now();
  const testEmail = `test.jwt.${timestamp}@example.com`;
  const testPassword = `T3stJwtP@ss_${crypto.randomBytes(6).toString('hex')}`;

  // 30-second cooperative timeout: aborts in-flight requests and rejects without process.exit()
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      abortController.abort();
      const timeoutErr = new Error('Isolated JWT test exceeded 30 seconds');
      timeoutErr.name = 'TestTimeoutError';
      reject(timeoutErr);
    }, 30000);
  });

  const executeTests = async () => {
    if (!config.mongodbUri) {
      throw new Error('MONGODB_URI is not configured');
    }

    // 1. Connect explicitly to the isolated test database
    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 20000,
      connectTimeoutMS: 20000,
      socketTimeoutMS: 20000,
    });

    // 2. Strict pre-flight database check before any write or server start
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error(
        `Safety abort: connected database "${mongoose.connection.name}" does not match "${TEST_DB_NAME}"`
      );
    }

    // 3. Start ephemeral Express server on an OS-assigned localhost port
    server = await new Promise((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });

    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1/auth`;
    const fetchOpts = (method, headers = {}, body = undefined) => ({
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: abortController.signal,
    });

    // 4. Register a single temporary test customer
    const regRes = await fetch(
      `${baseUrl}/register`,
      fetchOpts(
        'POST',
        { 'Content-Type': 'application/json' },
        JSON.stringify({
          name: 'JWT Isolated Test Customer',
          email: testEmail,
          password: testPassword,
        })
      )
    );
    const regData = await regRes.json();

    if (regRes.status !== 201 || !regData.user || !regData.user.id) {
      record('SETUP-REG', 'Register single temporary test customer', false, regRes.status, {
        responseStatus: regData.status,
      });
      return;
    }

    createdUserId = regData.user.id;

    // 5. Log in to obtain a valid JWT token
    const loginRes = await fetch(
      `${baseUrl}/login`,
      fetchOpts(
        'POST',
        { 'Content-Type': 'application/json' },
        JSON.stringify({
          email: testEmail,
          password: testPassword,
        })
      )
    );
    const loginData = await loginRes.json();
    const validToken = loginData.token;

    if (loginRes.status !== 200 || !isJwtFormat(validToken)) {
      record('SETUP-LOGIN', 'Login temporary test customer for JWT', false, loginRes.status, {
        responseStatus: loginData.status,
        jwtReturned: isJwtFormat(validToken),
      });
      return;
    }

    // Test 1: Missing token -> expect HTTP 401
    const missingRes = await fetch(`${baseUrl}/me`, fetchOpts('GET'));
    const missingData = await missingRes.json();
    record(
      '1',
      'GET /api/v1/auth/me (missing token -> 401)',
      missingRes.status === 401 &&
        missingData.status === 'fail' &&
        !missingData.user &&
        !hasPasswordHashField(missingData),
      missingRes.status,
      {
        responseStatus: missingData.status,
        passwordHashExposed: hasPasswordHashField(missingData),
      }
    );

    // Test 2a: Malformed token -> expect HTTP 401
    const malformedRes = await fetch(
      `${baseUrl}/me`,
      fetchOpts('GET', { Authorization: 'Bearer not.a.valid.jwt.token' })
    );
    const malformedData = await malformedRes.json();
    record(
      '2a',
      'GET /api/v1/auth/me (malformed token -> 401)',
      malformedRes.status === 401 &&
        malformedData.status === 'fail' &&
        !malformedData.user &&
        !hasPasswordHashField(malformedData),
      malformedRes.status,
      {
        responseStatus: malformedData.status,
        passwordHashExposed: hasPasswordHashField(malformedData),
      }
    );

    // Test 2b: Tampered signature / invalid token -> expect HTTP 401
    const tokenParts = validToken.split('.');
    const tamperedSig =
      tokenParts[2].slice(0, -4) + (tokenParts[2].endsWith('AAAA') ? 'BBBB' : 'AAAA');
    const tamperedToken = `${tokenParts[0]}.${tokenParts[1]}.${tamperedSig}`;
    const invalidRes = await fetch(
      `${baseUrl}/me`,
      fetchOpts('GET', { Authorization: `Bearer ${tamperedToken}` })
    );
    const invalidData = await invalidRes.json();
    record(
      '2b',
      'GET /api/v1/auth/me (invalid signature token -> 401)',
      invalidRes.status === 401 &&
        invalidData.status === 'fail' &&
        !invalidData.user &&
        !hasPasswordHashField(invalidData),
      invalidRes.status,
      {
        responseStatus: invalidData.status,
        passwordHashExposed: hasPasswordHashField(invalidData),
      }
    );

    // Test 3: Expired token -> expect HTTP 401
    const expiredToken = generateToken(
      { userId: createdUserId, role: 'customer' },
      { expiresIn: '-10s' }
    );
    const expiredRes = await fetch(
      `${baseUrl}/me`,
      fetchOpts('GET', { Authorization: `Bearer ${expiredToken}` })
    );
    const expiredData = await expiredRes.json();
    record(
      '3',
      'GET /api/v1/auth/me (expired token -> 401)',
      expiredRes.status === 401 &&
        expiredData.status === 'fail' &&
        !expiredData.user &&
        !hasPasswordHashField(expiredData),
      expiredRes.status,
      {
        responseStatus: expiredData.status,
        passwordHashExposed: hasPasswordHashField(expiredData),
      }
    );

    // Test 4: Valid login token -> expect HTTP 200 without passwordHash
    const validRes = await fetch(
      `${baseUrl}/me`,
      fetchOpts('GET', { Authorization: `Bearer ${validToken}` })
    );
    const validData = await validRes.json();
    const validHashExposed = hasPasswordHashField(validData);
    record(
      '4',
      'GET /api/v1/auth/me (valid login token -> 200, no passwordHash)',
      validRes.status === 200 &&
        validData.status === 'success' &&
        Boolean(validData.user) &&
        validData.user.role === 'customer' &&
        !validHashExposed,
      validRes.status,
      {
        responseStatus: validData.status,
        userReturned: Boolean(validData.user),
        role: validData.user ? validData.user.role : null,
        passwordHashExposed: validHashExposed,
      }
    );

    // Test 5: Case-insensitive bearer scheme -> expect HTTP 200 without passwordHash
    const lowerBearerRes = await fetch(
      `${baseUrl}/me`,
      fetchOpts('GET', { Authorization: `bearer ${validToken}` })
    );
    const lowerBearerData = await lowerBearerRes.json();
    const lowerHashExposed = hasPasswordHashField(lowerBearerData);
    record(
      '5',
      'GET /api/v1/auth/me (lowercase bearer scheme -> 200, no passwordHash)',
      lowerBearerRes.status === 200 &&
        lowerBearerData.status === 'success' &&
        Boolean(lowerBearerData.user) &&
        !lowerHashExposed,
      lowerBearerRes.status,
      {
        responseStatus: lowerBearerData.status,
        userReturned: Boolean(lowerBearerData.user),
        passwordHashExposed: lowerHashExposed,
      }
    );

    // Test 6: Inactive account -> expect HTTP 403
    if (mongoose.connection.name !== TEST_DB_NAME) {
      throw new Error('Safety abort before inactive status update: wrong database');
    }
    await User.updateOne({ _id: createdUserId }, { $set: { status: 'inactive' } });

    const inactiveRes = await fetch(
      `${baseUrl}/me`,
      fetchOpts('GET', { Authorization: `Bearer ${validToken}` })
    );
    const inactiveData = await inactiveRes.json();
    record(
      '6',
      'GET /api/v1/auth/me (inactive account -> 403)',
      inactiveRes.status === 403 &&
        inactiveData.status === 'fail' &&
        !inactiveData.user &&
        !hasPasswordHashField(inactiveData),
      inactiveRes.status,
      {
        responseStatus: inactiveData.status,
        passwordHashExposed: hasPasswordHashField(inactiveData),
      }
    );
  };

  const executionPromise = executeTests();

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

    // Ensure executeTests() is fully settled before starting cleanup
    await Promise.allSettled([executionPromise]);

    // 1. Attempt ephemeral HTTP server closure independently
    if (server) {
      try {
        await new Promise((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      } catch (serverCloseErr) {
        process.exitCode = 1;
        record('CLEANUP-SERVER', 'Close ephemeral HTTP server', false, null, {
          errorName: serverCloseErr.name,
        });
      }
    }

    // 2. Attempt single-document cleanup & verification independently
    if (
      mongoose.connection.readyState === 1 &&
      mongoose.connection.name === TEST_DB_NAME
    ) {
      try {
        let targetUserId = createdUserId;
        let recoveredByEmail = false;

        if (!targetUserId) {
          const recoveredUser = await User.findOne({ email: testEmail }).select('_id');
          if (recoveredUser && recoveredUser._id) {
            targetUserId = recoveredUser._id;
            recoveredByEmail = true;
          }
        }

        if (!targetUserId) {
          cleanupStatus = 'SKIPPED: No temporary user record found for cleanup';
        } else {
          const delResult = await User.deleteOne({ _id: targetUserId });
          cleanupDeletedCount = delResult.deletedCount || 0;
          if (cleanupDeletedCount === 1) {
            cleanupStatus = 'PASS';
            record('CLEANUP', 'Delete temporary test customer by _id', true, null, {
              deletedCount: cleanupDeletedCount,
              recoveredByEmail,
            });
          } else {
            cleanupStatus = 'FAIL';
            record('CLEANUP', 'Delete temporary test customer by _id', false, null, {
              deletedCount: cleanupDeletedCount,
              recoveredByEmail,
              reason: 'Expected cleanupDeletedCount === 1',
            });
          }
        }
      } catch (cleanupErr) {
        cleanupStatus = 'FAIL';
        record('CLEANUP', 'Delete temporary test customer by _id', false, null, {
          errorName: cleanupErr.name,
        });
      }
    } else if (createdUserId) {
      cleanupStatus = 'FAIL';
      record('CLEANUP', 'Delete temporary test customer by _id', false, null, {
        reason: 'Database disconnected or failed isolated database name guard',
      });
    } else {
      cleanupStatus = 'SKIPPED: Database guard not satisfied (no lookup or deletion performed)';
    }

    // 3. Attempt MongoDB connection closure independently
    if (mongoose.connection.readyState !== 0) {
      try {
        await mongoose.connection.close();
      } catch (dbCloseErr) {
        process.exitCode = 1;
        record('CLEANUP-DB', 'Close MongoDB connection', false, null, {
          errorName: dbCloseErr.name,
        });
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
  }
}

runJwtTests();
