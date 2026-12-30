const express = require('express');
const {
  getDashboardSummaryController,
} = require('../controllers/dashboard.controller');
const { authenticate, authorizeRoles, ROLES } = require('../middlewares/auth.middleware');
const { validateQueryFields } = require('../middlewares/requestValidation');

const router = express.Router();

router.use(authenticate);
router.use(authorizeRoles(ROLES.ADMIN, ROLES.AGENT));
router.get(
  '/summary',
  validateQueryFields(['days', 'limit']),
  getDashboardSummaryController
);

module.exports = router;
