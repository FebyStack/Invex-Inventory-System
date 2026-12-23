const { createHash } = require('node:crypto');
const { submission } = require('../src/utils/transaction');

/**
 * Makes a POST that carries an `Idempotency-Key` header save at most once per person, or per shared device. The key is claimed by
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
  return claim(req, key, next);
};

const claim = (req, key, next) => {
  const { who, ...body } = req.body ?? {}; // a PIN is encrypted anew for every try
  const hash = createHash('sha256').update(`${req.originalUrl}\n${JSON.stringify(body)}`).digest('hex');
  const { id, device } = req.user;
  return submission.run({ userId: device ? null : id, deviceId: device?.id ?? null, key, hash, saved: false }, next);
};

/** The same for a change that a shared device may make again with other values: `once` in the body is the key, and the PIN was given for it. After asPerson. */
const confirmedOnce = (req, res, next) => {
  if (!req.user.device) return next();
  const { once } = req.body;
  if (typeof once !== 'string' || !/^[\w-]{16,64}$/.test(once)) {
    return res.status(400).json({ success: false, code: 'INVALID_REQUEST', message: '`once` must be 16 to 64 letters, digits, - or _, new for every change.' });
  }
  return claim(req, once, next);
};

module.exports = { submitOnce, confirmedOnce };
