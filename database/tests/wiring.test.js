// The app calls the stored procedures (migration 015) and audit rows name the signed-in user.
// Drives the real Express app on a local port against the throwaway test database. Run: pnpm test
// Each refusal below carries a message or status only the procedure path gives, so a pass shows the CALL was made.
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
const count = async (table) => (await one(`SELECT count(*)::int AS n FROM invex.${table}`)).n;

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  ids.recount = (await one("SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'")).id;
  auditStart = (await one('SELECT COALESCE(MAX(id), 0)::int AS id FROM invex.audit_logs')).id;

  token = jwt.sign({ id: ids.user, username: 'tester', role: 'super_admin', location_id: null }, config.jwt.secret);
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

test('POST /transfers runs sp_transfer_stock and answers with the saved transfer', async () => {
  const r = await api('POST', '/transfers', {
    product_id: ids.widget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 2, notes: 'wired',
  });

  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.quantity, 2);
  assert.equal(r.body.data.notes, 'wired');
  assert.ok(r.body.data.transferred_at);
  assert.equal(r.body.data.source_location_sku, 'A-001');
  assert.equal(r.body.data.destination_location_sku, 'B-001');
  assert.equal(await stockAt(ids.widget, ids.storeA), 8);
  assert.equal(await stockAt(ids.widget, ids.storeB), 2);
  const log = await one("SELECT user_id FROM invex.activity_logs WHERE action = 'TRANSFER' AND entity_id = $1", [r.body.data.id]);
  assert.equal(log.user_id, ids.user);
});

test('POST /transfers refuses more than the source holds with the procedure\'s message and changes nothing', async () => {
  const logs = await count('location_transfer_logs');
  const r = await api('POST', '/transfers', {
    product_id: ids.widget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 999,
  });

  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'Insufficient stock at source location. Available: 8, requested: 999.');
  assert.equal(await stockAt(ids.widget, ids.storeA), 8);
  assert.equal(await count('location_transfer_logs'), logs);
});

test('POST /transfers answers 404 for a batch that is not at the source', async () => {
  const r = await api('POST', '/transfers', {
    product_id: ids.gadget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 1, batch_id: ids.batch,
  });

  assert.equal(r.status, 404);
  assert.equal(r.body.message, 'Batch not found at source location.');
});

test('POST /orders IN runs sp_process_stock_in and generates the reference number', async () => {
  const r = await api('POST', '/orders', {
    order_type: 'IN', destination_location_id: ids.storeB, items: [{ product_id: ids.gadget, quantity: 4, unit_price: 5 }],
  });

  assert.equal(r.status, 201, JSON.stringify(r.body));
  const order = r.body.data;
  assert.equal(order.order_type, 'IN');
  assert.equal(order.user_id, ids.user);
  assert.ok(order.order_date);
  assert.match(order.reference_no, /^IN-B-002-\d{5}$/);
  assert.equal((await one('SELECT reference_no FROM invex.orders WHERE id = $1', [order.id])).reference_no, order.reference_no);
  assert.equal(await stockAt(ids.gadget, ids.storeB), 4);
});

test('POST /orders IN answers 409 for a product that does not exist and saves no order', async () => {
  const orders = await count('orders');
  const r = await api('POST', '/orders', {
    order_type: 'IN', destination_location_id: ids.storeB, items: [{ product_id: 999999, quantity: 1, unit_price: 1 }],
  });

  assert.equal(r.status, 409);
  assert.equal(await count('orders'), orders);
});

test('POST /orders OUT runs sp_process_stock_out; a short line undoes the whole order', async () => {
  const orders = await count('orders');
  const short = await api('POST', '/orders', {
    order_type: 'OUT', source_location_id: ids.storeA, items: [
      { product_id: ids.widget, quantity: 1, unit_price: 10 },
      { product_id: ids.gadget, quantity: 6, unit_price: 5 },
    ],
  });

  assert.equal(short.status, 400);
  assert.equal(short.body.message, `Insufficient stock for product ${ids.gadget}. Available: 5, requested: 6.`);
  assert.equal(await count('orders'), orders);
  assert.equal(await stockAt(ids.widget, ids.storeA), 8);

  const done = await api('POST', '/orders', {
    order_type: 'OUT', source_location_id: ids.storeA, reference_no: 'SO-77', items: [{ product_id: ids.gadget, quantity: 5, unit_price: 5 }],
  });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.data.reference_no, 'SO-77');
  assert.equal(await stockAt(ids.gadget, ids.storeA), 0);
});

test('POST /adjustments runs sp_adjust_stock and answers with the saved adjustment', async () => {
  const body = { product_id: ids.widget, location_id: ids.storeA, reason_code_id: ids.recount };
  const short = await api('POST', '/adjustments', { ...body, adjustment_type: 'DECREASE', quantity_change: 999 });
  assert.equal(short.status, 400);
  assert.equal(short.body.message, 'Insufficient stock at location. Available: 8, requested: 999.');

  const done = await api('POST', '/adjustments', { ...body, adjustment_type: 'INCREASE', quantity_change: 3, notes: 'count' });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.deepEqual(
    { type: done.body.data.adjustment_type, qty: done.body.data.quantity_change, user: done.body.data.user_id, notes: done.body.data.notes },
    { type: 'INCREASE', qty: 3, user: ids.user, notes: 'count' });
  assert.ok(done.body.data.adjustment_date);
  assert.equal(await stockAt(ids.widget, ids.storeA), 11);
});

test('DELETE /adjustments/:id answers 400, not 500, when the stock it added is already gone', async () => {
  const added = await api('POST', '/adjustments', {
    product_id: ids.empty, location_id: ids.storeA, reason_code_id: ids.recount, adjustment_type: 'INCREASE', quantity_change: 2,
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const sold = await api('POST', '/orders', {
    order_type: 'OUT', source_location_id: ids.storeA, items: [{ product_id: ids.empty, quantity: 2, unit_price: 1 }],
  });
  assert.equal(sold.status, 201, JSON.stringify(sold.body));

  const r = await api('DELETE', `/adjustments/${added.body.data.id}`);

  assert.equal(r.status, 400);
  assert.match(r.body.message, /Insufficient stock/);
  assert.equal((await one('SELECT is_deleted FROM invex.stock_adjustments WHERE id = $1', [added.body.data.id])).is_deleted, false);
});

test('POST /locations/import-stock answers 409, not 500, for a location that does not exist', async () => {
  const adjustments = await count('stock_adjustments');
  const r = await api('POST', '/locations/import-stock', {
    product_id: ids.widget, allocations: [{ location_id: ids.storeB, quantity: 1 }, { location_id: 999999, quantity: 1 }],
  });

  assert.equal(r.status, 409);
  assert.equal(await count('stock_adjustments'), adjustments);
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
});

test('a single write outside a transaction is audited with its author too', async () => {
  const order = await one("SELECT id FROM invex.orders WHERE reference_no = 'SO-77'");
  const r = await api('PUT', `/orders/${order.id}`, { reference_no: 'SO-78', notes: 'renamed' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const row = await one(`SELECT changed_by FROM invex.audit_logs
                          WHERE table_name = 'orders' AND record_id = $1 AND action = 'UPDATE' ORDER BY id DESC LIMIT 1`, [order.id]);
  assert.equal(row.changed_by, ids.user);
});

test('every audit row the API wrote names the signed-in user', async () => {
  const written = await q(
    'SELECT table_name, action, changed_by FROM invex.audit_logs WHERE id > $1', [auditStart]);

  assert.ok(written.length > 10, `only ${written.length} audit rows`);
  assert.deepEqual(written.filter((r) => r.changed_by !== ids.user), []);
  assert.deepEqual([...new Set(written.map((r) => r.table_name))].sort(), ['orders', 'product_stock', 'products', 'stock_adjustments']);
});
