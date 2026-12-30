const config = require('./config/env');
const app = require('./app');
const connectDB = require('./config/db');
const mongoose = require('mongoose');

const PORT = config.port;
let server;

/**
 * Start Server
 * Connects to MongoDB Atlas before accepting HTTP requests.
 */
const startServer = async () => {
  try {
    // Connect to database first
    await connectDB();

    // Start Express HTTP server
    server = app.listen(PORT, () => {
      console.log(`[INFO] Server running in ${config.nodeEnv} mode on port ${PORT}`);
      console.log(`[INFO] Health check available at: http://localhost:${PORT}/api/v1/health`);
    });
  } catch {
    console.error('[ERROR] Server startup failed');
    process.exit(1);
  }
};

startServer();

// Handle unhandled promise rejections
process.on('unhandledRejection', () => {
  console.error('[ERROR] Unhandled Promise Rejection');
  if (server) {
    server.close(() => process.exit(1));
  } else {
    process.exit(1);
  }
});

// Handle uncaught exceptions
process.on('uncaughtException', () => {
  console.error('[ERROR] Uncaught Exception');
  process.exit(1);
});

// Graceful shutdown helper
const gracefulShutdown = async (signal) => {
  console.log(`[INFO] ${signal} signal received: closing HTTP server and database connection`);
  if (server) {
    server.close(async () => {
      console.log('[INFO] HTTP server closed');
      try {
        await mongoose.connection.close();
        console.log('[INFO] MongoDB connection closed');
      } catch {
        console.error('[ERROR] Error during MongoDB disconnect');
      }
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
