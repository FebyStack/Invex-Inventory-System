const { createHash } = require('node:crypto');
const { submission } = require('../src/utils/transaction');

/**
 * Makes a POST that carries an `Idempotency-Key` header save at most once per user. The key is claimed by
 * withTransaction in the same transaction as the stock change; a repeat answers 200 `{ success, duplicate: true }`,
 * and the same key with different contents answers 409 ALREADY_SAVED. Without the header nothing changes.
 * Must run after authenticate.
 */
const submitOnce = (req, res, next) => {
  const key = req.get('Idempotency-Key');
  if (req.method !== 'POST' || key === undefined) return next();
  if (!/^[\w-]{16,64}$/.test(key)) {
    return res.status(400).json({ success: false, message: 'Idempotency-Key must be 16 to 64 letters, digits, - or _.' });
  }
  const hash = createHash('sha256').update(`${req.originalUrl}\n${JSON.stringify(req.body ?? null)}`).digest('hex');
  return submission.run({ userId: req.user.id, key, hash, saved: false }, next);
};

module.exports = { submitOnce };
