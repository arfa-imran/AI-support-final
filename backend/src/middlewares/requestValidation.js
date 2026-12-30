const isPlainObject = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const hasUnsafeKeys = (value) => {
  const pending = [value];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== 'object') continue;

    for (const [key, nested] of Object.entries(current)) {
      if (
        key.startsWith('$') ||
        key.includes('.') ||
        ['__proto__', 'prototype', 'constructor'].includes(key) ||
        key.toLowerCase() === 'passwordhash'
      ) {
        return true;
      }
      if (nested && typeof nested === 'object') pending.push(nested);
    }
  }

  return false;
};

const sendValidationError = (res, message) =>
  res.status(400).json({
    status: 'fail',
    message,
  });

const validateBodyFields = (fields, { forbiddenForCustomer = false } = {}) => {
  const allowedFields = new Set(fields);

  return (req, res, next) => {
    const body = req.body;
    if (body === undefined) return next();
    if (!isPlainObject(body)) {
      return sendValidationError(res, 'Request body must be a JSON object');
    }
    if (hasUnsafeKeys(body)) {
      return sendValidationError(res, 'Request body contains unsupported keys');
    }

    if (Object.keys(body).some((field) => !allowedFields.has(field))) {
      const statusCode =
        forbiddenForCustomer && req.user && req.user.role === 'customer' ? 403 : 400;
      return res.status(statusCode).json({
        status: 'fail',
        message:
          statusCode === 403
            ? 'You do not have permission to update these fields'
            : 'Request body contains unsupported fields',
      });
    }

    return next();
  };
};

const validateQueryFields = (fields) => {
  const allowedFields = new Set(fields);

  return (req, res, next) => {
    const query = req.query || {};
    if (!isPlainObject(query)) {
      return sendValidationError(res, 'Query parameters must be a plain object');
    }
    if (hasUnsafeKeys(query)) {
      return sendValidationError(res, 'Query parameters contain unsupported keys');
    }
    if (Object.keys(query).some((field) => !allowedFields.has(field))) {
      return sendValidationError(res, 'Unsupported query parameter');
    }
    return next();
  };
};

module.exports = {
  validateBodyFields,
  validateQueryFields,
};
