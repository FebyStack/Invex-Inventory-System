// The app calls the stored procedures (migration 015) and audit rows name the signed-in user.
// Drives the real Express app on a local port against the throwaway test database. Run: pnpm test
// Each refusal below carries a message or status only the procedure path gives, so a pass shows the CALL was made.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { correct, DB, rebuild, seed, connect, signIn } = require('./setup');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', NOTIF_SCAN_INTERVAL_MS: '0',
});
const { pool, query, actor } = require('../../backend/src/config/db');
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
let auditStart;

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const api = async (method, url, body) => {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const stockAt = async (productId, locationId) => Number((await one(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [productId, locationId]))?.quantity ?? 0);

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  auditStart = (await one('SELECT COALESCE(MAX(id), 0)::int AS id FROM invex.audit_logs')).id;

  token = await signIn(db, ids.admin);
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

test('undoing an adjustment answers 409, not 500, when the stock it added is already gone', async () => {
  const id = await correct(db, { product_id: ids.empty, location_id: ids.storeA, quantity_change: 2, user_id: ids.admin });
  const { body: { results: [used] } } = await api('POST', '/sync', { device_time: new Date().toISOString(), records: [{
    id: randomUUID(), kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: true,
    data: { reason: 'used', items: [{ product_id: ids.empty, quantity: 2 }] } }] });
  assert.equal(used.status, 'saved', JSON.stringify(used));

  const r = await api('POST', `/records/correction/${id}/undo`, {});

  assert.deepEqual([r.status, r.body.code], [409, 'ALREADY_USED']);
  assert.equal((await one('SELECT is_deleted FROM invex.stock_adjustments WHERE id = $1', [id])).is_deleted, false);
});

test('DELETE /products/:id runs sp_soft_delete_product', async () => {
  const missing = await api('DELETE', '/products/999999');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.message, 'Product not found.');

  const done = await api('DELETE', `/products/${ids.empty}`);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal((await one('SELECT is_deleted FROM invex.products WHERE id = $1', [ids.empty])).is_deleted, true);

  const again = await api('DELETE', `/products/${ids.empty}`);
  assert.equal(again.status, 404);

  const stocked = await api('DELETE', `/products/${ids.gadget}`);
  assert.deepEqual([stocked.status, stocked.body.code], [409, 'PRODUCT_IN_USE'], JSON.stringify(stocked.body));
  assert.match(stocked.body.message, /pieces? at Store A/);
});

test('a single write outside a transaction is audited with its author too', async () => {
  const order = await one('SELECT max(id) AS id FROM invex.orders');
  await actor.run({ user_id: ids.admin, device_id: null }, () => query(`UPDATE invex.orders SET notes = 'renamed' WHERE id = $1`, [order.id]));

  const row = await one(`SELECT changed_by FROM invex.audit_logs
                          WHERE table_name = 'orders' AND record_id = $1 AND action = 'UPDATE' ORDER BY id DESC LIMIT 1`, [order.id]);
  assert.equal(row.changed_by, ids.admin);
});

test('every audit row the API wrote names the signed-in user', async () => {
  const written = await q(
    'SELECT table_name, action, changed_by FROM invex.audit_logs WHERE id > $1', [auditStart]);

  assert.ok(written.length > 5, `only ${written.length} audit rows`);
  assert.deepEqual(written.filter((r) => r.changed_by !== ids.admin), []);
  assert.deepEqual([...new Set(written.map((r) => r.table_name))].sort(), ['orders', 'product_stock', 'products', 'stock_adjustments']);
});
