const express = require('express');
const {
  createAiActionLog,
  listAiActionLogs,
  getAiActionLogById,
  updateAiActionLog,
} = require('../controllers/aiActionLog.controller');
const { authenticate, authorizeRoles, ROLES } = require('../middlewares/auth.middleware');
const {
  validateBodyFields,
  validateQueryFields,
} = require('../middlewares/requestValidation');
const { aiActionRateLimiter } = require('../middlewares/rateLimit');

const router = express.Router();

router.use(authenticate);

router.post(
  '/',
  aiActionRateLimiter,
  validateQueryFields([]),
  validateBodyFields([
    'actionName',
    'category',
    'targetType',
    'targetId',
    'conversation',
    'ticket',
    'riskLevel',
    'inputSummary',
    'idempotencyKey',
    'metadata',
  ]),
  createAiActionLog
);
router.get(
  '/',
  validateQueryFields([
    'actor',
    'category',
    'status',
    'riskLevel',
    'conversation',
    'ticket',
    'from',
    'to',
    'search',
    'page',
    'limit',
    'sort',
  ]),
  listAiActionLogs
);
router.get('/:id', validateQueryFields([]), getAiActionLogById);
router.patch(
  '/:id',
  authorizeRoles(ROLES.ADMIN, ROLES.AGENT),
  validateQueryFields([]),
  validateBodyFields(['status', 'outputSummary', 'errorCode', 'errorMessage', 'durationMs']),
  updateAiActionLog
);

module.exports = router;
