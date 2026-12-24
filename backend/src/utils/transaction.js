const { AsyncLocalStorage } = require('node:async_hooks');
const { pool, isStuck, actor, setActor, takeShare } = require('../config/db');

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

/** The keyed submission this request carries: { userId, deviceId, key, hash, saved } (set by backend/middleware/submitOnce.js). */
const submission = new AsyncLocalStorage();

/**
 * Claim the submission's key inside its transaction. A repeat sent at the same moment waits on the unique key until
 * the first one commits (then it is a duplicate) or rolls back (then it goes ahead).
 */
const claimSubmission = async (client, { userId, deviceId, key, hash }) => {
  const claimed = await client.query(
    'INSERT INTO invex.submissions (user_id, device_id, key, request_hash) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
    [userId, deviceId, key, hash]);
  if (claimed.rowCount === 1) return;
  const { rows: [first] } = await client.query(
    'SELECT request_hash FROM invex.submissions WHERE (user_id = $1 OR device_id = $2) AND key = $3', [userId, deviceId, key]);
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
 *  - `again`: `work` changes nothing but the database, so it may run a second time when two waited for each other and the database
 *    stopped this one.
 */
const withTransaction = async (work, { again = false } = {}) => {
  // Whoever sent the request becomes the author of every audit row this transaction writes.
  const who = actor.getStore();
  const giveBack = await takeShare(who);
  // What `work` asks outside of the transaction must not wait for a place that this transaction has.
  const once = () => (who ? actor.run({ ...who, holds: true }, run, work, who) : run(work));
  try {
    return await once().catch((err) => {
      if (again && err.code === '40P01') return once();
      throw err;
    });
  } finally {
    giveBack();
  }
};

const run = async (work, who) => {
  const client = await pool.connect();
  const sent = submission.getStore();
  let rollbackError;
  try {
    await client.query('BEGIN');
    if (who) await setActor(client, who);
    if (sent && !sent.saved) await claimSubmission(client, sent);
    const result = await work(client);
    await client.query('COMMIT');
    if (sent) sent.saved = true;
    return result;
  } catch (err) {
    if (isStuck(err)) rollbackError = err;
    else {
      try {
        await client.query('ROLLBACK');
      } catch (e) {
        rollbackError = e;
      }
    }
    // trg_site_open (migration 024): something was on its way to a site that was deleted meanwhile.
    if (err.code === 'SITE1') throw new HttpError(400, 'That site was deleted, so nothing can be added there. Choose another site.', { code: 'INVALID_SITE' });
    // "Out of range": a stock is a whole number up to MAX_INT (input.js).
    if (err.code === '22003') throw new HttpError(409, 'This would be more than 2,147,483,647 pieces, the most that Invex can count. Check the numbers.', { code: 'TOO_MANY_IN_STOCK' });
    throw err;
  } finally {
    // A connection whose ROLLBACK failed is in an unknown state: passing the error makes the pool discard it.
    client.release(rollbackError);
  }
};

module.exports = { withTransaction, HttpError, submission };
