const config = require('../config/env');
const { respondWithError } = require('./errorHandler');

const MAX_TRACKED_CLIENTS = 10000;

const createRateLimiter = ({ windowMs, max }) => {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new Error('Rate-limit window must be a positive integer');
  }
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new Error('Rate-limit maximum must be a positive integer');
  }

  const clients = new Map();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    let entry = clients.get(key);

    if (!entry || entry.resetAt <= now) {
      clients.delete(key);
      if (clients.size >= MAX_TRACKED_CLIENTS) {
        for (const [clientKey, clientEntry] of clients) {
          if (clientEntry.resetAt <= now) clients.delete(clientKey);
          if (clients.size < MAX_TRACKED_CLIENTS) break;
        }
        if (clients.size >= MAX_TRACKED_CLIENTS) {
          clients.delete(clients.keys().next().value);
        }
      }
      entry = { count: 0, resetAt: now + windowMs };
    }

    entry.count = Math.min(entry.count + 1, max + 1);
    clients.delete(key);
    clients.set(key, entry);

    const remaining = Math.max(0, max - entry.count);
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(remaining));
    res.set('RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return respondWithError(res, 429);
    }

    return next();
  };
};

const apiRateLimiter = createRateLimiter({
  windowMs: config.rateLimits.windowMs,
  max: config.rateLimits.apiMax,
});
const authRateLimiter = createRateLimiter({
  windowMs: config.rateLimits.windowMs,
  max: config.rateLimits.authMax,
});
const aiActionRateLimiter = createRateLimiter({
  windowMs: config.rateLimits.windowMs,
  max: config.rateLimits.aiActionMax,
});

module.exports = {
  createRateLimiter,
  apiRateLimiter,
  authRateLimiter,
  aiActionRateLimiter,
};
