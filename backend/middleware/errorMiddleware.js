/**
 * Global error handling middleware.
 * Catches all errors thrown in route handlers and returns a consistent JSON response.
 */
const errorHandler = (err, req, res, next) => {
  // Expected failures (HttpError in backend/src/utils/transaction.js): reply as written, no stack, no error log.
  if (err.name === 'HttpError') {
    return res.status(err.statusCode).json({ success: false, message: err.message, ...err.extra });
  }

  // What was sent could not be read (express.json). Its text is not logged: the message quotes it.
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, code: 'TOO_LARGE', message: 'That is too much to send at once.' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, code: 'INVALID_REQUEST', message: 'The request could not be read.' });
  }

  const statusCode = err.statusCode || res.statusCode || 500;
  const normalizedStatusCode = statusCode >= 400 ? statusCode : 500;
  const isDevelopment = process.env.NODE_ENV === 'development';

  console.error('❌ Error:', err.message);
  if (isDevelopment) {
    console.error(err.stack);
  }

  res.status(normalizedStatusCode).json({
    success: false,
    message: err.message || 'Internal Server Error',
    ...(isDevelopment ? { stack: err.stack } : {}),
  });
};

/**
 * Async handler wrapper to catch errors in async route handlers
 * and forward them to the error middleware.
 * @param {Function} fn - Async route handler function
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = { errorHandler, asyncHandler };
