const mongoose = require('mongoose');
const Order = require('../models/Order');
const { ORDER_STATUSES } = require('../models/Order');
const { ROLES } = require('../middlewares/auth.middleware');
const {
  rejectUnknownQueryParams,
  parsePagination,
  createPaginationMeta,
  parseEnumFilter,
  parseSearch,
  parseDateRange,
  parseAmountRange,
} = require('../utils/queryPagination');

const CURRENCY_REGEX = /^[A-Za-z]{3}$/;

const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  pending: ['confirmed', 'processing', 'cancelled'],
  confirmed: ['processing', 'shipped', 'cancelled'],
  processing: ['shipped', 'delivered', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
});

/**
 * Validate and normalize order items, returning sanitized items and server-computed total.
 */
const validateAndComputeItems = (rawItems) => {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { error: 'Order must include a non-empty items array' };
  }

  const sanitizedItems = [];
  let totalCents = 0;
  const allowedItemFields = new Set(['name', 'sku', 'quantity', 'unitPrice']);

  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: `Item at index ${i} must be an object` };
    }
    if (Object.keys(item).some((field) => !allowedItemFields.has(field))) {
      return { error: `Item at index ${i} contains unsupported fields` };
    }

    if (typeof item.name !== 'string' || !item.name.trim()) {
      return { error: `Item at index ${i} must have a non-empty name` };
    }

    if (item.sku !== undefined && item.sku !== null && typeof item.sku !== 'string') {
      return { error: `Item at index ${i} sku must be a string` };
    }

    if (
      typeof item.quantity !== 'number' ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1
    ) {
      return { error: `Item at index ${i} quantity must be an integer >= 1` };
    }

    if (
      typeof item.unitPrice !== 'number' ||
      !Number.isFinite(item.unitPrice) ||
      item.unitPrice < 0
    ) {
      return { error: `Item at index ${i} unitPrice must be a number >= 0` };
    }

    const trimmedSku = typeof item.sku === 'string' && item.sku.trim() ? item.sku.trim() : null;
    sanitizedItems.push({
      name: item.name.trim(),
      sku: trimmedSku,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    });

    totalCents += Math.round(item.unitPrice * 100) * item.quantity;
  }

  return {
    items: sanitizedItems,
    totalAmount: Math.round(totalCents) / 100,
  };
};

/**
 * @desc    Create a new order for the authenticated user
 * @route   POST /api/v1/orders
 * @access  Private
 */
const createOrder = async (req, res, next) => {
  try {
    const { items, currency, notes } = req.body || {};

    const validation = validateAndComputeItems(items);
    if (validation.error) {
      return res.status(400).json({
        status: 'fail',
        message: validation.error,
      });
    }

    let normalizedCurrency = 'USD';
    if (currency !== undefined && currency !== null) {
      if (typeof currency !== 'string' || !CURRENCY_REGEX.test(currency.trim())) {
        return res.status(400).json({
          status: 'fail',
          message: 'Currency must be a 3-letter ISO code (e.g. USD)',
        });
      }
      normalizedCurrency = currency.trim().toUpperCase();
    }

    let normalizedNotes = null;
    if (notes !== undefined && notes !== null) {
      if (typeof notes !== 'string') {
        return res.status(400).json({
          status: 'fail',
          message: 'Notes must be a string',
        });
      }
      normalizedNotes = notes.trim() || null;
    }

    const order = await Order.create({
      user: req.user._id,
      items: validation.items,
      currency: normalizedCurrency,
      totalAmount: validation.totalAmount,
      status: 'pending',
      notes: normalizedNotes,
    });

    return res.status(201).json({
      status: 'success',
      message: 'Order created successfully',
      order,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    List orders (customers see only their own; admin/agent see all)
 * @route   GET /api/v1/orders
 * @access  Private
 */
const listOrders = async (req, res, next) => {
  try {
    const query = req.query || {};
    const allowedParams = new Set([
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
    ]);
    const allowedQuery = rejectUnknownQueryParams(query, allowedParams);
    if (allowedQuery.error) {
      return res.status(400).json({ status: 'fail', message: allowedQuery.error });
    }

    const pagination = parsePagination(query, {
      sortFields: new Set(['createdAt', 'updatedAt', 'totalAmount', 'status']),
      defaultSort: '-createdAt',
    });
    if (pagination.error) {
      return res.status(400).json({ status: 'fail', message: pagination.error });
    }

    const statusResult = parseEnumFilter(query.status, 'status', ORDER_STATUSES);
    if (statusResult.error) {
      return res.status(400).json({ status: 'fail', message: statusResult.error });
    }
    const dateRange = parseDateRange(query);
    if (dateRange.error) {
      return res.status(400).json({ status: 'fail', message: dateRange.error });
    }
    const totalRange = parseAmountRange(query, 'minTotal', 'maxTotal');
    if (totalRange.error) {
      return res.status(400).json({ status: 'fail', message: totalRange.error });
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

    if (query.currency !== undefined && query.currency !== '') {
      if (typeof query.currency !== 'string' || !/^[A-Za-z]{3}$/.test(query.currency.trim())) {
        return res.status(400).json({
          status: 'fail',
          message: 'currency must be a 3-letter ISO code',
        });
      }
      filter.currency = query.currency.trim().toUpperCase();
    }

    if (dateRange.value.createdAt) filter.createdAt = dateRange.value.createdAt;
    if (totalRange.value) filter.totalAmount = totalRange.value;
    if (search.value) {
      filter.$or = [
        { 'items.name': search.value },
        { 'items.sku': search.value },
        { notes: search.value },
      ];
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort(pagination.value.sort)
        .skip(pagination.value.skip)
        .limit(pagination.value.limit)
        .populate('user', 'name email role'),
      Order.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: 'success',
      results: orders.length,
      pagination: createPaginationMeta(
        pagination.value.page,
        pagination.value.limit,
        total
      ),
      orders,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    Get a single order by ID
 * @route   GET /api/v1/orders/:id
 * @access  Private (Owner customer or Admin/Agent)
 */
const getOrderById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid order ID format',
      });
    }

    const order = await Order.findById(id).populate('user', 'name email role');
    if (!order) {
      return res.status(404).json({
        status: 'fail',
        message: 'Order not found',
      });
    }

    const ownerId =
      order.user && order.user._id ? String(order.user._id) : String(order.user);

    if (req.user.role === ROLES.CUSTOMER && ownerId !== String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You do not have permission to view this order',
      });
    }

    return res.status(200).json({
      status: 'success',
      order,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc    Update an order's status (admin/agent only)
 * @route   PATCH /api/v1/orders/:id/status
 * @access  Private (Admin, Agent)
 */
const updateOrderStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status: nextStatusRaw } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid order ID format',
      });
    }

    if (typeof nextStatusRaw !== 'string' || !ORDER_STATUSES.includes(nextStatusRaw.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: `Invalid status. Allowed values: ${ORDER_STATUSES.join(', ')}`,
      });
    }

    const nextStatus = nextStatusRaw.trim();

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({
        status: 'fail',
        message: 'Order not found',
      });
    }

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[order.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      return res.status(400).json({
        status: 'fail',
        message: `Cannot transition order status from '${order.status}' to '${nextStatus}'`,
      });
    }

    order.status = nextStatus;
    await order.save();

    return res.status(200).json({
      status: 'success',
      message: 'Order status updated successfully',
      order,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createOrder,
  listOrders,
  getOrderById,
  updateOrderStatus,
};
