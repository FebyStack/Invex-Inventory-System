const { AsyncLocalStorage } = require('node:async_hooks');
const { pool, actor, SET_ACTOR } = require('../config/db');

/**
 * An expected failure with a ready HTTP answer, e.g. `throw new HttpError(404, 'Batch not found.')`.
 * Thrown inside withTransaction() it rolls the transaction back; the global error handler then replies
 * `{ success: false, message, ...extra }` with this status.
 */
class HttpError extends Error {
  constructor(statusCode, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

/** The keyed submission this request carries: { userId, key, hash, saved } (set by backend/middleware/submitOnce.js). */
const submission = new AsyncLocalStorage();

/**
 * Claim the submission's key inside its transaction. A repeat sent at the same moment waits on the primary key until
 * the first one commits (then it is a duplicate) or rolls back (then it goes ahead).
 */
const claimSubmission = async (client, { userId, key, hash }) => {
  const claimed = await client.query(
    'INSERT INTO invex.submissions (user_id, key, request_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [userId, key, hash]);
  if (claimed.rowCount === 1) return;
  const { rows: [first] } = await client.query(
    'SELECT request_hash FROM invex.submissions WHERE user_id = $1 AND key = $2', [userId, key]);
  if (first.request_hash === hash) throw new HttpError(200, 'Already saved.', { success: true, duplicate: true });
  throw new HttpError(409, 'Your first try was already saved, so this change was not. Close this form and check the records.',
    { code: 'ALREADY_SAVED' });
};

/**
 * Run `work(client)` in one database transaction. This is the only place that issues BEGIN / COMMIT / ROLLBACK:
 *
 *   connect → BEGIN → work(client) ─ returns → COMMIT   → release → result
 *                                  └ throws  → ROLLBACK → release → same error rethrown
 *
 * Rules for callers:
 *  - Validate the request and send 4xx replies BEFORE calling this. Do not call `res` inside `work`;
 *    to stop early, throw (HttpError for an expected failure).
 *  - Pass `client` to every model call inside `work`. A call that uses the shared pool instead runs
 *    outside the transaction and takes a second connection (the pool is small on the shared database).
 */
const withTransaction = async (work) => {
  const client = await pool.connect();
  const sent = submission.getStore();
  let rollbackError;
  try {
    await client.query('BEGIN');
    // The signed-in user becomes the author of every audit row this transaction writes.
    const userId = actor.getStore();
    if (userId != null) await client.query(SET_ACTOR, [String(userId)]);
    if (sent && !sent.saved) await claimSubmission(client, sent);
    const result = await work(client);
    await client.query('COMMIT');
    if (sent) sent.saved = true;
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (e) {
      rollbackError = e;
    }
    throw err;
  } finally {
    // A connection whose ROLLBACK failed is in an unknown state: passing the error makes the pool discard it.
    client.release(rollbackError);
  }
};

module.exports = { withTransaction, HttpError, submission };
