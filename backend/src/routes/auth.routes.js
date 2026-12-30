const express = require('express');
const { register, login, getMe } = require('../controllers/auth.controller');
const { authenticate } = require('../middlewares/auth.middleware');
const {
  validateBodyFields,
  validateQueryFields,
} = require('../middlewares/requestValidation');
const { authRateLimiter } = require('../middlewares/rateLimit');

const router = express.Router();

/**
 * @route   POST /api/v1/auth/register
 * @desc    Register a new customer account
 * @access  Public
 */
router.post(
  '/register',
  authRateLimiter,
  validateQueryFields([]),
  validateBodyFields(['name', 'email', 'password', 'phone']),
  register
);

/**
 * @route   POST /api/v1/auth/login
 * @desc    Authenticate user and issue JWT token
 * @access  Public
 */
router.post(
  '/login',
  authRateLimiter,
  validateQueryFields([]),
  validateBodyFields(['email', 'password']),
  login
);

/**
 * @route   GET /api/v1/auth/me
 * @desc    Get current authenticated user profile
 * @access  Private
 */
router.get('/me', authenticate, validateQueryFields([]), getMe);

module.exports = router;
