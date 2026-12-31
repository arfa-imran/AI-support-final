const crypto = require('crypto');
const mongoose = require('mongoose');
const Ticket = require('../models/Ticket');
const Order = require('../models/Order');
const Refund = require('../models/Refund');
const User = require('../models/User');
const logAiAction = require('../services/logAiAction');
const { TICKET_STATUSES, TICKET_PRIORITIES } = require('../models/Ticket');
const { ROLES } = require('../middlewares/auth.middleware');
const {
  rejectUnknownQueryParams,
  parsePagination,
  createPaginationMeta,
  parseEnumFilter,
  parseObjectIdFilter,
  parseSearch,
  parseDateRange,
} = require('../utils/queryPagination');

const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  open: ['in_progress', 'pending_customer', 'resolved'],
  in_progress: ['open', 'pending_customer', 'resolved'],
  pending_customer: ['open', 'in_progress', 'resolved'],
  resolved: ['in_progress', 'closed'],
  closed: [],
});

const createTicketNumber = () =>
  `TKT-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

const isObjectPayload = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const populatedId = (value) =>
  value && value._id ? String(value._id) : String(value);

const isCustomer = (req) => req.user.role === ROLES.CUSTOMER;

const populateTicket = (query) =>
  query
    .populate('user', 'name email role')
    .populate('assignedTo', 'name email role')
    .populate('order', 'totalAmount currency status')
    .populate('refund', 'amount currency status');

const createTicket = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!isObjectPayload(body)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Ticket payload must be an object',
      });
    }

    const { subject, description, priority, category, orderId, refundId } = body;
    if (typeof subject !== 'string' || !subject.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'Ticket subject is required',
      });
    }
    if (typeof description !== 'string' || !description.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'Ticket description is required',
      });
    }

    let normalizedPriority = 'medium';
    if (priority !== undefined) {
      if (typeof priority !== 'string' || !TICKET_PRIORITIES.includes(priority.trim())) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid priority. Allowed values: ${TICKET_PRIORITIES.join(', ')}`,
        });
      }
      normalizedPriority = priority.trim();
    }

    let normalizedCategory = 'general';
    if (category !== undefined) {
      if (typeof category !== 'string' || !category.trim()) {
        return res.status(400).json({
          status: 'fail',
          message: 'Category must be a non-empty string',
        });
      }
      normalizedCategory = category.trim();
    }

    let order = null;
    if (orderId !== undefined && orderId !== null) {
      if (typeof orderId !== 'string' || !mongoose.Types.ObjectId.isValid(orderId)) {
        return res.status(400).json({
          status: 'fail',
          message: 'Valid orderId is required',
        });
      }
      order = await Order.findById(orderId).select('user');
      if (!order) {
        return res.status(404).json({
          status: 'fail',
          message: 'Order not found',
        });
      }
      if (isCustomer(req) && String(order.user) !== String(req.user._id)) {
        return res.status(403).json({
          status: 'fail',
          message: 'You do not have permission to attach this order',
        });
      }
    }

    let refund = null;
    if (refundId !== undefined && refundId !== null) {
      if (typeof refundId !== 'string' || !mongoose.Types.ObjectId.isValid(refundId)) {
        return res.status(400).json({
          status: 'fail',
          message: 'Valid refundId is required',
        });
      }
      refund = await Refund.findById(refundId).select('user');
      if (!refund) {
        return res.status(404).json({
          status: 'fail',
          message: 'Refund not found',
        });
      }
      if (isCustomer(req) && String(refund.user) !== String(req.user._id)) {
        return res.status(403).json({
          status: 'fail',
          message: 'You do not have permission to attach this refund',
        });
      }
    }

    const ticket = await Ticket.create({
      ticketNumber: createTicketNumber(),
      user: req.user._id,
      subject: subject.trim(),
      description: description.trim(),
      category: normalizedCategory,
      priority: normalizedPriority,
      status: 'open',
      order: order ? order._id : null,
      refund: refund ? refund._id : null,
    });

    await logAiAction({
      actor: req.user._id,
      actorRole: req.user.role,
      actionName: 'Support ticket opened',
      category: 'ticket',
      targetType: 'ticket',
      targetId: ticket._id,
      ticket: ticket._id,
      detail: `Ticket ${ticket._id}: ${ticket.subject}`,
    });

    return res.status(201).json({
      status: 'success',
      message: 'Ticket created successfully',
      ticket,
    });
  } catch (error) {
    return next(error);
  }
};

const listTickets = async (req, res, next) => {
  try {
    const query = req.query || {};
    const allowedQuery = rejectUnknownQueryParams(
      query,
      new Set([
        'status',
        'priority',
        'assignedTo',
        'category',
        'from',
        'to',
        'search',
        'page',
        'limit',
        'sort',
      ])
    );
    if (allowedQuery.error) {
      return res.status(400).json({ status: 'fail', message: allowedQuery.error });
    }

    const pagination = parsePagination(query, {
      sortFields: new Set([
        'createdAt',
        'updatedAt',
        'ticketNumber',
        'status',
        'priority',
      ]),
      defaultSort: '-createdAt',
    });
    if (pagination.error) {
      return res.status(400).json({ status: 'fail', message: pagination.error });
    }
    const statusResult = parseEnumFilter(query.status, 'status', TICKET_STATUSES);
    const priorityResult = parseEnumFilter(query.priority, 'priority', TICKET_PRIORITIES);
    const assignedTo =
      query.assignedTo === 'unassigned'
        ? { value: 'unassigned' }
        : parseObjectIdFilter(query.assignedTo, 'assignedTo');
    const dateRange = parseDateRange(query);
    const search = parseSearch(query.search);

    for (const result of [statusResult, priorityResult, assignedTo, dateRange, search]) {
      if (result.error) {
        return res.status(400).json({ status: 'fail', message: result.error });
      }
    }
    if (
      query.category !== undefined &&
      (typeof query.category !== 'string' ||
        !query.category.trim() ||
        query.category.trim().length > 100)
    ) {
      return res.status(400).json({
        status: 'fail',
        message: 'category must be a non-empty string of at most 100 characters',
      });
    }

    const filter = {};
    if (isCustomer(req)) filter.user = req.user._id;
    if (statusResult.value) filter.status = statusResult.value;
    if (priorityResult.value) filter.priority = priorityResult.value;
    if (assignedTo.value) {
      filter.assignedTo = assignedTo.value === 'unassigned' ? null : assignedTo.value;
    }
    if (query.category) filter.category = query.category.trim();
    if (dateRange.value.createdAt) filter.createdAt = dateRange.value.createdAt;
    if (search.value) {
      filter.$or = [
        { subject: search.value },
        { description: search.value },
        { ticketNumber: search.value },
      ];
    }

    const [tickets, total] = await Promise.all([
      populateTicket(
        Ticket.find(filter)
          .sort(pagination.value.sort)
          .skip(pagination.value.skip)
          .limit(pagination.value.limit)
      ),
      Ticket.countDocuments(filter),
    ]);

    return res.status(200).json({
      status: 'success',
      results: tickets.length,
      pagination: createPaginationMeta(
        pagination.value.page,
        pagination.value.limit,
        total
      ),
      tickets,
    });
  } catch (error) {
    return next(error);
  }
};

const getTicketById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }

    const ticket = await populateTicket(Ticket.findById(id));
    if (!ticket) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket not found',
      });
    }

    if (isCustomer(req) && populatedId(ticket.user) !== String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'You do not have permission to view this ticket',
      });
    }

    return res.status(200).json({
      status: 'success',
      ticket,
    });
  } catch (error) {
    return next(error);
  }
};

const updateTicket = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }

    if (!isObjectPayload(req.body) || Object.keys(req.body).length === 0) {
      return res.status(400).json({
        status: 'fail',
        message: 'Ticket update payload must be a non-empty object',
      });
    }

    const ticket = await Ticket.findById(id);
    if (!ticket) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket not found',
      });
    }

    const customerFields = new Set(['description', 'priority']);
    const staffFields = new Set([
      'subject',
      'description',
      'category',
      'priority',
      'status',
      'resolutionNotes',
    ]);
    const allowedFields = isCustomer(req) ? customerFields : staffFields;
    const fields = Object.keys(req.body);

    if (fields.some((field) => !allowedFields.has(field))) {
      return res.status(isCustomer(req) ? 403 : 400).json({
        status: 'fail',
        message: isCustomer(req)
          ? 'You do not have permission to update these ticket fields'
          : 'Ticket update contains unsupported fields',
      });
    }

    if (isCustomer(req)) {
      if (String(ticket.user) !== String(req.user._id)) {
        return res.status(403).json({
          status: 'fail',
          message: 'You do not have permission to update this ticket',
        });
      }
      if (ticket.status !== 'open') {
        return res.status(400).json({
          status: 'fail',
          message: 'Customers may update only open tickets',
        });
      }
    }

    for (const field of ['subject', 'description', 'category']) {
      if (req.body[field] !== undefined) {
        if (typeof req.body[field] !== 'string' || !req.body[field].trim()) {
          return res.status(400).json({
            status: 'fail',
            message: `${field} must be a non-empty string`,
          });
        }
        ticket[field] = req.body[field].trim();
      }
    }

    if (req.body.priority !== undefined) {
      if (
        typeof req.body.priority !== 'string' ||
        !TICKET_PRIORITIES.includes(req.body.priority.trim())
      ) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid priority. Allowed values: ${TICKET_PRIORITIES.join(', ')}`,
        });
      }
      ticket.priority = req.body.priority.trim();
    }

    if (req.body.status !== undefined) {
      if (typeof req.body.status !== 'string' || !TICKET_STATUSES.includes(req.body.status.trim())) {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid status. Allowed values: ${TICKET_STATUSES.join(', ')}`,
        });
      }
      const nextStatus = req.body.status.trim();
      const allowedNext = ALLOWED_STATUS_TRANSITIONS[ticket.status] || [];
      if (!allowedNext.includes(nextStatus)) {
        return res.status(400).json({
          status: 'fail',
          message: `Cannot transition ticket status from '${ticket.status}' to '${nextStatus}'`,
        });
      }
      ticket.status = nextStatus;
    }

    if (req.body.resolutionNotes !== undefined) {
      if (req.body.resolutionNotes !== null && typeof req.body.resolutionNotes !== 'string') {
        return res.status(400).json({
          status: 'fail',
          message: 'resolutionNotes must be a string or null',
        });
      }
      ticket.resolutionNotes =
        typeof req.body.resolutionNotes === 'string'
          ? req.body.resolutionNotes.trim() || null
          : null;
    }

    await ticket.save();
    const populatedTicket = await populateTicket(Ticket.findById(ticket._id));

    return res.status(200).json({
      status: 'success',
      message: 'Ticket updated successfully',
      ticket: populatedTicket,
    });
  } catch (error) {
    return next(error);
  }
};

const assignTicket = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { assigneeId } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid ticket ID format',
      });
    }
    if (typeof assigneeId !== 'string' || !mongoose.Types.ObjectId.isValid(assigneeId)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Valid assigneeId is required',
      });
    }

    const ticket = await Ticket.findById(id);
    if (!ticket) {
      return res.status(404).json({
        status: 'fail',
        message: 'Ticket not found',
      });
    }

    const assignee = await User.findById(assigneeId).select('role status');
    if (!assignee) {
      return res.status(404).json({
        status: 'fail',
        message: 'Assignee not found',
      });
    }
    if (
      assignee.status !== 'active' ||
      ![ROLES.ADMIN, ROLES.AGENT].includes(assignee.role)
    ) {
      return res.status(400).json({
        status: 'fail',
        message: 'Assignee must be an active admin or agent',
      });
    }

    ticket.assignedTo = assignee._id;
    await ticket.save();

    const populatedTicket = await populateTicket(Ticket.findById(ticket._id));

    return res.status(200).json({
      status: 'success',
      message: 'Ticket assigned successfully',
      ticket: populatedTicket,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createTicket,
  listTickets,
  getTicketById,
  updateTicket,
  assignTicket,
};
