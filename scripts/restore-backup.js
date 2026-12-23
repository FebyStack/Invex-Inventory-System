#!/usr/bin/env node
/**
 * Puts a nightly backup (backend/services/backupService.js) back, into a new, empty database. README.md has it step by step.
 *
 *   node scripts/restore-backup.js <file> <database>          # shows what it would do, changes nothing
 *   node scripts/restore-backup.js <file> <database> --yes    # does it
 *
 * The database is one on the server in backend/.env, with that user; make it first. It never writes to the one Invex uses, nor to
 * one that has anything in it. The whole file is checked before the first change, and everything goes in or nothing does.
 * BACKUP_KEY is read from the environment or backend/.env, never from the command line.
 */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
process.env.NODE_ENV = 'production'; // no query log
const { Client } = require('pg');
const config = require('../backend/src/config/env');
const { pool } = require('../backend/src/config/db');
const { connection, version, misfit, restore } = require('../backend/services/pgTools');
const { readKey } = require('../backend/src/utils/backupBox');
const { getNextCode } = require('../backend/models/productModel');
const systemModel = require('../backend/models/systemModel');
const deviceModel = require('../backend/models/deviceModel');
const sessionModel = require('../backend/models/sessionModel');

/** A connection to `database` on the server the app uses. */
async function open(database) {
  const { host, port, user, password, ssl } = connection();
  const client = new Client({ host, port, user, password, ssl, database });
  try {
    await client.connect();
  } catch (err) {
    if (err.code === '3D000') throw new Error(`There is no database called ${database} on ${host}. Make an empty one first.`);
    throw err;
  }
  return client;
}

/** Everything in it that did not come with PostgreSQL, an extension or a new Supabase project. */
const contents = async (db) => (await db.query(
  `SELECT 1 FROM pg_namespace WHERE nspname = 'invex'
   UNION ALL SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND pg_get_userbyid(c.relowner) !~ '^supabase_'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')`)).rowCount;

/** Roles that get rights in the backup and are not on this server, such as the read-only login of Ask Invex. They cannot sign in. */
async function addRoles(db, sql) {
  const named = [...sql.matchAll(/^(?:GRANT|REVOKE) .* (?:TO|FROM) (?:"([^"]+)"|(\w+))(?: WITH GRANT OPTION)?;$/gm)].map(([, quoted, plain]) => quoted ?? plain);
  const { rows } = await db.query(
    `SELECT DISTINCT name, format('CREATE ROLE %I NOLOGIN', name) AS make FROM unnest($1::text[]) name
      WHERE name <> 'public' AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = name)`, [named.filter((name) => name !== 'PUBLIC')]);
  for (const { name, make } of rows) {
    await db.query(make).catch((err) => { throw new Error(`The role ${name} is missing and could not be made (${err.message}). Ask whoever runs the database server for it.`); });
    console.log(`Made the role ${name}, which cannot sign in.`);
  }
}

/**
 * What makes the copy safe to use, all of it or nothing. A device can hold records made after the backup, and a browser a sign-in:
 * the numbers in them must never mean something new. So everything that counts up goes on far ahead, further with every second
 * that passes (the same file may be put back twice), people sign in again, and shared devices wait until they are
 * confirmed: one that was removed since the backup would work again.
 * An id ends at 2,147,483,647. A restore takes 1,000,000 of that and 10 for each second since the backup: 26 million for a backup
 * of a month ago, so about 80 of those, or one of a file that is 6 years old. Then this must become bigint.
 * Returns when the backup was made, as text, when the file says so.
 */
async function makeSafe(db, database, file) {
  await db.query('BEGIN');
  // Product codes (P-00012) are counted from the highest there is (productModel.getNextCodes), so they need a number of their own.
  await db.query('CREATE SEQUENCE IF NOT EXISTS invex.product_codes_seq');
  await db.query(`SELECT setval('invex.product_codes_seq', $1)`, [(await getNextCode(db)).slice(2)]);
  await db.query(
    `SELECT setval(format('%I.%I', schemaname, sequencename)::regclass, COALESCE(last_value, 0) + 1000000 + 10 * GREATEST(0,
              floor(extract(epoch FROM now() - COALESCE((SELECT max(started_at) FROM invex.backup_runs WHERE finished_at IS NULL), '2026-12-01'))))::bigint)
       FROM pg_sequences WHERE schemaname = 'invex'`);
  await db.query('DELETE FROM invex.sessions WHERE device_id IS NULL');
  await sessionModel.doubtDevices(db);

  // The run that made this file was still open in it: the backup is as old as its start, not as this copy. It also knows which
  // time zone the older columns were written in. Without a folder the next backup looks for the older files first (backupModel.wroteTo).
  const { rows: [run] } = await db.query(
    `UPDATE invex.backup_runs SET finished_at = started_at, ok = TRUE, file = $1, bytes = $2 WHERE finished_at IS NULL
     RETURNING time_zone, to_char(started_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD "at" HH24:MI') AS made`,
    [path.basename(file).slice(0, 60), fs.statSync(file).size]);
  await db.query('UPDATE invex.backup_runs SET folder = NULL');
  if (run) await db.query(`ALTER DATABASE ${db.escapeIdentifier(database)} SET timezone TO ${db.escapeLiteral(run.time_zone)}`);
  await db.query('COMMIT');
  return run?.made;
}

async function report(db) {
  const { rows: tables } = await db.query(`SELECT relname AS name FROM pg_class WHERE relnamespace = 'invex'::regnamespace AND relkind = 'r' ORDER BY 1`);
  console.log('\nRows in every table:');
  for (const { name } of tables) {
    const { rows: [{ n }] } = await db.query(`SELECT count(*) AS n FROM invex.${db.escapeIdentifier(name)}`);
    console.log(`  ${name.padEnd(26)}${n}`);
  }
  const { rows: sites } = await db.query(
    `SELECT l.name, COALESCE(sum(s.quantity), 0)::int AS pieces FROM invex.locations l LEFT JOIN invex.product_stock s ON s.location_id = l.id
      WHERE NOT l.is_deleted GROUP BY l.id ORDER BY l.name`);
  console.log(`\nPieces in stock: ${sites.reduce((sum, site) => sum + site.pieces, 0)}`);
  for (const { name, pieces } of sites) console.log(`  ${name}: ${pieces}`);
}

/** Asks in a terminal which shared iPads are still in use, and confirms those. Without a terminal, or without an answer: none. */
async function askDevices(db) {
  const devices = await deviceModel.list(db);
  if (!devices.length) return;
  const day = (at) => at.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
  console.log(`\nShared iPads. None can read or send anything until it is confirmed:\n${
    devices.map((d, i) => `  ${i + 1}. ${d.name}, ${d.location_name}, set up ${day(d.created_at)}`).join('\n')}`);
  let chosen = [];
  if (process.stdin.isTTY) {
    const input = readline.createInterface({ input: process.stdin, output: process.stdout });
    input.setPrompt('Which are still in use, and were not removed since the backup? Type their numbers, like 1 3, or only press Enter for none: ');
    input.prompt();
    for await (const line of input) {
      chosen = line.split(/[\s,]+/).filter(Boolean).map((n) => devices[Number(n) - 1]);
      if (chosen.every(Boolean)) break;
      console.log('That is not on the list.');
      chosen = [];
      input.prompt();
    }
    input.close();
  }
  for (const { id } of chosen) await deviceModel.confirm(id, db);
  console.log(chosen.length ? `Confirmed: ${chosen.map((d) => d.name).join(', ')}.` : 'None was confirmed.');
}

async function main() {
  const args = process.argv.slice(2);
  const [file, database, ...more] = args.filter((arg) => arg !== '--yes');
  if (!database || more.length || [file, database].some((arg) => arg.startsWith('-'))) {
    throw new Error('Usage: node scripts/restore-backup.js <file> <database> [--yes]');
  }
  // pg_restore would read more than a name as a whole address.
  if (!/^\w[\w-]{0,62}$/.test(database)) throw new Error('The second word must be the name of a database: letters, numbers, - and _.');
  if (!fs.existsSync(file)) throw new Error(`${file} was not found.`);
  if (!fs.statSync(file).isFile()) throw new Error(`${file} is a folder, not a backup. Name the file in it, like invex-2027-01-31.dump.enc.`);
  readKey(config.backup.key);
  const app = connection();
  if (database === app.database) throw new Error(`${database} is the database Invex uses. Restore into a new, empty one, then let Invex use that.`);

  const db = await open(database);
  try {
    if (await contents(db)) throw new Error(`${database} is not empty. Nothing was changed. Restore into a new, empty database.`);
    const { rows: [{ server, mine }] } = await db.query(
      `SELECT current_setting('server_version_num')::int / 10000 AS server, pg_has_role(datdba, 'USAGE') AS mine FROM pg_database WHERE datname = current_database()`);
    if (!mine) throw new Error(`${database} belongs to another database user than ${app.user}. Make it with that one, or give it to ${app.user}.`);
    const wrong = misfit('pg_restore', await version('pg_restore'), server);
    if (wrong) throw new Error(wrong);

    console.log(`Backup:   ${path.resolve(file)}\nDatabase: ${database} on ${app.host}`);
    if (!args.includes('--yes')) return console.log('Nothing was changed. Is that right? Run it again with --yes.');

    console.log('Checking the whole file…');
    const sql = await restore(file, config.backup.key, ['--schema-only', '--file=-']);
    await addRoles(db, sql);
    console.log('Restoring…');
    await restore(file, config.backup.key, ['--no-owner', '--single-transaction', '--exit-on-error', '--no-password', `--dbname=${database}`], { database });
    const made = await makeSafe(db, database, file).catch((err) => {
      throw new Error(`${err.message}\n${database} is filled but NOT ready. Never let Invex use it: delete it, make a new one and run this again.`);
    });
    await report(db);
    await askDevices(db);
    const setting = config.db.connectionString ? `end the address in DATABASE_URL with /${database}` : `set DB_NAME=${database}`;
    const newer = systemModel.newerThan(await systemModel.migration(db));
    const time = made ? `${made} (Manila)` : 'the time of the backup';
    return console.log(`
Done. Everything is as it was ${made ? `on ${time}` : `at ${time}`}. What was changed after that is not in it.

First:
${newer.length ? `  - This backup is older than this Invex. Run these in the folder of Invex, in this order:
${newer.map((name) => `      psql -h ${app.host} -p ${app.port} -U ${app.user} -d ${database} -v ON_ERROR_STOP=1 -f database/migrations/${name}`).join('\n')}
` : ''}  - In backend/.env, ${setting}. BACKUP_KEY and BACKUP_DIR must be in it too, on a new computer as well.
  - Copy the backup files into BACKUP_DIR if they are not in it: the next backup looks for them there.
  - Stop Invex if it runs (Ctrl+C in its window) and start Invex again (pnpm start).

Then, before the others start:
  - Stock in, stock out, transfers and counts that were sent after ${time} are gone, also from the devices. Enter them
    again, or count every product.
  - Everybody is signed out and signs in again.
  - Accounts that were disabled since then work again: disable them again. Make new accounts again.
  - Roles, sites, passwords or PINs that were changed since then are the old ones again: change them again.

Then the shared iPads. One that is not confirmed reads and sends nothing, and keeps what waits on it:
  - Confirm those that are still in use, on the page Shared iPads. Every iPad that was removed since then is on that page again:
    remove it. Set up new ones again.
  - Look at To review: devices send what they still have. What belongs to a product or transfer that is lost waits there: make
    the product or the transfer again by hand, then refuse it.
  - What was saved under an account or iPad that is not in the backup stays on the device ("Needs attention"): enter it by hand.`);
  } finally {
    await db.end();
  }
}

main()
  .catch((err) => { console.error(`Not restored: ${err.message}`); process.exitCode = 1; })
  .finally(() => pool.end());
