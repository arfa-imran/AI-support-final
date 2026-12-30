const express = require('express');
const {
  submitRefund,
  listRefunds,
  getRefundById,
  updateRefundStatus,
} = require('../controllers/refund.controller');
const { authenticate, authorizeRoles, ROLES } = require('../middlewares/auth.middleware');
const {
  validateBodyFields,
  validateQueryFields,
} = require('../middlewares/requestValidation');

const router = express.Router();

// Protect all refund endpoints with JWT authentication
router.use(authenticate);

/**
 * @route   POST /api/v1/refunds
 * @desc    Submit a refund request
 * @access  Private
 */
router.post(
  '/',
  validateQueryFields([]),
  validateBodyFields(['orderId', 'amount', 'reason']),
  submitRefund
);

/**
 * @route   GET /api/v1/refunds
 * @desc    List refunds (scoped by role, with optional status filter & pagination)
 * @access  Private
 */
router.get(
  '/',
  validateQueryFields([
    'status',
    'orderId',
    'currency',
    'minAmount',
    'maxAmount',
    'from',
    'to',
    'search',
    'page',
    'limit',
    'sort',
  ]),
  listRefunds
);

/**
 * @route   GET /api/v1/refunds/:id
 * @desc    View a single refund by ID
 * @access  Private (Owner customer or Admin/Agent)
 */
router.get('/:id', validateQueryFields([]), getRefundById);

/**
 * @route   PATCH /api/v1/refunds/:id/status
 * @desc    Update refund status
 * @access  Private (Admin, Agent)
 */
router.patch(
  '/:id/status',
  authorizeRoles(ROLES.ADMIN, ROLES.AGENT),
  validateQueryFields([]),
  validateBodyFields(['status', 'reviewNotes']),
  updateRefundStatus
);

module.exports = router;
