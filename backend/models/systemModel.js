const { query } = require('../src/config/db');
const { rolesWith } = require('../src/utils/capabilities');
const sessionModel = require('./sessionModel');

// What the System page shows, one query per card (services/systemService).

/**
 * Every site with its opening hours, its last hourly run, and the hours of the last day that were dealt with: `done`. One that was
 * claimed with something to send and not finished ten minutes later was not: its server stopped.
 */
const hourly = async () => (await query(
  `SELECT l.id AS location_id, l.name AS location_name, to_char(l.open_time, 'HH24:MI') AS open_time, to_char(l.close_time, 'HH24:MI') AS close_time,
          l.created_at::timestamptz AS since, (SELECT max(s.hour) FROM invex.restock_sends s WHERE s.location_id = l.id) AS last_run,
          ARRAY(SELECT s.hour FROM invex.restock_sends s WHERE s.location_id = l.id AND s.hour > now() - INTERVAL '25 hours'
                   AND (s.items = 0 OR s.sent IS NOT NULL OR s.created_at > now() - INTERVAL '10 minutes')) AS done
     FROM invex.locations l WHERE NOT l.is_deleted ORDER BY l.name, l.id`)).rows;

const pushFailures = async () => (await query(
  `SELECT reason, sum(count)::int AS count FROM invex.push_failures WHERE hour > now() - INTERVAL '1 day' GROUP BY 1 ORDER BY 2 DESC, 1`)).rows;

/** Wrong passwords and PINs of the last day by account; the row without a name is everything typed that no account has. */
const signInEvents = async () => (await query(
  `SELECT e.user_id, COALESCE(u.username, e.username) AS username, u.full_name, l.name AS location_name,
          count(*) FILTER (WHERE e.type = 'sign_in_failed')::int AS sign_in_failed, count(*) FILTER (WHERE e.type = 'pin_failed')::int AS pin_failed,
          count(*) FILTER (WHERE e.type = 'pin_locked')::int AS pin_locked,
          count(*) FILTER (WHERE e.type = 'account_disabled_try')::int AS account_disabled_try, max(e.created_at) AS last_at
     FROM invex.security_events e LEFT JOIN invex.users u ON u.id = e.user_id LEFT JOIN invex.locations l ON l.id = u.location_id
    WHERE e.created_at > now() - INTERVAL '1 day' GROUP BY 1, 2, 3, 4 ORDER BY max(e.created_at) DESC`)).rows;

const lockedPins = async () => (await query(
  `SELECT u.id AS user_id, u.username, u.full_name, l.name AS location_name, u.pin_locked_until AS until
     FROM invex.users u LEFT JOIN invex.locations l ON l.id = u.location_id
    WHERE u.pin_locked_until > now() AND NOT u.is_deleted ORDER BY u.pin_locked_until DESC`)).rows;

/** The newest 20 of the last day, each with the `total`. */
const errors = async () => (await query(
  `SELECT e.id::int AS id, e.method, e.path, e.status, e.message, u.username, e.created_at, count(*) OVER ()::int AS total
     FROM invex.server_errors e LEFT JOIN invex.users u ON u.id = e.user_id
    WHERE e.created_at > now() - INTERVAL '1 day' ORDER BY e.id DESC LIMIT 20`)).rows;

const databaseSize = async () => (await query('SELECT pg_database_size(current_database())::float8 AS bytes')).rows[0].bytes;
const biggestTables = async () => (await query(
  `SELECT c.relname AS name, pg_total_relation_size(c.oid)::float8 AS bytes, GREATEST(c.reltuples, 0)::float8 AS rows
     FROM pg_class c WHERE c.relnamespace = 'invex'::regnamespace AND c.relkind = 'r' ORDER BY 2 DESC, 1 LIMIT 5`)).rows;

/** What an admin has to decide: the kinds of reviews that wait, and transfers with missing pieces ('transfer_short'). */
const waiting = async () => (await query(
  `SELECT kind, count(*)::int AS count, min(at) AS oldest_at
     FROM (SELECT kind, created_at AS at FROM invex.stock_reviews WHERE status = 'waiting'
           UNION ALL SELECT 'transfer_short', received_at FROM invex.transfers WHERE status = 'short') w GROUP BY 1 ORDER BY 3`)).rows;

// The database keeps no list of its migrations, so each is told by something it made. A new migration goes on top.
const MIGRATIONS = [
  ['028_count_between', 'invex.idx_stock_reviews_write_offs'],
  ['027_system_health', 'invex.backup_runs'], ['026_counts', 'invex.counts'], ['025_transfers', 'invex.transfers'],
  ['024_what_if_fixes', 'invex.vw_usable_stock'], ['023_restock_push_labels', 'invex.restock_sends'], ['022_scan_undo_devices', 'invex.devices'],
  ['021_product_photos_barcodes', 'invex.product_photos'], ['020_offline_sync', 'invex.stock_reviews'], ['019_roles_sites_signin', 'invex.sessions'],
  ['018_submissions', 'invex.submissions'],
];
const NAMES_AND_MADE = [MIGRATIONS.map(([name]) => name), MIGRATIONS.map(([, made]) => made)];
const migration = async () => (await query(
  `SELECT m.name FROM unnest($1::text[], $2::text[]) WITH ORDINALITY m(name, made, place) WHERE to_regclass(m.made) IS NOT NULL ORDER BY m.place LIMIT 1`,
  NAMES_AND_MADE)).rows[0]?.name ?? null;
/** The files this version needs and the database does not have, in the order to run them. */
const missingMigrations = async (client = { query }) => (await client.query(
  `SELECT m.name || '.sql' AS file FROM unnest($1::text[], $2::text[]) m(name, made) WHERE to_regclass(m.made) IS NULL ORDER BY m.name`,
  NAMES_AND_MADE)).rows.map((m) => m.file);

/** Browsers of people who move stock, and shared devices, that are signed in for a day or longer and did not sync in the last one. */
const notSynced = async () => (await query(
  `SELECT s.id AS session_id, u.id AS user_id, COALESCE(NULLIF(u.full_name, ''), u.username) AS person, d.name AS shared_name, s.user_agent,
          l.name AS location_name, s.last_sync_at, s.waiting ${sessionModel.FROM}
      AND (d.id IS NOT NULL OR u.role = ANY($1)) AND COALESCE(s.last_sync_at, s.created_at) < now() - INTERVAL '1 day'
    ORDER BY COALESCE(s.waiting, 0) DESC, s.last_sync_at NULLS FIRST, s.id LIMIT 100`, [rolesWith('stock.move')])).rows;

module.exports = { hourly, pushFailures, signInEvents, lockedPins, errors, databaseSize, biggestTables, waiting, MIGRATIONS, migration, missingMigrations, notSynced };
