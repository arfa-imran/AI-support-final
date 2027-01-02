const jwt = require('jsonwebtoken');
const config = require('../config/env');

/**
 * Ensure JWT secret is configured before signing or verifying tokens.
 */
const ensureJwtSecret = () => {
  if (!config.jwtSecret) {
    const err = new Error('Server authentication configuration error');
    err.statusCode = 500;
    err.status = 'error';
    throw err;
  }
};

/**
 * Generate a signed JWT token.
 * @param {Object} payload - Token claims (e.g., { userId, role })
 * @param {Object} [options={}] - Optional jwt.sign overrides
 * @returns {string} Signed JWT
 */
const generateToken = (payload, options = {}) => {
  ensureJwtSecret();
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
    ...options,
    algorithm: 'HS256',
  });
};

/**
 * Verify a JWT token's signature and expiration.
 * @param {string} token - Raw JWT string
 * @returns {Object} Decoded token payload
 */
const verifyToken = (token) => {
  ensureJwtSecret();
  return jwt.verify(token, config.jwtSecret, {
    algorithms: ['HS256'],
  });
};

module.exports = {
  generateToken,
  verifyToken,
};
