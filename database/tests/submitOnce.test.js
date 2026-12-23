// A stock form sent twice (double tap, or a retry after the connection dropped) moves the stock once.
// Drives the real Express app against the throwaway test database. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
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
const tokenFor = (id) => jwt.sign({ id, username: `u${id}`, role: 'super_admin', location_id: null }, config.jwt.secret);
const post = async (url, body, key, userId = ids.user) => {
  const res = await fetch(`${base}/api${url}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(userId)}`, ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const stockAt = async (productId, locationId) => Number((await db.query(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [productId, locationId])).rows[0]?.quantity ?? 0);
const stockIn = (quantity) => ({
  order_type: 'IN', destination_location_id: ids.storeA, items: [{ product_id: ids.widget, quantity, unit_price: 1 }],
});

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  ids.other = (await db.query(`INSERT INTO invex.users (username, password, full_name, role)
                               VALUES ('other', 'x', 'Other User', 'super_admin') RETURNING id`)).rows[0].id;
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

test('the same submission sent again answers success and moves the stock once', async () => {
  const start = await stockAt(ids.widget, ids.storeA);
  const key = randomUUID();
  assert.equal((await post('/orders', stockIn(3), key)).status, 201);
  const again = await post('/orders', stockIn(3), key);

  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.success, true);
  assert.equal(again.body.duplicate, true);
  assert.equal(await stockAt(ids.widget, ids.storeA), start + 3);
});

test('two taps at the same moment move the stock once', async () => {
  const start = await stockAt(ids.widget, ids.storeA);
  const key = randomUUID();
  const replies = await Promise.all([1, 2, 3].map(() => post('/orders', stockIn(2), key)));

  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(await stockAt(ids.widget, ids.storeA), start + 2);
});

test('a refused submission can be corrected and sent with the same key', async () => {
  const start = await stockAt(ids.widget, ids.storeA);
  const key = randomUUID();
  const out = (quantity) => ({
    order_type: 'OUT', source_location_id: ids.storeA, items: [{ product_id: ids.widget, quantity, unit_price: 1 }],
  });
  assert.equal((await post('/orders', out(9999), key)).status, 400);
  assert.equal((await post('/orders', out(1), key)).status, 201);
  assert.equal(await stockAt(ids.widget, ids.storeA), start - 1);
});

test('changing a saved submission and resending it is refused, not ignored', async () => {
  const start = await stockAt(ids.widget, ids.storeA);
  const key = randomUUID();
  await post('/orders', stockIn(1), key);
  const changed = await post('/orders', stockIn(5), key);

  assert.equal(changed.status, 409);
  assert.equal(changed.body.code, 'ALREADY_SAVED');
  assert.equal(await stockAt(ids.widget, ids.storeA), start + 1);
});

test('a key belongs to the user who sent it', async () => {
  const start = await stockAt(ids.widget, ids.storeA);
  const key = randomUUID();
  assert.equal((await post('/orders', stockIn(1), key)).status, 201);
  assert.equal((await post('/orders', stockIn(1), key, ids.other)).status, 201);
  assert.equal(await stockAt(ids.widget, ids.storeA), start + 2);
});

test('adjustments, transfers, stock import and quick edits are covered too', async () => {
  const recount = (await db.query("SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'")).rows[0].id;
  const cases = [
    ['/adjustments', { product_id: ids.gadget, location_id: ids.storeA, adjustment_type: 'INCREASE', quantity_change: 4, reason_code_id: recount }, 4],
    ['/transfers', { product_id: ids.gadget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 1 }, -1],
    ['/locations/import-stock', { product_id: ids.gadget, allocations: [{ location_id: ids.storeA, quantity: 6 }] }, 6],
  ];
  for (const [url, body, change] of cases) {
    const start = await stockAt(ids.gadget, ids.storeA);
    const key = randomUUID();
    const first = await post(url, body, key);
    assert.ok(first.status < 300, `${url}: ${JSON.stringify(first.body)}`);
    assert.equal((await post(url, body, key)).body.duplicate, true, url);
    assert.equal(await stockAt(ids.gadget, ids.storeA), start + change, url);
  }
  const key = randomUUID();
  const edit = { changes: [{ location_id: ids.storeA, target_quantity: 20 }] };
  assert.equal((await post(`/products/${ids.gadget}/adjust-stock`, edit, key)).status, 200);
  assert.equal((await post(`/products/${ids.gadget}/adjust-stock`, edit, key)).body.duplicate, true);
});

test('requests without a key work as before, and a malformed key is refused', async () => {
  const start = await stockAt(ids.widget, ids.storeA);
  assert.equal((await post('/orders', stockIn(1))).status, 201);
  assert.equal((await post('/orders', stockIn(1))).status, 201);
  assert.equal((await post('/orders', stockIn(1), 'x')).status, 400);
  assert.equal(await stockAt(ids.widget, ids.storeA), start + 2);
});

test('a user with saved submissions can still be deleted', async () => {
  const { rows: [{ id }] } = await db.query(`INSERT INTO invex.users (username, password, full_name, role)
                                             VALUES ('leaver', 'x', 'Leaver', 'staff') RETURNING id`);
  await db.query('INSERT INTO invex.submissions (user_id, key, request_hash) VALUES ($1, $2, $3)', [id, randomUUID(), 'a'.repeat(64)]);
  await db.query('DELETE FROM invex.users WHERE id = $1', [id]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM invex.submissions WHERE user_id = $1', [id])).rows[0].n, 0);
});
