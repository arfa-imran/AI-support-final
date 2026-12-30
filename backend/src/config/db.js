const mongoose = require('mongoose');
const config = require('./env');
const TEST_DB_NAME = 'ai-customer-support-test';

/**
 * Connect to MongoDB Atlas
 * Connects using the URI defined in environment variables.
 * Never logs credentials or connection strings.
 */
const connectDB = async () => {
  if (!config.mongodbUri) {
    throw new Error('MONGODB_URI is not defined in the environment variables. Please check your .env file.');
  }

  try {
    const conn = await mongoose.connect(
      config.mongodbUri,
      config.nodeEnv === 'test' ? { dbName: TEST_DB_NAME } : {}
    );
    if (config.nodeEnv === 'test' && conn.connection.name !== TEST_DB_NAME) {
      await mongoose.disconnect();
      throw new Error('Safety abort: test mode must use ai-customer-support-test');
    }
    console.log('[INFO] MongoDB connection established');
    return conn;
  } catch (error) {
    console.error('[ERROR] Database connection failed');
    throw error;
  }
};

// Listen for connection events
mongoose.connection.on('disconnected', () => {
  console.warn('[WARN] MongoDB disconnected');
});

mongoose.connection.on('error', () => {
  console.error('[ERROR] MongoDB connection error');
});

module.exports = connectDB;
