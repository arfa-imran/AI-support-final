const express = require('express');
const cors = require('cors');
const config = require('./config/env');
const apiRoutes = require('./routes');
const notFoundHandler = require('./middlewares/notFoundHandler');
const errorHandler = require('./middlewares/errorHandler');
const { respondWithError } = errorHandler;
const { validateQueryFields } = require('./middlewares/requestValidation');
const securityHeaders = require('./middlewares/securityHeaders');
const { apiRateLimiter } = require('./middlewares/rateLimit');

const app = express();

app.disable('x-powered-by');
app.use(securityHeaders);

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (!origin) return next();

  res.vary('Origin');
  if (!config.corsOrigins.includes(origin)) {
    return respondWithError(res, 403);
  }
  return next();
});

app.use(
  cors({
    origin: (origin, callback) =>
      callback(null, Boolean(origin && config.corsOrigins.includes(origin))),
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  })
);

app.use('/api/v1', apiRateLimiter);

app.use(express.json({ limit: config.bodyLimit }));

app.use(express.urlencoded({ extended: true, limit: config.bodyLimit }));

// Root welcome route
app.get('/', validateQueryFields([]), (req, res) => {
  res.status(200).json({
    status: 'success',
    message: 'Welcome to the AI Customer Support and Action Agent API',
    endpoints: {
      health: '/api/v1/health',
    },
  });
});

// Mount API v1 routes
app.use('/api/v1', apiRoutes);

// 404 Not Found handler
app.use(notFoundHandler);

// Global Error Handler
app.use(errorHandler);

module.exports = app;
