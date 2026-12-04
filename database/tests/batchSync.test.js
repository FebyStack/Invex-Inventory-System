// Batch quantities follow stock on every movement (stockModel.syncBatches), plus the 014 backfill.
// Drives the real Express app on a local port against the throwaway test database. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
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
const ok = async (method, url, body) => {
  const r = await api(method, url, body);
  assert.ok(r.status < 300, `${method} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

// batch_no → quantity of non-deleted batches for a product at a location
const batches = async (productId, locationId) => Object.fromEntries((await q(
  `SELECT batch_no, quantity FROM invex.product_batches
    WHERE product_id = $1 AND location_id = $2 AND is_deleted = FALSE ORDER BY batch_no`,
  [productId, locationId])).map((r) => [r.batch_no, r.quantity]));
const stockAt = async (productId, locationId) => Number((await one(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [productId, locationId]))?.quantity ?? 0);
const noDrift = async (productId = ids.med) => {
  assert.deepEqual(await q('SELECT * FROM invex.vw_batch_drift WHERE product_id = $1', [productId]), []);
};

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  const id = async (sql, params) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id;
  ids.storeC = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Store C', 'C', 'store')`);
  ids.category = (await one('SELECT id FROM invex.categories LIMIT 1')).id;
  ids.med = await id(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
                      VALUES ('MED', 'MED', $1, 10, TRUE)`, [ids.category]);
  await db.query('UPDATE invex.product_stock SET quantity = 10 WHERE product_id = $1 AND location_id = $2', [ids.med, ids.storeA]);
  ids.init = await id(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                       VALUES ($1, $2, 'INIT-MED', 6, '2027-06-30')`, [ids.med, ids.storeA]);
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'LOT-E', 4, '2027-01-15')`, [ids.med, ids.storeA]);
  // Untracked product with a batch that must never move.
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'G-1', 3, '2027-02-01')`, [ids.gadget, ids.storeA]);
  ids.reason = (await one(`SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'`)).id;
  ids.reasonT = (await one(`SELECT id FROM invex.reason_codes WHERE code = 'TRANSFER'`)).id;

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

const order = (order_type, items, extra) => ok('POST', '/orders', { order_type, items, ...extra });
const inOrder = (loc, item) => order('IN', [{ unit_price: 1, ...item }], { destination_location_id: loc });
const outOrder = (loc, item) => order('OUT', [{ unit_price: 1, ...item }], { source_location_id: loc });

test('starts in step', async () => { await noDrift(); });

test('IN without a batch tops up the INIT batch', async () => {
  await inOrder(ids.storeA, { product_id: ids.med, quantity: 5 });
  assert.deepEqual(await batches(ids.med, ids.storeA), { 'INIT-MED': 11, 'LOT-E': 4 });
  await noDrift();
});

test('IN with batch_no fills that batch once; deleting it takes it back', async () => {
  const created = await inOrder(ids.storeA, { product_id: ids.med, quantity: 3, batch_no: 'LOT-N', expiry_date: '2027-03-01' });
  assert.deepEqual(await batches(ids.med, ids.storeA), { 'INIT-MED': 11, 'LOT-E': 4, 'LOT-N': 3 });
  await noDrift();
  await ok('DELETE', `/orders/${created.data.id}`);
  assert.deepEqual(await batches(ids.med, ids.storeA), { 'INIT-MED': 11, 'LOT-E': 4, 'LOT-N': 0 });
  await noDrift();
});

test('OUT drains the earliest expiry first; deleting it puts the stock back', async () => {
  const created = await outOrder(ids.storeA, { product_id: ids.med, quantity: 6 });
  assert.deepEqual(await batches(ids.med, ids.storeA), { 'INIT-MED': 9, 'LOT-E': 0, 'LOT-N': 0 });
  await noDrift();
  await ok('DELETE', `/orders/${created.data.id}`);
  assert.equal(await stockAt(ids.med, ids.storeA), 15);
  await noDrift();
});

test('OUT never takes a batch below 0 and does not fail when batches are short', async () => {
  const short = (await one(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
                            VALUES ('SHORT', 'SHORT', $1, 10, TRUE) RETURNING id`, [ids.category])).id;
  await db.query('UPDATE invex.product_stock SET quantity = 5 WHERE product_id = $1 AND location_id = $2', [short, ids.storeA]);
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'S-1', 2, '2027-01-01')`, [short, ids.storeA]);
  const r = await api('POST', '/orders', { order_type: 'OUT', source_location_id: ids.storeA,
    items: [{ product_id: short, quantity: 3, unit_price: 1 }] });
  assert.equal(r.status, 201);
  assert.deepEqual(await batches(short, ids.storeA), { 'S-1': 0 });
  assert.equal(await stockAt(short, ids.storeA), 2);
});

test('TRANSFER order moves the same batch numbers and its delete moves them back', async () => {
  const before = await batches(ids.med, ids.storeA);
  const created = await order('TRANSFER', [{ product_id: ids.med, quantity: 4, unit_price: 1 }],
    { source_location_id: ids.storeA, destination_location_id: ids.storeB });
  assert.deepEqual(await batches(ids.med, ids.storeB), { 'INIT-MED': 4 });
  await noDrift();
  await ok('DELETE', `/orders/${created.data.id}`);
  assert.deepEqual(await batches(ids.med, ids.storeA), before);
  assert.deepEqual(await batches(ids.med, ids.storeB), { 'INIT-MED': 0 });
  await noDrift();
});

test('TRANSFER adjustment follows the chosen batch and keeps the body batch_id', async () => {
  // Give LOT-E stock again so the chosen batch is not the first-expiring one by accident.
  await inOrder(ids.storeA, { product_id: ids.med, quantity: 2, batch_no: 'LOT-E', expiry_date: '2027-01-15' });
  const created = await ok('POST', '/adjustments', { product_id: ids.med, location_id: ids.storeA, to_location_id: ids.storeB,
    batch_id: ids.init, adjustment_type: 'TRANSFER', quantity_change: 3, reason_code_id: ids.reasonT });
  assert.equal(created.data.batch_id, ids.init);
  assert.equal((await batches(ids.med, ids.storeA))['LOT-E'], 2);
  assert.equal((await batches(ids.med, ids.storeB))['INIT-MED'], 3);
  await noDrift();
  await ok('DELETE', `/adjustments/${created.data.id}`);
  assert.equal((await batches(ids.med, ids.storeB))['INIT-MED'], 0);
  await noDrift();
});

test('a batch_id of another product is ignored as a hint', async () => {
  const created = await ok('POST', '/adjustments', { product_id: ids.med, location_id: ids.storeA,
    batch_id: ids.batch, adjustment_type: 'DECREASE', quantity_change: 1, reason_code_id: ids.reason });
  assert.equal(created.data.batch_id, ids.batch);
  assert.equal((await batches(ids.med, ids.storeA))['LOT-E'], 1);
  await noDrift();
  await ok('DELETE', `/adjustments/${created.data.id}`);
  await noDrift();
});

test('/api/transfers with and without batch_id, into a batch_no whose expiry differs', async () => {
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'LOT-E', 0, '2028-01-01')`, [ids.med, ids.storeB]);
  const lotE = (await one(`SELECT id FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND batch_no = 'LOT-E'`,
    [ids.med, ids.storeA])).id;
  const r = await api('POST', '/transfers', { from_location_id: ids.storeA, to_location_id: ids.storeB,
    product_id: ids.med, batch_id: lotE, quantity: 1 });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.batch_id, lotE);
  assert.equal((await batches(ids.med, ids.storeA))['LOT-E'], 0);
  assert.equal((await batches(ids.med, ids.storeB))['LOT-E'], 1);
  assert.equal((await one(`SELECT expiry_date::text AS d FROM invex.product_batches
                           WHERE product_id = $1 AND location_id = $2 AND batch_no = 'LOT-E'`, [ids.med, ids.storeB])).d, '2028-01-01');
  await noDrift();

  await ok('POST', '/transfers', { from_location_id: ids.storeA, to_location_id: ids.storeB, product_id: ids.med, quantity: 1 });
  await noDrift();

  const missing = await api('POST', '/transfers', { from_location_id: ids.storeA, to_location_id: ids.storeB,
    product_id: ids.med, batch_id: 999999, quantity: 1 });
  assert.equal(missing.status, 404);
  const tooMany = await api('POST', '/transfers', { from_location_id: ids.storeA, to_location_id: ids.storeB,
    product_id: ids.med, batch_id: lotE, quantity: 1 });
  assert.equal(tooMany.status, 400);
  await noDrift();
});

test('set-stock and adjust-stock', async () => {
  await ok('POST', `/products/${ids.med}/set-stock`, { target_quantity: 30, location_id: ids.storeA });
  await noDrift();
  await ok('POST', `/products/${ids.med}/adjust-stock`, { changes: [{ location_id: ids.storeA, target_quantity: 2 }] });
  await noDrift();
});

test('import-stock', async () => {
  await ok('POST', '/locations/import-stock', { product_id: ids.med, allocations: [{ location_id: ids.storeB, quantity: 7 }] });
  await noDrift();
});

test('a location with no batch gets INIT-<sku> with the copied expiry', async () => {
  await inOrder(ids.storeC, { product_id: ids.med, quantity: 4 });
  const row = await one(`SELECT batch_no, quantity, expiry_date::text AS d FROM invex.product_batches
                          WHERE product_id = $1 AND location_id = $2`, [ids.med, ids.storeC]);
  assert.deepEqual(row, { batch_no: 'INIT-MED', quantity: 4, d: '2027-06-30' });
  await noDrift();
});

test('product create with expiry and initial quantity fills its INIT batch', async () => {
  const created = await ok('POST', '/products', { name: 'NEWMED', location_id: ids.storeA, category_id: ids.category,
    unit_price: 3, track_expiry: true, expiry_date: '2027-09-09', initial_quantity: 8 });
  assert.deepEqual(Object.values(await batches(created.data.id, ids.storeA)), [8]);
  await noDrift(created.data.id);
});

test('product edit seeds a new INIT batch with the stock no other batch covers', async () => {
  const p = (await one(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
                        VALUES ('LATE', 'LATE', $1, 10, FALSE) RETURNING id`, [ids.category])).id;
  await db.query('UPDATE invex.product_stock SET quantity = 9 WHERE product_id = $1 AND location_id = $2', [p, ids.storeA]);
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'L-1', 2, '2027-01-01')`, [p, ids.storeA]);
  await ok('PUT', `/products/${p}`, { track_expiry: true, expiry_date: '2027-08-08' });
  assert.deepEqual(await batches(p, ids.storeA), { 'INIT-LATE': 7, 'L-1': 2 });
  await noDrift(p);
});

test('CSV import adds the imported quantity to the INIT batch', async () => {
  const r = await ok('POST', '/import/products/commit', { rows: [{ name: 'CSVMED', unit_price: 2, initial_quantity: 7,
    expiry_date: '2027-05-01', location_id: ids.storeA, category_id: ids.category }] });
  const p = r.data[0].id;
  assert.deepEqual(Object.values(await batches(p, ids.storeA)), [7]);
  await noDrift(p);
});

test('untracked products keep their batches untouched', async () => {
  await inOrder(ids.storeA, { product_id: ids.gadget, quantity: 2 });
  await outOrder(ids.storeA, { product_id: ids.gadget, quantity: 1 });
  assert.deepEqual(await batches(ids.gadget, ids.storeA), { 'G-1': 3 });
});

test('an untracked product still honours a named batch on IN and its delete', async () => {
  const created = await inOrder(ids.storeA, { product_id: ids.empty, quantity: 5, batch_no: 'U-1', expiry_date: '2027-04-04' });
  assert.deepEqual(await batches(ids.empty, ids.storeA), { 'U-1': 5 });
  await ok('DELETE', `/orders/${created.data.id}`);
  assert.deepEqual(await batches(ids.empty, ids.storeA), { 'U-1': 0 });
});

test('an untracked product still honours a named batch on /api/transfers', async () => {
  await inOrder(ids.storeA, { product_id: ids.empty, quantity: 4, batch_no: 'U-1', expiry_date: '2027-04-04' });
  await inOrder(ids.storeA, { product_id: ids.empty, quantity: 3, batch_no: 'U-2', expiry_date: '2027-01-01' });
  const u1 = (await one(`SELECT id FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND batch_no = 'U-1'`,
    [ids.empty, ids.storeA])).id;
  await ok('POST', '/transfers', { from_location_id: ids.storeA, to_location_id: ids.storeB,
    product_id: ids.empty, batch_id: u1, quantity: 3 });
  assert.deepEqual(await batches(ids.empty, ids.storeA), { 'U-1': 1, 'U-2': 3 });
  assert.deepEqual(await batches(ids.empty, ids.storeB), { 'U-1': 3 });
  // No hint: an untracked product's batches stay as they are.
  await ok('POST', '/transfers', { from_location_id: ids.storeA, to_location_id: ids.storeB, product_id: ids.empty, quantity: 1 });
  assert.deepEqual(await batches(ids.empty, ids.storeA), { 'U-1': 1, 'U-2': 3 });
  assert.deepEqual(await batches(ids.empty, ids.storeB), { 'U-1': 3 });
});

test('014 backfill closes drift and is a no-op when run again', async () => {
  await db.query(`UPDATE invex.product_batches SET quantity = quantity + 5
                   WHERE product_id = $1 AND location_id = $2 AND batch_no = 'INIT-MED'`, [ids.med, ids.storeA]);
  await db.query(`UPDATE invex.product_batches SET quantity = 0 WHERE product_id = $1 AND location_id = $2`, [ids.med, ids.storeC]);
  assert.equal((await q('SELECT * FROM invex.vw_batch_drift WHERE product_id = $1', [ids.med])).length, 2);
  const totals = () => q(`SELECT location_id, batch_no, quantity FROM invex.product_batches ORDER BY id`);
  const run = () => execFileSync('psql', ['-h', DB.host, '-p', String(DB.port), '-U', DB.user, '-q', '-v', 'ON_ERROR_STOP=1',
    '-d', DB.database, '-f', path.join(__dirname, '../migrations/014_batch_backfill.sql')],
  { env: { ...process.env, PGPASSWORD: DB.password } });
  run();
  await noDrift();
  const first = await totals();
  run();
  assert.deepEqual(await totals(), first);
  assert.deepEqual(await batches(ids.gadget, ids.storeA), { 'G-1': 3 });
});
