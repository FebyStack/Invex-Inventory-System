const { Client } = require('pg');
const { pool, query } = require('../src/config/db');

// One row per backup (migration 027). Its unique indexes let one backup run at a time, and one nightly one per day, over all
// servers that share the database.
const RUN = `id, day IS NULL AS manual, started_at, finished_at, ok, bytes::float8 AS bytes, file, message`;

// Who makes a backup holds this lock, on a connection of its own, from before the row is there until it is finished. When the
// server stops, however it does, the database lets go of it: an open row without the lock is one that nobody works on.
const LOCK = 27027;
const HOLDERS = `pg_locks k JOIN pg_database d ON d.oid = k.database AND d.datname = current_database()
  WHERE k.locktype = 'advisory' AND k.classid = 0 AND k.objid = ${LOCK} AND k.objsubid = 1 AND k.granted`;

/** Takes the lock: { lost, release }, or null when another has it. `lost` is a signal: the connection broke, so others think we stopped. */
async function hold() {
  const client = new Client(pool.options);
  const lost = new AbortController();
  client.on('error', () => lost.abort());
  let look;
  const release = async () => { // unlocked by name: a pooler may keep the connection when we leave it
    clearInterval(look);
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK]).catch(() => {});
    await client.end().catch(() => {});
  };
  try {
    await client.connect();
    // A computer that lost its power says nothing: the database asks after a minute of silence.
    await client.query('SET tcp_keepalives_idle = 60; SET tcp_keepalives_interval = 10; SET tcp_keepalives_count = 3');
    if (!(await client.query('SELECT pg_try_advisory_lock($1) AS got', [LOCK])).rows[0].got) { await release(); return null; }
  } catch (err) {
    await release();
    throw err;
  }
  look = setInterval(() => client.query('SELECT 1').catch(() => lost.abort()), 30_000);
  return { lost: lost.signal, release };
}

// Whether a backup may start now: none is open, and the night has none yet. One that a stopping server cut off is tried again, but
// not for ever: it may be the backup that stops the server.
const FREE = `NOT EXISTS (SELECT 1 FROM invex.backup_runs WHERE finished_at IS NULL OR (day = $1::date AND NOT stopped AND (set_up OR NOT $2::boolean)))
  AND (SELECT count(*) < 3 FROM invex.backup_runs WHERE day = $1::date AND stopped)`;

/** Claims a backup: of the night of `day`, or one that `userId` asked for. Returns { run, lock }, or null when it is not ours to make. */
async function claim({ day = null, setUp = true, userId = null }) {
  if (!(await query(`SELECT ${FREE} AS free`, [day, setUp])).rows[0].free) return null;
  const lock = await hold();
  if (!lock) return null;
  try {
    const { rows: [run] } = await query(
      `INSERT INTO invex.backup_runs (day, set_up, started_by) SELECT $1::date, $2::boolean, $3::int WHERE ${FREE} ON CONFLICT DO NOTHING RETURNING ${RUN}`,
      [day, setUp, userId]);
    if (run) return { run, lock };
  } catch (err) {
    await lock.release();
    throw err;
  }
  await lock.release();
  return null;
}

const finish = (id, { ok, bytes = null, file = null, message = null, folder = null }) => query(
  'UPDATE invex.backup_runs SET finished_at = now(), ok = $2, bytes = $3, file = $4, message = $5, folder = $6 WHERE id = $1 AND finished_at IS NULL',
  [id, ok, bytes, file, message?.slice(0, 300), folder]);

/** Something to know about a good one. */
const note = (id, message) => query('UPDATE invex.backup_runs SET message = $2 WHERE id = $1', [id, message]);

/** Ends the run of a server that stopped half way. True when there was one. None takes an hour, whoever still holds the lock then. */
async function closeStopped() {
  await query(`SELECT pg_terminate_backend(a.pid) FROM pg_stat_activity a WHERE a.usename = current_user AND a.pid IN (SELECT k.pid FROM ${HOLDERS})
    AND EXISTS (SELECT 1 FROM invex.backup_runs WHERE finished_at IS NULL AND started_at < now() - INTERVAL '1 hour')`);
  return (await query(
    `UPDATE invex.backup_runs SET finished_at = now(), ok = FALSE, stopped = TRUE, message = 'Not finished: the server stopped during this backup.'
      WHERE finished_at IS NULL AND (started_at < now() - INTERVAL '1 hour' OR NOT EXISTS (SELECT 1 FROM ${HOLDERS}))`)).rowCount > 0;
}

/** Whether there must be older backups in this folder: a good one went into it before, or the last good one is from before a restore, which forgets the folder. */
const wroteTo = async (folder) => (await query(
  `SELECT EXISTS (SELECT 1 FROM invex.backup_runs WHERE ok AND folder = $1)
       OR COALESCE((SELECT folder IS NULL FROM invex.backup_runs WHERE ok ORDER BY id DESC LIMIT 1), FALSE) AS yes`, [folder])).rows[0].yes;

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

module.exports = { claim, finish, note, closeStopped, wroteTo, database, overview };
