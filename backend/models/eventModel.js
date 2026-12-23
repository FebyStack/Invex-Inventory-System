const { pool } = require('../src/config/db');
const { describeError } = require('../src/utils/describeError');

// What the super admin sees about sign-ins, errors and messages that failed (migration 026). Nobody waits for these rows, and
// one that cannot be written disturbs nothing.
const quietly = (work) => work.catch((err) => console.error('[events] not noted:', describeError(err)));

// Anybody can cause a wrong sign-in, so what is kept has a limit: so many alike an hour, and so many in all a day. Older than 90
// days goes.
const MOST = { alike: 10, a_day: 1000 };

/** Adds `row` to `table` within that limit. `alike`: the columns that make two rows the same. */
const add = (table, row, alike) => {
  const columns = Object.keys(row);
  const list = (of, names) => names.map((name) => `${of}.${name}`).join(', ');
  return quietly(pool.query(
    `WITH old AS (DELETE FROM invex.${table} WHERE created_at < now() - INTERVAL '90 days')
     INSERT INTO invex.${table} (${columns.join(', ')})
     SELECT ${list('n', columns)} FROM jsonb_populate_record(NULL::invex.${table}, $1::jsonb) n
      WHERE (SELECT count(*) FROM invex.${table} o WHERE o.created_at > now() - INTERVAL '1 hour'
                AND (${list('o', alike)}) IS NOT DISTINCT FROM (${list('n', alike)})) < $2
        AND (SELECT count(*) FROM invex.${table} o WHERE o.created_at > now() - INTERVAL '1 day') < $3`,
    [JSON.stringify(row), MOST.alike, MOST.a_day]));
};

/**
 * A wrong password or PIN: `type` as in the table. `user` is the account it was for, or null when there is none: then nothing of
 * what was typed is kept, because people type their password in the wrong field.
 */
const security = (type, user, deviceId = null) => add('security_events',
  { type, user_id: user?.id ?? null, username: user?.username ?? null, device_id: deviceId }, ['type', 'user_id']);

const known = /^([a-z][a-z.-]{0,30}|\d{1,10})$/;
/** An address without its query, and without anything in it that is not a word of ours or a number. */
const cleanPath = (url) => url.split('?')[0].split('/').map((part) => (!part || known.test(part) ? part : '…')).join('/').slice(0, 200);

/** Something went wrong inside the server while it answered `req` with `status`. */
const serverError = (req, status, err) => add('server_errors',
  { method: req.method, path: cleanPath(req.originalUrl), status, message: describeError(err), user_id: req.user?.id ?? null }, ['message']);

/** A message did not reach a browser; `reason` is a short code. */
const pushFailure = (reason) => quietly(pool.query(
  `WITH old AS (DELETE FROM invex.push_failures WHERE hour < now() - INTERVAL '90 days')
   INSERT INTO invex.push_failures AS f (hour, reason) VALUES (date_trunc('hour', now()), $1)
   ON CONFLICT (hour, reason) DO UPDATE SET count = f.count + 1`, [reason.slice(0, 100)]));

module.exports = { security, serverError, pushFailure };
