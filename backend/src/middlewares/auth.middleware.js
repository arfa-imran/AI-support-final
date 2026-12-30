const User = require('../models/User');
const { verifyToken } = require('../utils/jwt');

/**
 * Authenticate requests using a Bearer JWT token.
 * Attaches safe user info to req.user.
 */
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      return res.status(401).json({
        status: 'fail',
        message: 'Authentication required. Please provide a Bearer token.',
      });
    }

    const parts = authHeader.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
      return res.status(401).json({
        status: 'fail',
        message: 'Invalid authorization header format. Expected: Bearer <token>.',
      });
    }

    const token = parts[1];

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({
          status: 'fail',
          message: 'Token has expired. Please log in again.',
        });
      }
      if (err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError') {
        return res.status(401).json({
          status: 'fail',
          message: 'Invalid authentication token.',
        });
      }
      return res.status(500).json({
        status: 'error',
        message: 'Authentication service is unavailable.',
      });
    }

    if (!decoded || !decoded.userId) {
      return res.status(401).json({
        status: 'fail',
        message: 'Invalid authentication token payload.',
      });
    }

    let user;
    try {
      user = await User.findById(decoded.userId).select('name email phone role status createdAt');
    } catch (dbErr) {
      if (dbErr.name === 'CastError') {
        return res.status(401).json({
          status: 'fail',
          message: 'Invalid authentication token.',
        });
      }
      return res.status(500).json({
        status: 'error',
        message: 'Unable to verify authentication at this time.',
      });
    }

    if (!user) {
      return res.status(401).json({
        status: 'fail',
        message: 'User belonging to this token no longer exists.',
      });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        status: 'fail',
        message: 'Account is inactive. Please contact support.',
      });
    }

    req.user = {
      _id: user._id,
      id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      createdAt: user.createdAt,
    };

    return next();
  } catch (error) {
    return res.status(500).json({
      status: 'error',
      message: 'Authentication processing error.',
    });
  }
};

/**
 * Centralized role definitions aligned with User.role schema enum.
 */
const ROLES = Object.freeze({
  ADMIN: 'admin',
  AGENT: 'agent',
  CUSTOMER: 'customer',
});

const VALID_ROLES = new Set(Object.values(ROLES));

/**
 * Authorize requests based on allowed user roles.
 * Must be used after authenticate middleware.
 * Supports variadic role arguments or arrays of roles.
 * @param {...(string|string[])} roles - Allowed role names
 */
const authorizeRoles = (...roles) => {
  const flattenedRoles = roles.flat(Infinity);

  if (flattenedRoles.length === 0) {
    throw new Error('authorizeRoles requires at least one allowed role');
  }

  const allowedRoleSet = new Set(
    flattenedRoles.map((role) => {
      if (typeof role !== 'string' || !role.trim()) {
        throw new Error('authorizeRoles received a non-string or empty role');
      }
      const normalized = role.trim().toLowerCase();
      if (!VALID_ROLES.has(normalized)) {
        throw new Error(`Invalid role specified in authorizeRoles: "${role}"`);
      }
      return normalized;
    })
  );

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        status: 'fail',
        message: 'Authentication required.',
      });
    }

    const userRole =
      typeof req.user.role === 'string' ? req.user.role.trim().toLowerCase() : '';

    if (!allowedRoleSet.has(userRole)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You do not have permission to perform this action.',
      });
    }

    return next();
  };
};

// Reusable role-specific middleware wrappers
const requireAdmin = authorizeRoles(ROLES.ADMIN);
const requireAgent = authorizeRoles(ROLES.AGENT);
const requireCustomer = authorizeRoles(ROLES.CUSTOMER);

module.exports = {
  ROLES,
  authenticate,
  authorizeRoles,
  requireAdmin,
  requireAgent,
  requireCustomer,
};
