const dotenv = require('dotenv');

dotenv.config();

const DEFAULT_DEVELOPMENT_CORS_ORIGINS = Object.freeze([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

const parseInteger = (value, field, defaultValue, minimum, maximum) => {
  if (value === undefined || value === '') return defaultValue;
  const normalized = String(value);
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`${field} must be an integer between ${minimum} and ${maximum}`);
  }
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${field} must be an integer between ${minimum} and ${maximum}`);
  }
  return parsed;
};

const parseCorsOrigins = (value, nodeEnv) => {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error('CORS_ORIGINS must be a comma-separated string');
  }
  if (value === undefined || value.trim() === '') {
    if (nodeEnv === 'production') {
      throw new Error('CORS_ORIGINS is required in production');
    }
    return nodeEnv === 'development' ? [...DEFAULT_DEVELOPMENT_CORS_ORIGINS] : [];
  }

  const entries = value.split(',').map((origin) => origin.trim());
  if (entries.some((origin) => !origin || origin === '*')) {
    throw new Error('CORS_ORIGINS must be a comma-separated list of explicit origins');
  }

  const origins = [];
  for (const origin of entries) {
    if (origin.includes('*')) {
      throw new Error('CORS_ORIGINS entries must be explicit origins');
    }
    let parsed;
    try {
      parsed = new URL(origin);
    } catch (error) {
      throw new Error('CORS_ORIGINS contains an invalid origin');
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      (parsed.pathname !== '/' && parsed.pathname !== '') ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error('CORS_ORIGINS entries must be HTTP or HTTPS origins without paths');
    }
    origins.push(parsed.origin);
  }

  return [...new Set(origins)];
};

const isMongoUri = (value) => {
  if (typeof value !== 'string' || !value || /[\s<>]/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (
      ['mongodb:', 'mongodb+srv:'].includes(parsed.protocol) &&
      Boolean(parsed.hostname)
    );
  } catch (error) {
    return false;
  }
};

const parseEnvironment = (environment = process.env) => {
  const nodeEnv = String(environment.NODE_ENV || 'development').trim().toLowerCase();
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error('NODE_ENV must be development, test, or production');
  }

  const port = parseInteger(environment.PORT, 'PORT', 5000, 1, 65535);
  const mongodbUri =
    typeof environment.MONGODB_URI === 'string' ? environment.MONGODB_URI.trim() : '';
  const jwtSecret =
    typeof environment.JWT_SECRET === 'string' ? environment.JWT_SECRET.trim() : '';

  if (nodeEnv !== 'test') {
    if (!mongodbUri) throw new Error('MONGODB_URI is required outside test mode');
    if (
      !jwtSecret ||
      /^(?:secret|changeme|your_|replace_|generate_|placeholder|example)/i.test(jwtSecret)
    ) {
      throw new Error('JWT_SECRET must be explicitly configured outside test mode');
    }
    if (nodeEnv === 'production' && jwtSecret.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters in production');
    }
  }
  if (mongodbUri && !isMongoUri(mongodbUri)) {
    throw new Error('MONGODB_URI must be a valid mongodb:// or mongodb+srv:// URI');
  }

  const jwtExpiresIn = String(environment.JWT_EXPIRES_IN || '7d').trim();
  if (!/^(?:\d+|\d+\s*[smhdwy])$/i.test(jwtExpiresIn)) {
    throw new Error('JWT_EXPIRES_IN must be an integer duration with a supported unit');
  }

  const corsOrigins = parseCorsOrigins(environment.CORS_ORIGINS, nodeEnv);
  const rateLimitWindowMs = parseInteger(
    environment.RATE_LIMIT_WINDOW_MS,
    'RATE_LIMIT_WINDOW_MS',
    900000,
    1000,
    86400000
  );
  const apiRateLimitMax = parseInteger(
    environment.API_RATE_LIMIT_MAX,
    'API_RATE_LIMIT_MAX',
    100,
    1,
    100000
  );
  const authRateLimitMax = parseInteger(
    environment.AUTH_RATE_LIMIT_MAX,
    'AUTH_RATE_LIMIT_MAX',
    10,
    1,
    10000
  );
  const aiActionRateLimitMax = parseInteger(
    environment.AI_ACTION_RATE_LIMIT_MAX,
    'AI_ACTION_RATE_LIMIT_MAX',
    30,
    1,
    10000
  );

  return {
    port,
    nodeEnv,
    mongodbUri,
    jwtSecret,
    jwtExpiresIn,
    corsOrigins,
    bodyLimit: '100kb',
    rateLimits: {
      windowMs: rateLimitWindowMs,
      apiMax: apiRateLimitMax,
      authMax: authRateLimitMax,
      aiActionMax: aiActionRateLimitMax,
    },
  };
};

module.exports = {
  ...parseEnvironment(),
  parseEnvironment,
  parseCorsOrigins,
  DEFAULT_DEVELOPMENT_CORS_ORIGINS,
};
