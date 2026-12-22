// Staff move stock only at their own site: transfers leave from there (stock in and out: sync.test.js). Drives the real Express app against the throwaway test database. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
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

const refused = (r) => {
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.code, 'LOCATION_FORBIDDEN');
};

test('staff at A cannot pull stock from B with a transfer, and make no adjustments at all', async () => {
  refused(await api('POST', '/transfers', { product_id: ids.widget, from_location_id: ids.storeB, to_location_id: ids.storeA, quantity: 20 }));
  for (const location_id of [ids.storeA, ids.storeB]) {
    const r = await api('POST', '/adjustments', { product_id: ids.widget, location_id, adjustment_type: 'INCREASE', quantity_change: 1, reason_code_id: ids.recount });
    assert.deepEqual([r.status, r.body.code], [403, 'NOT_ALLOWED']);
  }
  assert.equal(await stockAt(ids.widget, ids.storeB), 20);
});

test('staff at A can still send from A to B', async () => {
  const send = await api('POST', '/transfers', { product_id: ids.widget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 1 });
  assert.equal(send.status, 201, JSON.stringify(send.body));
  assert.equal(await stockAt(ids.widget, ids.storeA), 9);
  assert.equal(await stockAt(ids.widget, ids.storeB), 21);
});
