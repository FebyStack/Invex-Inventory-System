// Throwaway database for the database tests. Every run rebuilds `invex_test` from the repo files
// (database/database.sql, then every database/migrations/0*.sql in name order), so the tests always run
// against what a fresh build gives. It never touches Supabase, `inventory_db` or `invex`.
//
// Needs a local PostgreSQL and the psql / createdb / dropdb commands. Defaults fit macOS (socket in /tmp,
// user postgres, no password); elsewhere set TEST_DB_HOST=localhost and TEST_DB_PASSWORD. Two runs at the same time
// need their own database each: TEST_DB_NAME=invex_test_2 (the name must start with invex_test).
require('./env');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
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

function rebuild() {
  run('dropdb', ['--if-exists', DB.database]);
  run('createdb', [DB.database]);
  // database.sql builds an empty database without errors, so any error here stops the run.
  run('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-d', DB.database, '-f', 'database/database.sql']);
  const dir = path.join(root, 'database/migrations');
  for (const file of fs.readdirSync(dir).filter((f) => /^0.*\.sql$/.test(f)).sort()) {
    applyMigration(file);
  }
  // Roles are cluster-wide: this local test password is the reader's password on this local PostgreSQL only.
  runRetry('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-d', DB.database, '-c', `ALTER ROLE ${ASK_DB.user} PASSWORD '${ASK_DB.password}'`]);
}

// Rows every test starts from: two stores, three products, one batch.
async function seed(db) {
  const id = async (sql, params) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id;
  const user = await id(`INSERT INTO invex.users (username, password, full_name, role)
                         VALUES ('tester', 'x', 'Test User', 'super_admin')`);
  const category = await id(`INSERT INTO invex.categories (name) VALUES ('Test')`);
  const storeA = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Store A', 'A', 'store')`);
  const storeB = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Store B', 'B', 'store')`);
  // The seed-stock trigger gives every new product a 0 row at each location.
  const product = (name) => id(`INSERT INTO invex.products (name, sku, category_id, unit_price)
                                VALUES ($1, $1, $2, 10)`, [name, category]);
  const widget = await product('WIDGET');
  const gadget = await product('GADGET');
  const empty = await product('EMPTY');
  const setStock = (p, l, q) => db.query(
    'UPDATE invex.product_stock SET quantity = $3 WHERE product_id = $1 AND location_id = $2', [p, l, q]);
  await setStock(widget, storeA, 10);
  await setStock(gadget, storeA, 5);
  const batch = await id(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                          VALUES ($1, $2, 'LOT-1', 4, '2027-01-31')`, [widget, storeA]);
  return { user, storeA, storeB, widget, gadget, empty, batch };
}

async function connect() {
  const db = new Client(DB);
  await db.connect();
  return db;
}

module.exports = { DB, ASK_DB, rebuild, seed, connect, applyMigration };
