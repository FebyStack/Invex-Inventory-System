// backend/src/utils/callProcedure.js against the throwaway test database. Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { DB, rebuild, seed, connect } = require('./setup');

// Point the backend's pool at invex_test. Values already in process.env win over backend/.env (Supabase).
Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test',
});
const { pool } = require('../../backend/src/config/db');
const { callProcedure } = require('../../backend/src/utils/callProcedure');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

let db;
let ids;

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  ids.recount = (await db.query("SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'")).rows[0].id;
});
after(async () => {
  await db?.end();
  await pool.end();
});

// Read through a second connection, so only committed work is visible.
const stockAt = async (product, location) => (await db.query(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [product, location])).rows[0].quantity;
const adjust = (type, qty, reasonCodeId) => [ids.widget, ids.storeA, type, qty, reasonCodeId, ids.user, null, null, null];
const take = (qty) => adjust('DECREASE', qty, ids.recount);

test('callProcedure returns the INOUT values and commits', async () => {
  const startA = await stockAt(ids.widget, ids.storeA);

  const result = await callProcedure('sp_adjust_stock', take(2));

  assert.ok(Number.isInteger(result.p_adjustment_id));
  assert.equal(await stockAt(ids.widget, ids.storeA), startA - 2);
});

test('callProcedure turns a refusal into a 400 with the database message and rolls back', async () => {
  const startA = await stockAt(ids.widget, ids.storeA);

  await assert.rejects(callProcedure('sp_adjust_stock', take(999)), {
    name: 'HttpError', statusCode: 400, message: `Insufficient stock at site. Available: ${startA}, requested: 999.`,
  });
  assert.equal(await stockAt(ids.widget, ids.storeA), startA);
});

test('callProcedure answers 400 when a CHECK constraint refuses the row', async () => {
  const found = (await db.query("SELECT id FROM invex.reason_codes WHERE code = 'FOUND'")).rows[0].id;

  await assert.rejects(callProcedure('sp_adjust_stock', adjust('INCREASE', 0, found)), { name: 'HttpError', statusCode: 400 });
});

test('callProcedure answers 409 when a referenced row does not exist', async () => {
  await assert.rejects(callProcedure('sp_adjust_stock', adjust('INCREASE', 1, 999999)), { name: 'HttpError', statusCode: 409 });
});

test('callProcedure runs `before` in the same transaction, so a refusal undoes it too', async () => {
  const before = (client) => client.query("INSERT INTO invex.categories (name) VALUES ('written by before')");

  await assert.rejects(callProcedure('sp_adjust_stock', take(999), { before }), { statusCode: 400 });
  const left = (await db.query("SELECT count(*)::int AS n FROM invex.categories WHERE name = 'written by before'")).rows[0].n;
  assert.equal(left, 0);

  await callProcedure('sp_adjust_stock', take(1), { before });
  const kept = (await db.query("SELECT count(*)::int AS n FROM invex.categories WHERE name = 'written by before'")).rows[0].n;
  assert.equal(kept, 1);
});
