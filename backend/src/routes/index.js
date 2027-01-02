const express = require('express');
const healthRoutes = require('./health.routes');
const authRoutes = require('./auth.routes');
const orderRoutes = require('./order.routes');
const refundRoutes = require('./refund.routes');
const ticketRoutes = require('./ticket.routes');
const ticketMessageRoutes = require('./ticketMessage.routes');
const conversationRoutes = require('./conversation.routes');
const aiActionLogRoutes = require('./aiActionLog.routes');
const dashboardRoutes = require('./dashboard.routes');
const trackingRoutes = require('./tracking.routes');

const router = express.Router();

// Mount individual route modules
router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/orders', orderRoutes);
router.use('/refunds', refundRoutes);
router.use('/conversations', conversationRoutes);
router.use('/ai-actions', aiActionLogRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/tracking', trackingRoutes);
router.use('/tickets/:id/messages', ticketMessageRoutes);
router.use('/tickets', ticketRoutes);

module.exports = router;
