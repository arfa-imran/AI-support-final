const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const config = require('../src/config/env');
const User = require('../src/models/User');
const { generateToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/middlewares/auth.middleware');
const errorHandler = require('../src/middlewares/errorHandler');

const TEST_DB_NAME = 'ai-customer-support-test';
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

const hasSensitiveErrorData = (value) =>
  /passwordhash|"stack"|mongodb|mongoservererror|validationerror|casterror/i.test(
    JSON.stringify(value)
  );

const captureErrorResponse = (error) => {
  let statusCode;
  let payload;
  errorHandler(
    error,
    {},
    {
      headersSent: false,
      status(code) {
        statusCode = code;
        return this;
      },
      json(value) {
        payload = value;
        return this;
      },
    },
    () => {
      throw new Error('Unexpected error middleware delegation');
    }
  );
  return { statusCode, payload };
};

const createUser = async (role, marker) => {
  assertTestDatabase();
  const user = await User.create({
    name: `Validation Test ${role}`,
    email: `test.validation.${role}.${marker}@example.com`,
    passwordHash: await bcrypt.hash(crypto.randomBytes(18).toString('hex'), 10),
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

const runValidationErrorTests = async () => {
  let request = null;
  let customer = null;
  let testEmail = null;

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

    const marker = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const [admin, testCustomer] = await Promise.all([
      createUser(ROLES.ADMIN, marker),
      createUser(ROLES.CUSTOMER, marker),
    ]);
    customer = testCustomer;
    testEmail = customer.email;

    const tokens = {
      admin: generateToken({ userId: admin._id, role: admin.role }),
      customer: generateToken({ userId: customer._id, role: customer.role }),
    };

    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.on('error', reject);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
    request = async (
      path,
      { token, method = 'GET', body, rawBody, query, contentType = 'application/json' } = {}
    ) => {
      assertTestDatabase();
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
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
      return { status: response.status, data };
    };

    const notFound = await request('/route-that-does-not-exist');
    record(
      'UNKNOWN-ROUTE-404',
      'Return a safe 404 envelope for unknown routes',
      notFound.status === 404 &&
        notFound.data.status === 'fail' &&
        notFound.data.message === 'Route not found' &&
        !hasSensitiveErrorData(notFound.data),
      { status: notFound.status, payload: notFound.data }
    );

    const malformedJson = await request('/orders', {
      method: 'POST',
      rawBody: '{"items":',
    });
    record(
      'MALFORMED-JSON-400',
      'Reject malformed JSON without echoing parser details',
      malformedJson.status === 400 &&
        malformedJson.data.status === 'fail' &&
        malformedJson.data.message === 'Malformed JSON request body' &&
        !hasSensitiveErrorData(malformedJson.data),
      { status: malformedJson.status, payload: malformedJson.data }
    );

    const unauthenticated = await request('/orders');
    record(
      'AUTH-401',
      'Preserve unauthenticated API rejection',
      unauthenticated.status === 401 &&
        unauthenticated.data.status === 'fail' &&
        !hasSensitiveErrorData(unauthenticated.data),
      { status: unauthenticated.status, payload: unauthenticated.data }
    );

    const invalidIdPaths = [
      '/orders/not-an-object-id',
      '/refunds/not-an-object-id',
      '/tickets/not-an-object-id',
      '/conversations/not-an-object-id',
      '/ai-actions/not-an-object-id',
      '/tickets/not-an-object-id/messages',
      '/conversations/not-an-object-id/messages',
    ];
    const invalidIdStatuses = {};
    let invalidIdResponsesSafe = true;
    for (const path of invalidIdPaths) {
      const response = await request(path, { token: tokens.customer });
      invalidIdStatuses[path] = response.status;
      invalidIdResponsesSafe =
        invalidIdResponsesSafe && !hasSensitiveErrorData(response.data);
    }
    record(
      'INVALID-OBJECTID-400',
      'Reject malformed ObjectId parameters across resource APIs',
      Object.values(invalidIdStatuses).every((status) => status === 400) &&
        invalidIdResponsesSafe,
      { statuses: invalidIdStatuses, errorPayloadsSafe: invalidIdResponsesSafe }
    );

    const invalidBodies = {
      missingOrderItems: await request('/orders', {
        token: tokens.customer,
        method: 'POST',
        body: { items: [] },
      }),
      missingRefundFields: await request('/refunds', {
        token: tokens.customer,
        method: 'POST',
        body: {},
      }),
      missingTicketSubject: await request('/tickets', {
        token: tokens.customer,
        method: 'POST',
        body: { description: 'Details without a subject' },
      }),
      invalidConversationChannel: await request('/conversations', {
        token: tokens.customer,
        method: 'POST',
        body: { channel: 42 },
      }),
      missingActionName: await request('/ai-actions', {
        token: tokens.customer,
        method: 'POST',
        body: {},
      }),
      invalidPhoneType: await request('/auth/register', {
        method: 'POST',
        body: {
          name: 'Invalid Phone',
          email: `invalid-phone-${marker}@example.com`,
          password: 'valid-password',
          phone: 42,
        },
      }),
    };
    const invalidBodyStatuses = Object.fromEntries(
      Object.entries(invalidBodies).map(([key, response]) => [key, response.status])
    );
    record(
      'INVALID-FIELDS-400',
      'Reject missing and wrong-type body fields consistently',
      Object.values(invalidBodyStatuses).every((status) => status === 400) &&
        Object.values(invalidBodies).every(
          (response) => !hasSensitiveErrorData(response.data)
        ),
      invalidBodyStatuses
    );

    const unsupportedFields = {
      order: await request('/orders', {
        token: tokens.customer,
        method: 'POST',
        body: {
          items: [],
          unexpected: true,
        },
      }),
      credential: await request('/ai-actions', {
        token: tokens.customer,
        method: 'POST',
        body: {
          actionName: 'should-not-be-accepted',
          passwordHash: 'never-echo-this',
        },
      }),
      operator: await request('/orders', {
        token: tokens.customer,
        method: 'POST',
        body: {
          items: [{ name: 'x', quantity: 1, unitPrice: 1, 'price.$gt': 0 }],
        },
      }),
      nestedCredential: await request('/conversations', {
        token: tokens.customer,
        method: 'POST',
        body: {
          metadata: { passwordHash: 'never-store-this' },
        },
      }),
    };
    const unsupportedStatuses = Object.fromEntries(
      Object.entries(unsupportedFields).map(([key, response]) => [key, response.status])
    );
    record(
      'UNSUPPORTED-FIELDS-400',
      'Reject unknown, sensitive, and operator-shaped body keys',
      Object.values(unsupportedStatuses).every((status) => status === 400) &&
        Object.values(unsupportedFields).every(
          (response) => !hasSensitiveErrorData(response.data)
        ),
      unsupportedStatuses
    );

    const unsupportedQuery = await request('/orders', {
      token: tokens.customer,
      query: { 'status[$ne]': 'cancelled' },
    });
    record(
      'UNSUPPORTED-QUERY-400',
      'Reject unknown and operator-shaped query keys',
      unsupportedQuery.status === 400 &&
        unsupportedQuery.data.status === 'fail' &&
        !hasSensitiveErrorData(unsupportedQuery.data),
      { status: unsupportedQuery.status, payload: unsupportedQuery.data }
    );

    const duplicateRegistration = await request('/auth/register', {
      method: 'POST',
      body: {
        name: 'Duplicate Account',
        email: testEmail,
        password: 'valid-password',
      },
    });
    record(
      'DUPLICATE-KEY-409',
      'Return conflict for duplicate account registration',
      duplicateRegistration.status === 409 &&
        duplicateRegistration.data.status === 'fail' &&
        !hasSensitiveErrorData(duplicateRegistration.data) &&
        !JSON.stringify(duplicateRegistration.data).includes(testEmail),
      { status: duplicateRegistration.status, payload: duplicateRegistration.data }
    );

    const forbiddenUpdate = await request('/orders/0123456789abcdef01234567/status', {
      token: tokens.customer,
      method: 'PATCH',
      body: { status: 'shipped' },
    });
    record(
      'RBAC-403',
      'Preserve staff-only status update authorization',
      forbiddenUpdate.status === 403 &&
        forbiddenUpdate.data.status === 'fail' &&
        !hasSensitiveErrorData(forbiddenUpdate.data),
      { status: forbiddenUpdate.status, payload: forbiddenUpdate.data }
    );

    const castError = captureErrorResponse(
      new mongoose.Error.CastError('ObjectId', 'private-cast-value', 'id')
    );
    const validationError = captureErrorResponse(new mongoose.Error.ValidationError());
    const duplicateKeyError = captureErrorResponse(
      Object.assign(new Error('duplicate private@example.com'), {
        code: 11000,
        keyValue: { email: 'private@example.com' },
      })
    );
    const internalError = captureErrorResponse(
      new Error('mongodb://private-connection-string')
    );
    const errorMappings = {
      cast: castError.statusCode,
      validation: validationError.statusCode,
      duplicate: duplicateKeyError.statusCode,
      internal: internalError.statusCode,
      sensitiveDetailsHidden: [
        castError.payload,
        validationError.payload,
        duplicateKeyError.payload,
        internalError.payload,
      ].every((payload) => !hasSensitiveErrorData(payload) && !JSON.stringify(payload).includes('private')),
      genericInternalMessage:
        internalError.payload.message === 'An unexpected error occurred',
    };
    record(
      'ERROR-MAPPING',
      'Map Mongoose and database errors to safe status envelopes',
      errorMappings.cast === 400 &&
        errorMappings.validation === 400 &&
        errorMappings.duplicate === 409 &&
        errorMappings.internal === 500 &&
        errorMappings.sensitiveDetailsHidden &&
        errorMappings.genericInternalMessage,
      errorMappings
    );
  } catch (error) {
    process.exitCode = 1;
    record('UNEXPECTED-ERROR', 'Run isolated validation/error-handling checks', false, {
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
        for (const id of createdIds.users) {
          assertTestDatabase();
          const deletion = await User.deleteOne({ _id: id }).maxTimeMS(5000).exec();
          deletedCounts.users += deletion.deletedCount || 0;
        }
        record(
          'EXACT-ID-CLEANUP',
          'Delete temporary users by exact _id',
          createdIds.users.length === deletedCounts.users,
          {
            expected: createdIds.users.length,
            deleted: deletedCounts.users,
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

runValidationErrorTests();
