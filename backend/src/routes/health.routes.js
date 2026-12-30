const express = require('express');
const { getHealthStatus } = require('../controllers/health.controller');
const { validateQueryFields } = require('../middlewares/requestValidation');

const router = express.Router();

/**
 * @route   GET /api/v1/health
 * @desc    Health check endpoint
 * @access  Public
 */
router.get('/', validateQueryFields([]), getHealthStatus);

module.exports = router;
