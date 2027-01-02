const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { generateToken } = require('../utils/jwt');

const EMAIL_REGEX = /^\S+@\S+\.\S+$/;
const MIN_PASSWORD_LENGTH = 6;
const SALT_ROUNDS = 10;

/**
 * Format safe user data for API responses (never includes passwordHash).
 */
const formatSafeUser = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  status: user.status,
  createdAt: user.createdAt,
});

/**
 * Sign a JWT token for an authenticated user.
 */
const signAuthToken = (user) => {
  return generateToken({ userId: user._id, role: user.role });
};

/**
 * @desc    Register a new customer user
 * @route   POST /api/v1/auth/register
 * @access  Public
 */
const register = async (req, res, next) => {
  try {
    const { name, email, password, phone } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'Name is required',
      });
    }

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: 'Please provide a valid email address',
      });
    }

    if (!password || typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        status: 'fail',
        message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
      });
    }
    if (phone !== undefined && phone !== null && typeof phone !== 'string') {
      return res.status(400).json({
        status: 'fail',
        message: 'Phone must be a string or null',
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({
        status: 'fail',
        message: 'An account with this email already exists',
      });
    }

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    // Explicitly assign 'customer' role; never accept role from public registration payload
    const user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      ...(typeof phone === 'string' && phone.trim() ? { phone: phone.trim() } : {}),
      passwordHash,
      role: 'customer',
      status: 'active',
    });

    const token = signAuthToken(user);

    return res.status(201).json({
      status: 'success',
      message: 'User registered successfully',
      token,
      user: formatSafeUser(user),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        status: 'fail',
        message: 'An account with this email already exists',
      });
    }
    return next(error);
  }
};

/**
 * @desc    Authenticate user and return JWT
 * @route   POST /api/v1/auth/login
 * @access  Public
 */
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: 'Please provide a valid email address',
      });
    }

    if (!password || typeof password !== 'string') {
      return res.status(400).json({
        status: 'fail',
        message: 'Password is required',
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');
    if (!user) {
      return res.status(401).json({
        status: 'fail',
        message: 'Invalid email or password',
      });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        status: 'fail',
        message: 'Account is inactive. Please contact support.',
      });
    }

    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      return res.status(401).json({
        status: 'fail',
        message: 'Invalid email or password',
      });
    }

    const token = signAuthToken(user);

    return res.status(200).json({
      status: 'success',
      message: 'Login successful',
      token,
      user: formatSafeUser(user),
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    Get current authenticated user profile
 * @route   GET /api/v1/auth/me
 * @access  Private
 */
const getMe = async (req, res, next) => {
  try {
    return res.status(200).json({
      status: 'success',
      user: formatSafeUser(req.user),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  register,
  login,
  getMe,
};
