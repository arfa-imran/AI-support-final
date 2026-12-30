const { getDashboardSummary } = require('../services/dashboardSummary.service');

const DEFAULT_DAYS = 30;
const MAX_DAYS = 90;
const DEFAULT_RECENT_LIMIT = 10;
const MAX_RECENT_LIMIT = 20;

const parseBoundedInteger = (value, field, minimum, maximum) => {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return { error: `${field} must be an integer between ${minimum} and ${maximum}` };
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return { error: `${field} must be an integer between ${minimum} and ${maximum}` };
  }
  return { value: parsed };
};

const getDashboardSummaryController = async (req, res, next) => {
  try {
    const query = req.query || {};
    const allowedParams = new Set(['days', 'limit']);
    if (Object.keys(query).some((key) => !allowedParams.has(key))) {
      return res.status(400).json({
        status: 'fail',
        message: 'Unsupported dashboard query parameter',
      });
    }

    const daysResult =
      query.days === undefined
        ? { value: DEFAULT_DAYS }
        : parseBoundedInteger(query.days, 'days', 1, MAX_DAYS);
    if (daysResult.error) {
      return res.status(400).json({ status: 'fail', message: daysResult.error });
    }

    const limitResult =
      query.limit === undefined
        ? { value: DEFAULT_RECENT_LIMIT }
        : parseBoundedInteger(query.limit, 'limit', 1, MAX_RECENT_LIMIT);
    if (limitResult.error) {
      return res.status(400).json({ status: 'fail', message: limitResult.error });
    }

    const to = new Date();
    const from = new Date(to.getTime() - daysResult.value * 24 * 60 * 60 * 1000);
    const summary = await getDashboardSummary({
      from,
      to,
      recentLimit: limitResult.value,
    });

    return res.status(200).json({
      status: 'success',
      summary,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getDashboardSummaryController,
  parseBoundedInteger,
  DEFAULT_DAYS,
  MAX_DAYS,
  DEFAULT_RECENT_LIMIT,
  MAX_RECENT_LIMIT,
};
