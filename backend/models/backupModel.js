const { query } = require('../src/config/db');

// One row per backup (migration 027). Its unique indexes let one backup run at a time, and one nightly one per day, over all
// servers that share the database.
const RUN = `id, day IS NULL AS manual, started_at, finished_at, ok, bytes::float8 AS bytes, file, message`;

/** Claims a backup: of the night of `day`, or one that `userId` asked for. Returns the run, or undefined when it is not ours to make. */
const claim = async ({ day = null, setUp = true, userId = null }) => (await query(
  `INSERT INTO invex.backup_runs (day, set_up, started_by) SELECT $1::date, $2::boolean, $3::int
    WHERE NOT EXISTS (SELECT 1 FROM invex.backup_runs WHERE finished_at IS NULL OR (day = $1 AND (set_up OR NOT $2)))
   ON CONFLICT DO NOTHING RETURNING ${RUN}`, [day, setUp, userId])).rows[0];

const finish = (id, { ok, bytes = null, file = null, message = null }) => query(
  'UPDATE invex.backup_runs SET finished_at = now(), ok = $2, bytes = $3, file = $4, message = $5 WHERE id = $1', [id, ok, bytes, file, message?.slice(0, 300)]);

/** Ends the run of a server that stopped half way: none takes an hour. True when there was one. */
const closeStopped = async () => (await query(
  `UPDATE invex.backup_runs SET finished_at = now(), ok = FALSE, message = 'The server stopped during this backup.'
    WHERE finished_at IS NULL AND started_at < now() - INTERVAL '1 hour'`)).rowCount > 0;

/** What the database is, to check a backup against: { version: 18, tables: 41 }. */
const database = async () => (await query(
  `SELECT current_setting('server_version_num')::int / 10000 AS version,
          (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'invex') AS tables`)).rows[0];

/** For the System page: { running, last, last_good, failed }. */
async function overview() {
  const one = async (where) => (await query(`SELECT ${RUN} FROM invex.backup_runs WHERE ${where} ORDER BY id DESC LIMIT 1`)).rows[0] ?? null;
  const { rows: failed } = await query(
    `SELECT ${RUN} FROM invex.backup_runs WHERE NOT ok AND started_at > now() - INTERVAL '30 days' ORDER BY id DESC LIMIT 10`);
  return { running: await one('finished_at IS NULL'), last: await one('finished_at IS NOT NULL'), last_good: await one('ok'), failed };
}

module.exports = { claim, finish, closeStopped, database, overview };
