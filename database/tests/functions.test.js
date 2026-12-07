// Read function tests (migration 016): each function against the seed, including the edge cases the API relies on.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, seed, connect } = require('./setup');

let db;
let ids;

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
});
after(() => db?.end());

// Each test runs in a transaction that is rolled back, so every test starts from the seed.
const it = (name, fn) => test(name, async () => {
  await db.query('BEGIN');
  try {
    await fn();
  } finally {
    await db.query('ROLLBACK');
  }
});

const rows = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => Object.values((await rows(sql, params))[0])[0];

it('fn_get_available_stock returns what is on hand, 0 where there is no stock row', async () => {
  assert.equal(await one('SELECT invex.fn_get_available_stock($1, $2)', [ids.widget, ids.storeA]), 10);
  assert.equal(await one('SELECT invex.fn_get_available_stock($1, $2)', [ids.widget, ids.storeB]), 0);
  assert.equal(await one('SELECT invex.fn_get_available_stock($1, $2)', [-1, -1]), 0);
});

it('fn_calculate_order_total sums quantity x unit price over live items only', async () => {
  const order = (await rows(`INSERT INTO invex.orders (order_type, destination_location_id, user_id)
                             VALUES ('IN', $1, $2) RETURNING id`, [ids.storeA, ids.user]))[0].id;
  assert.equal(await one('SELECT invex.fn_calculate_order_total($1)', [order]), '0.00');
  await db.query(`INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price)
                  VALUES ($1, $2, 3, 12.50), ($1, $3, 2, 4.25)`, [order, ids.widget, ids.gadget]);
  assert.equal(await one('SELECT invex.fn_calculate_order_total($1)', [order]), '46.00');
  await db.query('UPDATE invex.order_items SET is_deleted = TRUE WHERE order_id = $1 AND product_id = $2', [order, ids.gadget]);
  assert.equal(await one('SELECT invex.fn_calculate_order_total($1)', [order]), '37.50');
});

it('fn_get_low_stock lists stocked products at or below reorder level, worst first, by location', async () => {
  await db.query(`UPDATE invex.product_stock SET location_sku = 'SKU-' || product_id || '-' || location_id
                  WHERE location_id = $1 AND location_sku IS NULL`, [ids.storeA]);
  await db.query('UPDATE invex.products SET reorder_level = 8 WHERE id = ANY($1)', [[ids.widget, ids.gadget]]);

  // Widget 10 > 8 is fine; gadget 5 <= 8 is low; empty has no reorder level.
  const all = await rows('SELECT product_id, current_stock, reorder_level FROM invex.fn_get_low_stock(NULL)');
  assert.deepEqual(all, [{ product_id: ids.gadget, current_stock: 5, reorder_level: 8 }]);
  assert.deepEqual(await rows('SELECT product_id FROM invex.fn_get_low_stock($1)', [ids.storeB]), []);

  await db.query('UPDATE invex.products SET reorder_level = 12 WHERE id = $1', [ids.widget]);
  // Gadget is 3 short, widget 2 short: gadget first.
  const order = (await rows('SELECT product_id FROM invex.fn_get_low_stock($1)', [ids.storeA])).map((r) => r.product_id);
  assert.deepEqual(order, [ids.gadget, ids.widget]);
});

it('fn_get_expiring_batches keeps expired and in-window batches, drops later and deleted ones', async () => {
  const add = (batch, days, qty) => db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                                              VALUES ($1, $2, $3, $4, CURRENT_DATE + $5::int)`,
  [ids.gadget, ids.storeA, batch, qty, days]);
  await add('OLD', -3, 1);
  await add('SOON', 5, 2);
  await add('EMPTY', 6, 0);
  await add('LATER', 60, 2);

  const got = await rows(`SELECT batch_no, quantity, days_until_expiry, today = CURRENT_DATE AS today_ok
                          FROM invex.fn_get_expiring_batches(30, $1) WHERE product_id = $2`, [ids.storeA, ids.gadget]);
  assert.deepEqual(got, [
    { batch_no: 'OLD', quantity: 1, days_until_expiry: -3, today_ok: true },
    { batch_no: 'SOON', quantity: 2, days_until_expiry: 5, today_ok: true },
    { batch_no: 'EMPTY', quantity: 0, days_until_expiry: 6, today_ok: true },
  ]);

  await db.query(`UPDATE invex.product_batches SET is_deleted = TRUE WHERE batch_no = 'SOON'`);
  assert.equal(await one(`SELECT count(*)::int FROM invex.fn_get_expiring_batches(30, $1) WHERE product_id = $2`,
    [ids.storeA, ids.gadget]), 2);
  assert.equal(await one(`SELECT count(*)::int FROM invex.fn_get_expiring_batches(30, $1) WHERE product_id = $2`,
    [ids.storeB, ids.gadget]), 0);
});

it('only the app\'s login may run the read functions; the Ask login and Supabase API roles may not', async () => {
  const callable = await rows(`SELECT r.rolname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                                CROSS JOIN pg_roles r
                                WHERE n.nspname = 'invex'
                                  AND p.proname IN ('fn_get_available_stock', 'fn_calculate_order_total',
                                                    'fn_get_low_stock', 'fn_get_expiring_batches')
                                  AND r.rolname IN ('invex_ask_reader', 'anon', 'authenticated')
                                  AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`);
  assert.deepEqual(callable, []);
});
