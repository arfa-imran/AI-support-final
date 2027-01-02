/**
 * Health check controller
 * Returns current server status, uptime, and timestamp
 */
const getHealthStatus = (req, res) => {
  res.status(200).json({
    status: 'success',
    message: 'AI Customer Support Agent Backend is operational',
    timestamp: new Date().toISOString(),
    uptime: `${process.uptime().toFixed(2)}s`,
    environment: process.env.NODE_ENV || 'development',
  });
};

module.exports = {
  getHealthStatus,
};
