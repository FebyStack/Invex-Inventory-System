// Throwaway database for the database tests. Every run rebuilds `invex_test` from the repo files
// (database/database.sql, then every database/migrations/0*.sql in name order), so the tests always run
// against what a fresh build gives. It never touches Supabase, `inventory_db` or `invex`.
//
// Needs a local PostgreSQL and the psql / createdb / dropdb commands. Defaults fit macOS (socket in /tmp,
// user postgres, no password); elsewhere set TEST_DB_HOST=localhost and TEST_DB_PASSWORD. Two runs at the same time
// need their own database each: TEST_DB_NAME=invex_test_2 (the name must start with invex_test).
require('./env');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { Client } = require('pg');

const root = path.resolve(__dirname, '../..');
const DB = {
  host: process.env.TEST_DB_HOST || '/tmp',
  port: Number(process.env.TEST_DB_PORT) || 5432,
  user: process.env.TEST_DB_USER || 'postgres',
  password: process.env.TEST_DB_PASSWORD || '',
  database: process.env.TEST_DB_NAME || 'invex_test',
};
// Ask's AI-written SQL logs in as this role (migration 013); the tests give it a local-only password.
const ASK_DB = { user: 'invex_ask_reader', password: 'test-only' };
if (!/^(\/|localhost$|127\.0\.0\.1$)/.test(DB.host)) {
  throw new Error(`Refusing to run database tests against ${DB.host}: local PostgreSQL only.`);
}
if (!/^invex_test\w*$/.test(DB.database)) throw new Error(`Refusing to drop ${DB.database}: TEST_DB_NAME must start with invex_test.`);

const run = (cmd, args) => execFileSync(cmd, ['-h', DB.host, '-p', String(DB.port), '-U', DB.user, ...args], {
  cwd: root,
  stdio: 'pipe',
  env: { ...process.env, PGPASSWORD: DB.password },
});

// Migration 013 changes a role, and roles are shared by the whole server: a second test run at the same moment can
// make that statement fail. It is safe to run again.
function runRetry(cmd, args) {
  for (let left = 5; ; left -= 1) {
    try { return run(cmd, args); }
    catch (err) {
      if (!left || !/concurrently updated|already exists|duplicate key/.test(String(err.stderr))) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

function applyMigration(file) {
  runRetry('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-d', DB.database, '-f', 'database/migrations/' + file]);
}

/** `upTo` ('018') stops after that migration, to test a later one on a database that already holds data. */
function rebuild({ upTo = '999' } = {}) {
  run('dropdb', ['--if-exists', DB.database]);
  run('createdb', [DB.database]);
  // database.sql builds an empty database without errors, so any error here stops the run.
  run('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-d', DB.database, '-f', 'database/database.sql']);
  const dir = path.join(root, 'database/migrations');
  for (const file of fs.readdirSync(dir).filter((f) => /^0.*\.sql$/.test(f) && f.slice(0, 3) <= upTo).sort()) {
    applyMigration(file);
  }
  // Roles are cluster-wide: this local test password is the reader's password on this local PostgreSQL only.
  runRetry('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-d', DB.database, '-c', `ALTER ROLE ${ASK_DB.user} PASSWORD '${ASK_DB.password}'`]);
}

// Rows every test starts from: two sites, three products, one batch, a super admin (`user`) and an admin.
async function seed(db) {
  const id = async (sql, params) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id;
  const user = await id(`INSERT INTO invex.users (username, password, full_name, role)
                         VALUES ('tester', 'x', 'Test User', 'super_admin')`);
  const admin = await addUser(db, 'manager', 'admin');
  const category = await id(`INSERT INTO invex.categories (name) VALUES ('Test')`);
  const storeA = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Store A', 'A', 'store')`);
  const storeB = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Store B', 'B', 'store')`);
  // Nothing to count: staff do not see how much there is of what they still have to count today. The count tests turn it on.
  await db.query(`DO $$ BEGIN IF to_regclass('invex.count_tasks') IS NOT NULL THEN UPDATE invex.locations SET daily_counts = 0; END IF; END $$`);
  const product = (name) => id(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
                                VALUES ($1, $1, $2, 10, FALSE)`, [name, category]);
  const widget = await product('WIDGET');
  const gadget = await product('GADGET');
  const empty = await product('EMPTY');
  await setStock(db, widget, storeA, 10);
  await setStock(db, gadget, storeA, 5);
  const batch = await id(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                          VALUES ($1, $2, 'LOT-1', 4, '2027-01-31')`, [widget, storeA]);
  return { user, admin, storeA, storeB, widget, gadget, empty, batch };
}

/** Puts `quantity` on the shelf. A product has no stock row at a site until it is first stocked there. */
const setStock = (db, product, location, quantity) => db.query(
  `INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, $3)
   ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = EXCLUDED.quantity`, [product, location, quantity]);

/** What counts as low and what to fill up to, at every site that has a stock row of `product` (one, or a list). */
const setLevels = (db, product, low, fill = low * 2) => db.query(
  'UPDATE invex.product_stock SET low_level = $2, fill_level = $3 WHERE product_id = ANY($1)', [[product].flat(), low, fill]);

/** Signs a user in without the password step: a session row plus the short-lived token the API expects. */
async function signIn(db, userId) {
  const { rows: [{ id }] } = await db.query(
    'INSERT INTO invex.sessions (user_id, token_hash) VALUES ($1, $2) RETURNING id', [userId, randomBytes(32).toString('hex')]);
  return jwt.sign({ sid: id }, process.env.JWT_SECRET, { expiresIn: '15m' });
}

/** Adds an account and returns its id. The password 'x' matches no hash, so it can only sign in through signIn(). */
const addUser = async (db, username, role, locationId = null) => (await db.query(
  `INSERT INTO invex.users (username, password, full_name, role, location_id) VALUES ($1, 'x', $1, $2, $3) RETURNING id`,
  [username, role, locationId])).rows[0].id;

async function connect() {
  const db = new Client(DB);
  await db.connect();
  return db;
}

/**
 * A correction as admins made them by hand before there were counts: those stay readable and can be undone. In the lot `batch_id`, or
 * the one of `lot` and `expiry_date`. Returns its id.
 */
async function correct(db, { product_id, location_id, adjustment_type = 'INCREASE', quantity_change, user_id, notes = null, batch_id = null, lot, expiry_date }) {
  const batch = expiry_date ? (await db.query('SELECT invex.fn_lot_for($1, $2, $3, $4) AS id', [product_id, location_id, lot ?? `EXP ${expiry_date}`, expiry_date])).rows[0].id : batch_id;
  const { id: reason } = (await db.query("SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'")).rows[0];
  return (await db.query('CALL invex.sp_adjust_stock($1, $2, $3, $4, $5, $6, $7, $8, NULL)', [product_id, location_id, adjustment_type, quantity_change, reason, user_id, notes, batch])).rows[0].p_adjustment_id;
}

module.exports = { correct, DB, ASK_DB, rebuild, seed, setStock, setLevels, signIn, addUser, connect, applyMigration };
