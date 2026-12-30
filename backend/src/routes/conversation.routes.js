const express = require('express');
const {
  createConversation,
  listConversations,
  getConversationById,
  updateConversation,
  archiveConversation,
  appendConversationMessage,
  listConversationMessages,
} = require('../controllers/conversation.controller');
const { generateAiReply } = require('../controllers/aiReply.controller');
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
  validateBodyFields(['customerId', 'channel', 'title', 'metadata']),
  createConversation
);
router.get(
  '/',
  validateQueryFields([
    'customer',
    'status',
    'assignedTo',
    'channel',
    'from',
    'to',
    'search',
    'page',
    'limit',
    'sort',
  ]),
  listConversations
);
router.patch(
  '/:id/archive',
  authorizeRoles(ROLES.ADMIN, ROLES.AGENT),
  validateQueryFields([]),
  validateBodyFields([]),
  archiveConversation
);
router.post(
  '/:id/messages',
  validateQueryFields([]),
  validateBodyFields([
    'content',
    'role',
    'senderRole',
    'isInternal',
    'metadata',
    'attachments',
    'toolCalls',
    'toolCallId',
  ]),
  appendConversationMessage
);
router.post('/:id/reply', validateQueryFields([]), validateBodyFields([]), generateAiReply);
router.get('/:id/messages', validateQueryFields(['page', 'limit']), listConversationMessages);
router.get('/:id', validateQueryFields([]), getConversationById);
router.patch(
  '/:id',
  validateQueryFields([]),
  validateBodyFields(
    ['title', 'channel', 'status', 'assignedTo', 'linkedTicket', 'metadata'],
    { forbiddenForCustomer: true }
  ),
  updateConversation
);

module.exports = router;
