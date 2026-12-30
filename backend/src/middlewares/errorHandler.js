const SAFE_CLIENT_MESSAGES = Object.freeze({
  400: 'Invalid request',
  401: 'Authentication required',
  403: 'Forbidden',
  404: 'Resource not found',
  409: 'Request conflicts with existing data',
  413: 'Request payload is too large',
  415: 'Unsupported media type',
  429: 'Too many requests. Please try again later.',
  422: 'Request validation failed',
});

const normalizeError = (error) => {
  if (error && error.code === 11000) {
    return {
      statusCode: 409,
      status: 'fail',
      message: SAFE_CLIENT_MESSAGES[409],
    };
  }

  if (error && error.name === 'ValidationError') {
    return {
      statusCode: 400,
      status: 'fail',
      message: SAFE_CLIENT_MESSAGES[422],
    };
  }

  if (
    error &&
    (error.name === 'CastError' || error.name === 'StrictModeError')
  ) {
    return {
      statusCode: 400,
      status: 'fail',
      message: SAFE_CLIENT_MESSAGES[400],
    };
  }

  if (
    error &&
    (error.type === 'entity.parse.failed' ||
      (error instanceof SyntaxError &&
        (error.status === 400 || error.statusCode === 400)))
  ) {
    return {
      statusCode: 400,
      status: 'fail',
      message: 'Malformed JSON request body',
    };
  }

  if (error && error.type === 'entity.too.large') {
    return {
      statusCode: 413,
      status: 'fail',
      message: SAFE_CLIENT_MESSAGES[413],
    };
  }

  const candidateStatus = error && (error.statusCode || error.status);
  if (
    Number.isInteger(candidateStatus) &&
    candidateStatus >= 400 &&
    candidateStatus < 500
  ) {
    return {
      statusCode: candidateStatus,
      status: 'fail',
      message:
        SAFE_CLIENT_MESSAGES[candidateStatus] || 'Request could not be completed',
    };
  }

  return {
    statusCode: 500,
    status: 'error',
    message: 'An unexpected error occurred',
  };
};

const errorHandler = (error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  const normalized = normalizeError(error);
  return res.status(normalized.statusCode).json({
    status: normalized.status,
    message: normalized.message,
  });
};

const respondWithError = (res, statusCode) => {
  const normalized = normalizeError({ statusCode });
  return res.status(normalized.statusCode).json({
    status: normalized.status,
    message: normalized.message,
  });
};

module.exports = errorHandler;
module.exports.normalizeError = normalizeError;
module.exports.respondWithError = respondWithError;
