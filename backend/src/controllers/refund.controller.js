const mongoose = require('mongoose');
const Order = require('../models/Order');
const Refund = require('../models/Refund');
const logAiAction = require('../services/logAiAction');
const { REFUND_STATUSES } = require('../models/Refund');
const { ROLES } = require('../middlewares/auth.middleware');
const {
  normalizeRefundAmount,
  validateRefundableOrder,
  hasRefundCapacity,
} = require('../services/refundPolicy');
const {
  rejectUnknownQueryParams,
  parsePagination,
  createPaginationMeta,
  parseEnumFilter,
  parseObjectIdFilter,
  parseSearch,
  parseDateRange,
  parseAmountRange,
} = require('../utils/queryPagination');

const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  pending: ['approved', 'rejected'],
  approved: ['processed'],
  rejected: [],
  processed: [],
});

/**
 * @desc    Submit a refund request for an order
 * @route   POST /api/v1/refunds
 * @access  Private
 */
const submitRefund = async (req, res, next) => {
  try {
    const { orderId, amount, reason } = req.body || {};

    if (!orderId || typeof orderId !== 'string' || !mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Valid orderId is required',
      });
    }

    if (typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'Refund reason is required',
      });
    }

    const amountValidation = normalizeRefundAmount(amount);
    if (amountValidation.error) {
      return res.status(400).json({
        status: 'fail',
        message: amountValidation.error,
      });
    }
    const { amountCents, normalizedAmount } = amountValidation;

    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({
        status: 'fail',
        message: 'Order not found',
      });
    }

    if (req.user.role === ROLES.CUSTOMER && String(order.user) !== String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You do not have permission to request a refund for this order',
      });
    }

    const orderValidationError = validateRefundableOrder(order);
    if (orderValidationError.error) {
      return res.status(400).json({
        status: 'fail',
        message: orderValidationError.error,
      });
    }

    const existingRefunds = await Refund.find({
      order: order._id,
      status: { $in: ['pending', 'approved', 'processed'] },
    }).select('amount');

    if (!hasRefundCapacity(order, existingRefunds, amountCents)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Total refund amount exceeds the order total',
      });
    }

    const refund = await Refund.create({
      order: order._id,
      user: req.user._id,
      amount: normalizedAmount,
      currency: order.currency || 'USD',
      reason: reason.trim(),
      status: 'pending',
      reviewedBy: null,
      reviewNotes: null,
    });

    await logAiAction({
      actor: req.user._id,
      actorRole: req.user.role,
      actionName: 'Refund requested',
      category: 'refund',
      targetType: 'refund',
      targetId: refund._id,
      detail: `${refund.amount} ${refund.currency} for order ${order._id}, waiting for staff review`,
    });

    return res.status(201).json({
      status: 'success',
      message: 'Refund request submitted successfully',
      refund,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    List refunds (customers see only their own; admin/agent see all)
 * @route   GET /api/v1/refunds
 * @access  Private
 */
const listRefunds = async (req, res, next) => {
  try {
    const query = req.query || {};
    const allowedParams = new Set([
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
    ]);
    const allowedQuery = rejectUnknownQueryParams(query, allowedParams);
    if (allowedQuery.error) {
      return res.status(400).json({ status: 'fail', message: allowedQuery.error });
    }

    const pagination = parsePagination(query, {
      sortFields: new Set(['createdAt', 'updatedAt', 'amount', 'status']),
      defaultSort: '-createdAt',
    });
    if (pagination.error) {
      return res.status(400).json({ status: 'fail', message: pagination.error });
    }
    const statusResult = parseEnumFilter(query.status, 'status', REFUND_STATUSES);
    if (statusResult.error) {
      return res.status(400).json({ status: 'fail', message: statusResult.error });
    }
    const orderIdResult = parseObjectIdFilter(query.orderId, 'orderId');
    if (orderIdResult.error) {
      return res.status(400).json({ status: 'fail', message: orderIdResult.error });
    }
    const dateRange = parseDateRange(query);
    if (dateRange.error) {
      return res.status(400).json({ status: 'fail', message: dateRange.error });
    }
    const amountRange = parseAmountRange(query, 'minAmount', 'maxAmount');
    if (amountRange.error) {
      return res.status(400).json({ status: 'fail', message: amountRange.error });
    }
    const search = parseSearch(query.search);
    if (search.error) {
      return res.status(400).json({ status: 'fail', message: search.error });
    }

    const filter = {};
    if (req.user.role === ROLES.CUSTOMER) {
      filter.user = req.user._id;
    }

    if (statusResult.value) filter.status = statusResult.value;
    if (orderIdResult.value) filter.order = orderIdResult.value;
    if (dateRange.value.createdAt) filter.createdAt = dateRange.value.createdAt;
    if (amountRange.value) filter.amount = amountRange.value;

    if (query.currency !== undefined && query.currency !== '') {
      if (typeof query.currency !== 'string' || !/^[A-Za-z]{3}$/.test(query.currency.trim())) {
        return res.status(400).json({
          status: 'fail',
          message: 'currency must be a 3-letter ISO code',
        });
      }
      filter.currency = query.currency.trim().toUpperCase();
    }

    if (search.value) {
      filter.reason = search.value;
    }

    const [refunds, total] = await Promise.all([
      Refund.find(filter)
        .sort(pagination.value.sort)
        .skip(pagination.value.skip)
        .limit(pagination.value.limit)
        .populate('user', 'name email role')
        .populate('order', 'totalAmount currency status')
        .populate('reviewedBy', 'name email role'),
      Refund.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: 'success',
      results: refunds.length,
      pagination: createPaginationMeta(
        pagination.value.page,
        pagination.value.limit,
        total
      ),
      refunds,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    Get a single refund by ID
 * @route   GET /api/v1/refunds/:id
 * @access  Private (Owner customer or Admin/Agent)
 */
const getRefundById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid refund ID format',
      });
    }

    const refund = await Refund.findById(id)
      .populate('user', 'name email role')
      .populate('order', 'totalAmount currency status')
      .populate('reviewedBy', 'name email role');

    if (!refund) {
      return res.status(404).json({
        status: 'fail',
        message: 'Refund not found',
      });
    }

    const ownerId =
      refund.user && refund.user._id ? String(refund.user._id) : String(refund.user);

    if (req.user.role === ROLES.CUSTOMER && ownerId !== String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You do not have permission to view this refund',
      });
    }

    return res.status(200).json({
      status: 'success',
      refund,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    Update a refund's status (admin/agent only)
 * @route   PATCH /api/v1/refunds/:id/status
 * @access  Private (Admin, Agent)
 */
const updateRefundStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status: nextStatusRaw, reviewNotes } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid refund ID format',
      });
    }

    if (typeof nextStatusRaw !== 'string' || !REFUND_STATUSES.includes(nextStatusRaw.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: `Invalid status. Allowed values: ${REFUND_STATUSES.join(', ')}`,
      });
    }

    let normalizedReviewNotes;
    if (reviewNotes !== undefined) {
      if (reviewNotes !== null && typeof reviewNotes !== 'string') {
        return res.status(400).json({
          status: 'fail',
          message: 'reviewNotes must be a string',
        });
      }
      normalizedReviewNotes = typeof reviewNotes === 'string' ? reviewNotes.trim() || null : null;
    }

    const nextStatus = nextStatusRaw.trim();

    const refund = await Refund.findById(id);
    if (!refund) {
      return res.status(404).json({
        status: 'fail',
        message: 'Refund not found',
      });
    }

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[refund.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      return res.status(400).json({
        status: 'fail',
        message: `Cannot transition refund status from '${refund.status}' to '${nextStatus}'`,
      });
    }

    refund.status = nextStatus;
    refund.reviewedBy = req.user._id;
    if (normalizedReviewNotes !== undefined) {
      refund.reviewNotes = normalizedReviewNotes;
    }

    await refund.save();

    return res.status(200).json({
      status: 'success',
      message: 'Refund status updated successfully',
      refund,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  submitRefund,
  listRefunds,
  getRefundById,
  updateRefundStatus,
};
