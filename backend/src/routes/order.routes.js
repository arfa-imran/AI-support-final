const express = require('express');
const {
  createOrder,
  listOrders,
  getOrderById,
  updateOrderStatus,
} = require('../controllers/order.controller');
const { authenticate, authorizeRoles, ROLES } = require('../middlewares/auth.middleware');
const {
  validateBodyFields,
  validateQueryFields,
} = require('../middlewares/requestValidation');

const router = express.Router();

// Protect all order endpoints with JWT authentication
router.use(authenticate);

/**
 * @route   POST /api/v1/orders
 * @desc    Create a new order
 * @access  Private
 */
router.post(
  '/',
  validateQueryFields([]),
  validateBodyFields(['items', 'currency', 'notes']),
  createOrder
);

/**
 * @route   GET /api/v1/orders
 * @desc    List orders (scoped by role, with optional status filter & pagination)
 * @access  Private
 */
router.get(
  '/',
  validateQueryFields([
    'status',
    'currency',
    'minTotal',
    'maxTotal',
    'from',
    'to',
    'search',
    'page',
    'limit',
    'sort',
  ]),
  listOrders
);

/**
 * @route   GET /api/v1/orders/:id
 * @desc    View a single order by ID
 * @access  Private (Owner customer or Admin/Agent)
 */
router.get('/:id', validateQueryFields([]), getOrderById);

/**
 * @route   PATCH /api/v1/orders/:id/status
 * @desc    Update order status
 * @access  Private (Admin, Agent)
 */
router.patch(
  '/:id/status',
  authorizeRoles(ROLES.ADMIN, ROLES.AGENT),
  validateQueryFields([]),
  validateBodyFields(['status']),
  updateOrderStatus
);

module.exports = router;
