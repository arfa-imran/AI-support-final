/**
 * 404 Not Found Middleware
 * Catches any requests that don't match known routes
 */
const notFoundHandler = (req, res) => {
  res.status(404).json({
    status: 'fail',
    message: 'Route not found',
  });
};

module.exports = notFoundHandler;
