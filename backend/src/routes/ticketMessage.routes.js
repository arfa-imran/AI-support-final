const express = require('express');
const {
  createTicketMessage,
  listTicketMessages,
  getTicketMessageById,
  updateTicketMessage,
  deleteTicketMessage,
} = require('../controllers/ticketMessage.controller');
const { authenticate, authorizeRoles, ROLES } = require('../middlewares/auth.middleware');
const {
  validateBodyFields,
  validateQueryFields,
} = require('../middlewares/requestValidation');

const router = express.Router({ mergeParams: true });

router.use(authenticate);

router.post(
  '/',
  validateQueryFields([]),
  validateBodyFields(['body', 'messageType', 'isInternal', 'attachments']),
  createTicketMessage
);
router.get('/', validateQueryFields(['page', 'limit']), listTicketMessages);
router.get('/:messageId', validateQueryFields([]), getTicketMessageById);
router.patch(
  '/:messageId',
  validateQueryFields([]),
  validateBodyFields(['body']),
  updateTicketMessage
);
router.delete(
  '/:messageId',
  authorizeRoles(ROLES.ADMIN, ROLES.AGENT),
  validateQueryFields([]),
  validateBodyFields([]),
  deleteTicketMessage
);

module.exports = router;
