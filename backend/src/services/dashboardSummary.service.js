const Order = require('../models/Order');
const Refund = require('../models/Refund');
const Ticket = require('../models/Ticket');
const Conversation = require('../models/Conversation');
const AiActionLog = require('../models/AiActionLog');
const { ORDER_STATUSES } = require('../models/Order');
const { REFUND_STATUSES } = require('../models/Refund');
const { TICKET_STATUSES } = require('../models/Ticket');
const { CONVERSATION_STATUSES } = require('../models/Conversation');
const {
  AI_ACTION_CATEGORIES,
  AI_ACTION_STATUSES,
  AI_ACTION_RISK_LEVELS,
} = require('../models/AiActionLog');

const toBreakdown = (rows, keyName = 'status') =>
  rows.map((row) => ({
    [keyName]: row._id,
    count: row.count,
  }));

const getDashboardSummary = async ({ from, to, recentLimit }) => {
  const createdAt = { $gte: from, $lte: to };
  const [
    orderBreakdowns,
    refundBreakdowns,
    ticketBreakdowns,
    conversationRows,
    aiActionBreakdowns,
    recentLogs,
  ] = await Promise.all([
    Order.aggregate([
      {
        $match: {
          createdAt,
          status: { $in: ORDER_STATUSES },
        },
      },
      {
        $facet: {
          byStatus: [
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          byCurrency: [
            {
              $group: {
                _id: '$currency',
                orderCount: { $sum: 1 },
                nonCancelledOrderTotal: {
                  $sum: {
                    $cond: [{ $eq: ['$status', 'cancelled'] }, 0, '$totalAmount'],
                  },
                },
              },
            },
            { $sort: { _id: 1 } },
          ],
        },
      },
    ]),
    Refund.aggregate([
      {
        $match: {
          createdAt,
          status: { $in: REFUND_STATUSES },
        },
      },
      {
        $facet: {
          byStatus: [
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          byCurrency: [
            {
              $group: {
                _id: '$currency',
                count: { $sum: 1 },
                requestedAmount: { $sum: '$amount' },
                activeAmount: {
                  $sum: {
                    $cond: [
                      { $in: ['$status', ['pending', 'approved', 'processed']] },
                      '$amount',
                      0,
                    ],
                  },
                },
                pendingCount: {
                  $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] },
                },
                pendingAmount: {
                  $sum: { $cond: [{ $eq: ['$status', 'pending'] }, '$amount', 0] },
                },
              },
            },
            { $sort: { _id: 1 } },
          ],
        },
      },
    ]),
    Ticket.aggregate([
      { $match: { createdAt, status: { $in: TICKET_STATUSES } } },
      {
        $facet: {
          byStatus: [
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          byPriority: [
            { $group: { _id: '$priority', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          openHighPriority: [
            {
              $match: {
                status: { $in: ['open', 'in_progress', 'pending_customer'] },
                priority: { $in: ['high', 'urgent'] },
              },
            },
            { $count: 'count' },
          ],
        },
      },
    ]),
    Conversation.aggregate([
      { $match: { createdAt, status: { $in: CONVERSATION_STATUSES } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    AiActionLog.aggregate([
      {
        $match: {
          createdAt,
          category: { $in: AI_ACTION_CATEGORIES },
          status: { $in: AI_ACTION_STATUSES },
          riskLevel: { $in: AI_ACTION_RISK_LEVELS },
        },
      },
      {
        $facet: {
          byStatus: [
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          byRisk: [
            { $group: { _id: '$riskLevel', count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
        },
      },
    ]),
    AiActionLog.find({
      createdAt,
      category: { $in: AI_ACTION_CATEGORIES },
      status: { $in: AI_ACTION_STATUSES },
    })
      .select('actionName category status riskLevel durationMs createdAt')
      .sort({ createdAt: -1, _id: -1 })
      .limit(recentLimit)
      .lean(),
  ]);

  const orderStats = orderBreakdowns[0] || { byStatus: [], byCurrency: [] };
  const refundStats = refundBreakdowns[0] || { byStatus: [], byCurrency: [] };
  const ticketStats = ticketBreakdowns[0] || {
    byStatus: [],
    byPriority: [],
    openHighPriority: [],
  };
  const actionStats = aiActionBreakdowns[0] || { byStatus: [], byRisk: [] };
  const sumCounts = (rows) => rows.reduce((total, row) => total + row.count, 0);
  const activeTicketCount = ticketStats.byStatus
    .filter((row) => ['open', 'in_progress', 'pending_customer'].includes(row._id))
    .reduce((total, row) => total + row.count, 0);

  const orders = {
    totalCount: sumCounts(orderStats.byStatus),
    nonCancelledOrderTotalByCurrency: orderStats.byCurrency.map((row) => ({
      currency: row._id,
      orderCount: row.orderCount,
      amount: row.nonCancelledOrderTotal,
    })),
    statusBreakdown: toBreakdown(orderStats.byStatus),
  };
  const refunds = {
    totalCount: sumCounts(refundStats.byStatus),
    pendingCount: sumCounts(refundStats.byStatus.filter((row) => row._id === 'pending')),
    statusBreakdown: toBreakdown(refundStats.byStatus),
    currencyBreakdown: refundStats.byCurrency.map((row) => ({
      currency: row._id,
      count: row.count,
      requestedAmount: row.requestedAmount,
      activeAmount: row.activeAmount,
      pendingCount: row.pendingCount,
      pendingAmount: row.pendingAmount,
    })),
  };
  const tickets = {
    totalCount: sumCounts(ticketStats.byStatus),
    openCount: activeTicketCount,
    highPriorityOpenCount: ticketStats.openHighPriority[0]
      ? ticketStats.openHighPriority[0].count
      : 0,
    statusBreakdown: toBreakdown(ticketStats.byStatus),
    priorityBreakdown: toBreakdown(ticketStats.byPriority, 'priority'),
  };
  const conversations = {
    totalCount: sumCounts(conversationRows),
    activeCount:
      conversationRows.find((row) => row._id === 'active')?.count || 0,
    statusBreakdown: toBreakdown(conversationRows),
  };
  const aiActions = {
    totalCount: sumCounts(actionStats.byStatus),
    statusBreakdown: toBreakdown(actionStats.byStatus),
    riskBreakdown: toBreakdown(actionStats.byRisk, 'riskLevel'),
    recent: recentLogs.map((log) => ({
      id: String(log._id),
      actionName: log.actionName,
      category: log.category,
      status: log.status,
      riskLevel: log.riskLevel,
      durationMs: log.durationMs,
      createdAt: log.createdAt,
    })),
  };

  return {
    period: {
      from: from.toISOString(),
      to: to.toISOString(),
    },
    overview: {
      orders: orders.totalCount,
      refunds: refunds.totalCount,
      tickets: tickets.totalCount,
      conversations: conversations.totalCount,
      aiActionLogs: aiActions.totalCount,
    },
    orders,
    refunds,
    tickets,
    conversations,
    aiActions,
  };
};

module.exports = { getDashboardSummary };
