const { isStuck, isAway } = require('../src/config/db');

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

  const [status, message] = answerFor(err);
  console.error('❌ Error:', String(err.message).slice(0, 500)); // PostgreSQL quotes the value it refuses, however long
  if (process.env.NODE_ENV === 'development') {
    console.error(err.stack);
  }

  res.status(status).json({ success: false, message });
};

/** What the client is told about an error nobody answered on purpose. The database's own words stay in the log. */
function answerFor(err) {
  if (isAway(err)) return [503, 'Invex cannot reach its database. Try again in a moment.'];
  if (isStuck(err) || err.code === '57014') return [503, 'Invex took too long to answer. Try again.'];
  if (err.severity) { // PostgreSQL
    if (err.code === '23505') return [409, 'That already exists.'];
    if (err.code === '23503') return [409, 'That refers to something that does not exist, or is still in use.'];
    if (/^(22|23|P0)/.test(err.code)) return [400, 'Some of what was sent is not valid. Check it and try again.'];
  } else if (err.name === 'MulterError') {
    return [400, err.message];
  } else if (err.statusCode >= 400) { // set by our own code, with a message to show; or by Express and its parsers, in their words
    return [err.statusCode, 'expose' in err || err instanceof URIError ? 'The request could not be read.' : err.message];
  }
  return [500, 'Something went wrong. Try again.'];
}

/**
 * Async handler wrapper to catch errors in async route handlers
 * and forward them to the error middleware.
 * @param {Function} fn - Async route handler function
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = { errorHandler, asyncHandler };
