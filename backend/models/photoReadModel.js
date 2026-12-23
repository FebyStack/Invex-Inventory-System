const { query } = require('../src/config/db');

const TODAY = `date_trunc('day', now() AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila'`;

/** Writes down one reading before it starts and returns its id, or null when today's `limit` is used up. Needs a transaction. */
async function start(client, { userId, purpose, limit }) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('invex.photo_reads'))"); // or two at once both take the last one
  const { rows: [row] } = await client.query(
    `INSERT INTO invex.photo_reads (user_id, purpose)
     SELECT $1, $2 WHERE (SELECT count(*) FROM invex.photo_reads WHERE created_at >= ${TODAY} AND outcome <> 'limit') < $3
     RETURNING id`, [userId, purpose, limit]);
  return row?.id ?? null;
}

const finish = (id, outcome, ms) => query('UPDATE invex.photo_reads SET outcome = $2, ms = $3 WHERE id = $1', [id, outcome, ms]);

/** How today's readings ended: [{ outcome, count }]. */
const today = async () => (await query(
  `SELECT outcome, count(*)::int AS count FROM invex.photo_reads WHERE created_at >= ${TODAY} GROUP BY 1 ORDER BY 2 DESC, 1`)).rows;

module.exports = { start, finish, today };
