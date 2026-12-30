const normalizeRefundAmount = (amount) => {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return {
      error: 'Refund amount must be a number greater than 0',
    };
  }

  const amountCents = Math.round(amount * 100);
  if (amountCents <= 0) {
    return {
      error: 'Refund amount must be at least 0.01',
    };
  }

  return {
    amountCents,
    normalizedAmount: amountCents / 100,
  };
};

const validateRefundableOrder = (order) => {
  if (order.status === 'cancelled') {
    return {
      code: 'ORDER_CANCELLED',
      error: 'Cannot submit a refund for a cancelled order',
    };
  }
  if (Math.round(order.totalAmount * 100) <= 0) {
    return {
      code: 'ORDER_TOTAL_ZERO',
      error: 'Cannot submit a refund for an order with zero total amount',
    };
  }
  return { error: null };
};

const hasRefundCapacity = (order, existingRefunds, requestedAmountCents) => {
  const existingRefundCents = existingRefunds.reduce(
    (sum, refund) => sum + Math.round(refund.amount * 100),
    0
  );
  return existingRefundCents + requestedAmountCents <= Math.round(order.totalAmount * 100);
};

module.exports = {
  normalizeRefundAmount,
  validateRefundableOrder,
  hasRefundCapacity,
};
