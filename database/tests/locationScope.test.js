// Staff move stock only at their own site: transfers leave from there (stock in and out: sync.test.js). Drives the real Express app against the throwaway test database. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DB, rebuild, seed, connect, setStock, signIn, addUser } = require('./setup');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', NOTIF_SCAN_INTERVAL_MS: '0',
});
const { pool } = require('../../backend/src/config/db');
const config = require('../../backend/src/config/env');
const app = require('../../backend/src/app');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

let db;
let ids;
let server;
let base;
let token;

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const stockAt = async (productId, locationId) => Number((await one(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [productId, locationId]))?.quantity ?? 0);
const api = async (method, url, body) => {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  await setStock(db, ids.widget, ids.storeB, 20);
  ids.recount = (await one("SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'")).id;
  token = await signIn(db, await addUser(db, 'staff-a', 'staff', ids.storeA));
  config.supabase.url = '';
  config.supabase.secretKey = '';
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db?.end();
  await pool.end();
});

const send = async (location_id, to_location_id, quantity) => (await api('POST', '/sync', { records: [{ id: randomUUID(), kind: 'transfer_send',
  location_id, made_at: new Date().toISOString(), live: true, data: { to_location_id, items: [{ product_id: ids.widget, quantity }] } }] })).body.results[0];

test('staff at A cannot pull stock from B with a transfer, and make no adjustments at all', async () => {
  const pull = await send(ids.storeB, ids.storeA, 20);
  assert.deepEqual([pull.status, pull.code], ['refused', 'LOCATION_FORBIDDEN']);
  for (const location_id of [ids.storeA, ids.storeB]) {
    const r = await api('POST', '/adjustments', { product_id: ids.widget, location_id, adjustment_type: 'INCREASE', quantity_change: 1, reason_code_id: ids.recount });
    assert.deepEqual([r.status, r.body.code], [403, 'NOT_ALLOWED']);
  }
  assert.equal(await stockAt(ids.widget, ids.storeB), 20);
});

test('staff at A can still send from A to B', async () => {
  const sent = await send(ids.storeA, ids.storeB, 1);
  assert.equal(sent.status, 'saved', JSON.stringify(sent));
  assert.equal(await stockAt(ids.widget, ids.storeA), 9);
  assert.equal(await stockAt(ids.widget, ids.storeB), 20, 'on its way, not there yet');
});
