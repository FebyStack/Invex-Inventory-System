// Staff and sub admins move stock only at their own location: stock in lands there, stock out and transfers leave
// from there. Drives the real Express app against the throwaway test database. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { DB, rebuild, seed, connect } = require('./setup');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', NOTIF_SCAN_INTERVAL_MS: '0',
});
const jwt = require('jsonwebtoken');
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
  await db.query('UPDATE invex.product_stock SET quantity = 20 WHERE product_id = $1 AND location_id = $2', [ids.widget, ids.storeB]);
  ids.transferReason = (await one("SELECT id FROM invex.reason_codes WHERE code = 'TRANSFER'")).id;
  const staff = (await one(`INSERT INTO invex.users (username, password, full_name, role, location_id)
                            VALUES ('staff-a', 'x', 'Staff A', 'staff', $1) RETURNING id`, [ids.storeA])).id;
  token = jwt.sign({ id: staff, username: 'staff-a', role: 'staff', location_id: ids.storeA }, config.jwt.secret);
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
const line = (quantity) => [{ product_id: ids.widget, quantity, unit_price: 10 }];

test('staff at A cannot move stock at B by naming A on the other side of an order', async () => {
  refused(await api('POST', '/orders', { order_type: 'OUT', source_location_id: ids.storeB, destination_location_id: ids.storeA, items: line(5) }));
  refused(await api('POST', '/orders', { order_type: 'IN', source_location_id: ids.storeA, destination_location_id: ids.storeB, items: line(5) }));
  refused(await api('POST', '/orders', { order_type: 'TRANSFER', source_location_id: ids.storeB, destination_location_id: ids.storeA, items: line(5) }));
  assert.equal(await stockAt(ids.widget, ids.storeB), 20);
  assert.equal(await stockAt(ids.widget, ids.storeA), 10);
});

test('staff at A cannot pull stock from B with a transfer or a transfer adjustment', async () => {
  refused(await api('POST', '/transfers', { product_id: ids.widget, from_location_id: ids.storeB, to_location_id: ids.storeA, quantity: 20 }));
  refused(await api('POST', '/adjustments', {
    product_id: ids.widget, location_id: ids.storeB, to_location_id: ids.storeA, adjustment_type: 'TRANSFER',
    quantity_change: 20, reason_code_id: ids.transferReason,
  }));
  assert.equal(await stockAt(ids.widget, ids.storeB), 20);
});

test('staff at A can still receive into A and send from A to B', async () => {
  const stockIn = await api('POST', '/orders', { order_type: 'IN', destination_location_id: ids.storeA, items: line(2) });
  assert.equal(stockIn.status, 201, JSON.stringify(stockIn.body));
  const send = await api('POST', '/transfers', { product_id: ids.widget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 1 });
  assert.equal(send.status, 201, JSON.stringify(send.body));
  assert.equal(await stockAt(ids.widget, ids.storeA), 11);
  assert.equal(await stockAt(ids.widget, ids.storeB), 21);
});
