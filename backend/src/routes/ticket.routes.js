const express = require('express');
const {
  createTicket,
  listTickets,
  getTicketById,
  updateTicket,
  assignTicket,
} = require('../controllers/ticket.controller');
const { authenticate, authorizeRoles, ROLES } = require('../middlewares/auth.middleware');
const {
  validateBodyFields,
  validateQueryFields,
} = require('../middlewares/requestValidation');

const router = express.Router();

router.use(authenticate);

router.post(
  '/',
  validateQueryFields([]),
  validateBodyFields(['subject', 'description', 'priority', 'category', 'orderId', 'refundId']),
  createTicket
);
router.get(
  '/',
  validateQueryFields([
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
  ]),
  listTickets
);
router.get('/:id', validateQueryFields([]), getTicketById);
router.patch(
  '/:id',
  validateQueryFields([]),
  validateBodyFields(
    ['description', 'priority', 'subject', 'category', 'status', 'resolutionNotes'],
    { forbiddenForCustomer: true }
  ),
  updateTicket
);
router.patch(
  '/:id/assign',
  authorizeRoles(ROLES.ADMIN, ROLES.AGENT),
  validateQueryFields([]),
  validateBodyFields(['assigneeId']),
  assignTicket
);

module.exports = router;
