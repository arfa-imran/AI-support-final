process.env.NODE_ENV = 'test';
process.env.CORS_ORIGINS = 'http://allowed.example.test';
process.env.RATE_LIMIT_WINDOW_MS = '60000';
process.env.API_RATE_LIMIT_MAX = '50';
process.env.AUTH_RATE_LIMIT_MAX = '2';
process.env.AI_ACTION_RATE_LIMIT_MAX = '2';

const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');
const { normalizeError } = require('../src/middlewares/errorHandler');
const { parseEnvironment } = require('../src/config/env');

const TEST_DB_NAME = 'ai-customer-support-test';
const TEST_PASSWORD = `Task18-${crypto.randomBytes(12).toString('hex')}`;
const ALLOWED_ORIGIN = 'http://allowed.example.test';
const REQUEST_TIMEOUT_MS = 5000;
const CLOSE_TIMEOUT_MS = 3000;

const results = [];
const createdIds = { users: [] };
const deletedCounts = { users: 0 };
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

const hasSensitiveOutput = (value) => {
  const serialized = JSON.stringify(value).toLowerCase();
  const configuredSecrets = [config.jwtSecret, config.mongodbUri]
    .filter(Boolean)
    .map((secret) => secret.toLowerCase());
  return (
    /passwordhash|"stack"|mongodb|mongoservererror|validationerror|casterror/i.test(
      serialized
    ) || configuredSecrets.some((secret) => serialized.includes(secret))
  );
};

const parseFailsSafely = (environment) => {
  try {
    parseEnvironment(environment);
    return false;
  } catch (error) {
    return (
      error instanceof Error &&
      !JSON.stringify({ message: error.message }).includes('private-env-value')
    );
  }
};

const createUser = async (role, marker) => {
  assertTestDatabase();
  const user = await User.create({
    name: `Security Test ${role}`,
    email: `test.security.${role}.${marker}@example.com`,
    passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
    role,
    status: 'active',
  });
  createdIds.users.push(user._id);
  return user;
};

const requestUrl = (baseUrl, path, query) => {
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(query || {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
};

const runSecurityHardeningTests = async () => {
  let request = null;

  try {
    const validDevelopment = parseEnvironment({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://localhost:27017/support-dev',
      JWT_SECRET: 'local-development-secret',
    });
    const validProduction = parseEnvironment({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb+srv://user:private-env-value@cluster.example.test/support',
      JWT_SECRET: 'p'.repeat(40),
      CORS_ORIGINS: 'https://support.example.test',
    });
    const validTestDefaults = parseEnvironment({ NODE_ENV: 'test' });
    const envChecks = {
      missingRequiredDevelopmentValues: parseFailsSafely({ NODE_ENV: 'development' }),
      invalidMongoUri: parseFailsSafely({
        NODE_ENV: 'development',
        MONGODB_URI: 'https://not-a-database.example',
        JWT_SECRET: 'local-development-secret',
      }),
      weakProductionSecret: parseFailsSafely({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://localhost:27017/support',
        JWT_SECRET: 'too-short',
        CORS_ORIGINS: 'https://support.example.test',
      }),
      sampleSecretRejected: parseFailsSafely({
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://localhost:27017/support',
        JWT_SECRET: 'GENERATE_A_UNIQUE_RANDOM_SECRET_32_CHARS_MINIMUM',
      }),
      missingProductionCors: parseFailsSafely({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://localhost:27017/support',
        JWT_SECRET: 'p'.repeat(40),
      }),
      wildcardCorsRejected: parseFailsSafely({
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://localhost:27017/support',
        JWT_SECRET: 'local-development-secret',
        CORS_ORIGINS: '*',
      }),
      invalidRateLimitRejected: parseFailsSafely({
        NODE_ENV: 'test',
        API_RATE_LIMIT_MAX: '0',
      }),
      safeDevelopmentDefaults:
        validDevelopment.port === 5000 &&
        validDevelopment.corsOrigins.includes('http://localhost:3000') &&
        validDevelopment.rateLimits.apiMax === 100,
      productionAcceptsExplicitConfiguration:
        validProduction.nodeEnv === 'production' &&
        validProduction.corsOrigins[0] === 'https://support.example.test',
      testModeDoesNotInventSecrets:
        validTestDefaults.nodeEnv === 'test' &&
        validTestDefaults.mongodbUri === '' &&
        validTestDefaults.jwtSecret === '',
      noSecretInValidationMessages: parseFailsSafely({
        NODE_ENV: 'development',
        MONGODB_URI: 'private-env-value',
        JWT_SECRET: 'private-env-value',
      }),
    };
    record(
      'ENV-VALIDATION',
      'Validate environment requirements and safe defaults',
      Object.values(envChecks).every(Boolean),
      envChecks
    );

    if (!config.mongodbUri) throw new Error('MONGODB_URI is not configured');
    if (!config.jwtSecret) throw new Error('JWT_SECRET is not configured');
    await mongoose.connect(config.mongodbUri, {
      dbName: TEST_DB_NAME,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 8000,
    });
    assertTestDatabase();
    databaseVerified = true;

    const marker = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const [admin, customer] = await Promise.all([
      createUser(ROLES.ADMIN, marker),
      createUser(ROLES.CUSTOMER, marker),
    ]);
    const adminToken = generateToken({ userId: admin._id, role: admin.role });
    const customerToken = generateToken({
      userId: customer._id,
      role: customer.role,
    });

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
    request = async (
      path,
      {
        token,
        method = 'GET',
        body,
        rawBody,
        query,
        origin,
        contentType = 'application/json',
      } = {}
    ) => {
      assertTestDatabase();
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (origin) headers.Origin = origin;
      const hasBody = body !== undefined || rawBody !== undefined;
      if (hasBody) headers['Content-Type'] = contentType;
      const response = await fetch(requestUrl(baseUrl, path, query), {
        method,
        headers,
        ...(hasBody
          ? {
              body:
                rawBody !== undefined
                  ? rawBody
                  : typeof body === 'string'
                    ? body
                    : JSON.stringify(body),
            }
          : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      let data;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (error) {
        data = { unparsedResponse: true };
      }
      return { status: response.status, headers: response.headers, data };
    };

    const allowedCors = await request('/health', { origin: ALLOWED_ORIGIN });
    const deniedCors = await request('/health', { origin: 'https://blocked.example.test' });
    record(
      'CORS-ALLOWLIST',
      'Allow configured origin and reject disallowed origin',
      allowedCors.status === 200 &&
        allowedCors.headers.get('access-control-allow-origin') === ALLOWED_ORIGIN &&
        deniedCors.status === 403 &&
        deniedCors.data.status === 'fail' &&
        deniedCors.data.message === normalizeError({ statusCode: 403 }).message &&
        !hasSensitiveOutput(deniedCors.data),
      {
        allowedStatus: allowedCors.status,
        allowOriginHeader: allowedCors.headers.get('access-control-allow-origin'),
        deniedStatus: deniedCors.status,
        deniedPayload: deniedCors.data,
      }
    );

    const oversizedBody = await request('/orders', {
      method: 'POST',
      rawBody: JSON.stringify({ items: [{ note: 'x'.repeat(1024 * 101) }] }),
    });
    record(
      'SECURITY-HEADERS-BODY-LIMIT',
      'Set baseline headers and enforce the shared 100 KB body limit',
      allowedCors.headers.get('x-content-type-options') === 'nosniff' &&
        allowedCors.headers.get('x-frame-options') === 'DENY' &&
        allowedCors.headers.get('referrer-policy') === 'no-referrer' &&
        allowedCors.headers.get('x-powered-by') === null &&
        oversizedBody.status === 413 &&
        !hasSensitiveOutput(oversizedBody.data),
      {
        nosniff: allowedCors.headers.get('x-content-type-options'),
        frameOptions: allowedCors.headers.get('x-frame-options'),
        referrerPolicy: allowedCors.headers.get('referrer-policy'),
        expressSignatureHidden: allowedCors.headers.get('x-powered-by') === null,
        oversizedBodyStatus: oversizedBody.status,
      }
    );

    const unauthenticated = await request('/orders');
    const missingOrderId = new mongoose.Types.ObjectId().toString();
    const forbiddenUpdate = await request(`/orders/${missingOrderId}/status`, {
      token: customerToken,
      method: 'PATCH',
      body: { status: 'shipped' },
    });
    const staffUpdate = await request(`/orders/${missingOrderId}/status`, {
      token: adminToken,
      method: 'PATCH',
      body: { status: 'shipped' },
    });
    record(
      'AUTH-RBAC-PRESERVED',
      'Keep authentication and staff-only RBAC behavior intact',
      unauthenticated.status === 401 &&
        forbiddenUpdate.status === 403 &&
        staffUpdate.status === 404 &&
        !hasSensitiveOutput(unauthenticated.data) &&
        !hasSensitiveOutput(forbiddenUpdate.data) &&
        !hasSensitiveOutput(staffUpdate.data),
      {
        unauthenticatedStatus: unauthenticated.status,
        customerForbiddenStatus: forbiddenUpdate.status,
        adminReachedResourceStatus: staffUpdate.status,
        errorPayloadsSafe:
          !hasSensitiveOutput(unauthenticated.data) &&
          !hasSensitiveOutput(forbiddenUpdate.data) &&
          !hasSensitiveOutput(staffUpdate.data),
      }
    );

    const loginRequest = () =>
      request('/auth/login', {
        method: 'POST',
        body: { email: customer.email, password: TEST_PASSWORD },
      });
    const loginResponses = [await loginRequest(), await loginRequest(), await loginRequest()];
    const authRateLimited = loginResponses[2];
    record(
      'AUTH-RATE-LIMIT-429',
      'Apply stricter register/login limit with safe 429 response',
      loginResponses[0].status === 200 &&
        loginResponses[1].status === 200 &&
        loginResponses[2].status === 429 &&
        loginResponses[0].data.user &&
        !hasSensitiveOutput(loginResponses[0].data) &&
        authRateLimited.data.status === normalizeError({ statusCode: 429 }).status &&
        authRateLimited.data.message === normalizeError({ statusCode: 429 }).message &&
        !hasSensitiveOutput(authRateLimited.data) &&
        Number(authRateLimited.headers.get('retry-after')) >= 1,
      {
        statuses: loginResponses.map((response) => response.status),
        safeLoginUser: Boolean(loginResponses[0].data.user),
        passwordHashOrSecretFound: hasSensitiveOutput(loginResponses[0].data),
        retryAfter: authRateLimited.headers.get('retry-after'),
      }
    );

    const actionRequest = () =>
      request('/ai-actions', {
        token: customerToken,
        method: 'POST',
        body: {},
      });
    const actionResponses = [
      await actionRequest(),
      await actionRequest(),
      await actionRequest(),
    ];
    record(
      'AI-ACTION-RATE-LIMIT-429',
      'Apply a stricter limit to AI action-log creation',
      actionResponses[0].status === 400 &&
        actionResponses[1].status === 400 &&
        actionResponses[2].status === 429 &&
        actionResponses[2].data.status === 'fail' &&
        actionResponses[2].data.message === normalizeError({ statusCode: 429 }).message &&
        Number(actionResponses[2].headers.get('retry-after')) >= 1 &&
        actionResponses.every((response) => !hasSensitiveOutput(response.data)),
      {
        statuses: actionResponses.map((response) => response.status),
        retryAfter: actionResponses[2].headers.get('retry-after'),
        errorPayloadsSafe: actionResponses.every(
          (response) => !hasSensitiveOutput(response.data)
        ),
      }
    );

    const generalStatuses = [];
    let generalRateLimitResponse = null;
    for (let attempt = 0; attempt <= config.rateLimits.apiMax; attempt += 1) {
      const response = await request('/health');
      if (response.status === 429) {
        generalRateLimitResponse = response;
        break;
      }
      generalStatuses.push(response.status);
    }
    record(
      'API-RATE-LIMIT-429',
      'Apply the general API per-client limit',
      generalStatuses.length > 0 &&
        generalStatuses.every((status) => status === 200) &&
        Boolean(generalRateLimitResponse) &&
        generalRateLimitResponse.data.status === 'fail' &&
        generalRateLimitResponse.data.message === normalizeError({ statusCode: 429 }).message &&
        !hasSensitiveOutput(generalRateLimitResponse.data) &&
        Number(generalRateLimitResponse.headers.get('retry-after')) >= 1,
      {
        allowedRequests: generalStatuses.length,
        finalStatus: generalRateLimitResponse && generalRateLimitResponse.status,
        retryAfter: generalRateLimitResponse &&
          generalRateLimitResponse.headers.get('retry-after'),
      }
    );
  } catch (error) {
    process.exitCode = 1;
    record('UNEXPECTED-ERROR', 'Run isolated security-hardening suite', false, {
      name: error.name,
      message: 'Test operation failed',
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
        const cleanupErrors = [];
        for (const id of createdIds.users) {
          try {
            assertTestDatabase();
            const deletion = await User.deleteOne({ _id: id }).maxTimeMS(5000).exec();
            deletedCounts.users += deletion.deletedCount || 0;
          } catch (error) {
            cleanupErrors.push(error.name);
          }
        }
        record(
          'EXACT-ID-CLEANUP',
          'Delete temporary users by exact _id',
          createdIds.users.length === deletedCounts.users && cleanupErrors.length === 0,
          {
            expected: createdIds.users.length,
            deleted: deletedCounts.users,
            cleanupErrors,
          }
        );
      } catch (error) {
        process.exitCode = 1;
        record('EXACT-ID-CLEANUP', 'Delete temporary users by exact _id', false, {
          expected: createdIds.users.length,
          deleted: deletedCounts.users,
          errorName: error.name,
          message: 'Exact-ID cleanup failed',
        });
      }
    } else if (databaseVerified) {
      process.exitCode = 1;
      record('EXACT-ID-CLEANUP', 'Delete temporary users by exact _id', false, {
        reason: 'Database connection unavailable for cleanup',
        expected: createdIds.users.length,
        deleted: deletedCounts.users,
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

runSecurityHardeningTests();
