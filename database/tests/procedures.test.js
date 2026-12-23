// Stored procedure tests: each one CALLs a procedure and reads back the rows the app reads.
// Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, seed, connect, setStock } = require('./setup');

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
const stockAt = async (product, location) => (await rows(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [product, location]))[0]?.quantity ?? 0;

// Undo a refused CALL the way the API's ROLLBACK does, so the test can read what is left.
const refused = async (sql, params, message) => {
  await db.query('SAVEPOINT before_call');
  await assert.rejects(db.query(sql, params), { message });
  await db.query('ROLLBACK TO SAVEPOINT before_call');
};

const TRANSFER = 'CALL invex.sp_transfer_stock($1, $2, $3, $4, $5, $6, $7, NULL)';

it('sp_transfer_stock moves stock between locations and logs it', async () => {
  const [{ p_transfer_id }] = await rows(TRANSFER, [ids.widget, ids.storeA, ids.storeB, 3, null, ids.user, 'test']);

  assert.equal(await stockAt(ids.widget, ids.storeA), 7);
  assert.equal(await stockAt(ids.widget, ids.storeB), 3);
  const [log] = await rows('SELECT product_id, from_location_id, to_location_id, quantity FROM invex.location_transfer_logs WHERE id = $1', [p_transfer_id]);
  assert.deepEqual(log, { product_id: ids.widget, from_location_id: ids.storeA, to_location_id: ids.storeB, quantity: 3 });
});

it('sp_transfer_stock refuses more than the source holds and changes nothing', async () => {
  await refused(TRANSFER, [ids.widget, ids.storeA, ids.storeB, 11, null, ids.user, null],
    'Insufficient stock at source location. Available: 10, requested: 11.');

  assert.equal(await stockAt(ids.widget, ids.storeA), 10);
  assert.equal(await stockAt(ids.widget, ids.storeB), 0);
  assert.equal((await rows('SELECT count(*)::int AS n FROM invex.location_transfer_logs'))[0].n, 0);
});

it('sp_transfer_stock refuses a quantity of 0', async () => {
  await refused(TRANSFER, [ids.widget, ids.storeA, ids.storeB, 0, null, ids.user, null],
    'Quantity must be greater than 0.');
});

it('sp_transfer_stock refuses the same source and destination', async () => {
  await refused(TRANSFER, [ids.widget, ids.storeA, ids.storeA, 1, null, ids.user, null],
    'Source and destination locations must be different.');
});

it('sp_transfer_stock moves the batch with the stock', async () => {
  await rows(TRANSFER, [ids.widget, ids.storeA, ids.storeB, 3, ids.batch, ids.user, null]);

  const batches = await rows(`SELECT location_id, batch_no, quantity, expiry_date::text AS expiry
                                FROM invex.product_batches WHERE product_id = $1 ORDER BY location_id`, [ids.widget]);
  assert.deepEqual(batches, [
    { location_id: ids.storeA, batch_no: 'LOT-1', quantity: 1, expiry: '2027-01-31' },
    { location_id: ids.storeB, batch_no: 'LOT-1', quantity: 3, expiry: '2027-01-31' },
  ]);
});

it('sp_transfer_stock refuses more than the batch holds', async () => {
  await refused(TRANSFER, [ids.widget, ids.storeA, ids.storeB, 5, ids.batch, ids.user, null],
    'Insufficient stock in batch LOT-1.');
});

it('sp_transfer_stock refuses a batch that is not at the source', async () => {
  await refused(TRANSFER, [ids.gadget, ids.storeA, ids.storeB, 1, ids.batch, ids.user, null],
    'Batch not found at source location.');
});

const ADJUST = 'CALL invex.sp_adjust_stock($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL)';
const reason = async (code) => (await rows('SELECT id FROM invex.reason_codes WHERE code = $1', [code]))[0].id;

it('sp_adjust_stock INCREASE adds stock and saves the adjustment', async () => {
  const [{ p_adjustment_id }] = await rows(ADJUST,
    [ids.widget, ids.storeA, 'INCREASE', 2, await reason('FOUND'), ids.user, 'found two', null, null]);

  assert.equal(await stockAt(ids.widget, ids.storeA), 12);
  const [saved] = await rows('SELECT adjustment_type, quantity_change, user_id FROM invex.stock_adjustments WHERE id = $1', [p_adjustment_id]);
  assert.deepEqual(saved, { adjustment_type: 'INCREASE', quantity_change: 2, user_id: ids.user });
});

it('sp_adjust_stock DECREASE removes stock', async () => {
  await rows(ADJUST, [ids.widget, ids.storeA, 'DECREASE', 2, await reason('DAMAGED'), ids.user, null, null, null]);

  assert.equal(await stockAt(ids.widget, ids.storeA), 8);
});

it('sp_adjust_stock DECREASE refuses more than the location holds and changes nothing', async () => {
  await refused(ADJUST, [ids.widget, ids.storeA, 'DECREASE', 11, await reason('DAMAGED'), ids.user, null, null, null],
    'Insufficient stock at location. Available: 10, requested: 11.');

  assert.equal(await stockAt(ids.widget, ids.storeA), 10);
  assert.equal((await rows('SELECT count(*)::int AS n FROM invex.stock_adjustments'))[0].n, 0);
});

it('sp_adjust_stock TRANSFER moves stock to the destination', async () => {
  await rows(ADJUST, [ids.widget, ids.storeA, 'TRANSFER', 4, await reason('TRANSFER'), ids.user, null, null, ids.storeB]);

  assert.equal(await stockAt(ids.widget, ids.storeA), 6);
  assert.equal(await stockAt(ids.widget, ids.storeB), 4);
});

it('sp_adjust_stock TRANSFER refuses a missing destination', async () => {
  await refused(ADJUST, [ids.widget, ids.storeA, 'TRANSFER', 1, await reason('TRANSFER'), ids.user, null, null, null],
    'A transfer needs a destination location.');
});

const DELETE_PRODUCT = 'CALL invex.sp_soft_delete_product($1, $2)';

it('sp_soft_delete_product hides a product with no stock', async () => {
  await rows(DELETE_PRODUCT, [ids.empty, ids.user]);

  const [product] = await rows('SELECT is_deleted, deleted_at IS NOT NULL AS stamped FROM invex.products WHERE id = $1', [ids.empty]);
  assert.deepEqual(product, { is_deleted: true, stamped: true });
});

it('sp_soft_delete_product refuses while a site has pieces, waits for an order or has something to decide, and says where', async () => {
  await setStock(db, ids.empty, ids.storeA, 1);
  await setStock(db, ids.empty, ids.storeB, 38);
  await rows(`INSERT INTO invex.restock_orders (product_id, location_id, quantity, received, expected_date, ordered_by) VALUES ($1, $2, 25, 6, CURRENT_DATE + 3, $3)`, [ids.empty, ids.storeA, ids.user]);
  await rows(`INSERT INTO invex.stock_reviews (kind, location_id, product_id, user_id) VALUES ('write_off', $1, $2, $3)`, [ids.storeB, ids.empty, ids.user]);
  // A record that is kept whole names its products inside.
  await rows(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, details) VALUES ('held', $1, $2, $3)`,
    [ids.storeB, ids.user, JSON.stringify({ items: [{ product_id: ids.widget }, { product_id: ids.empty }] })]);
  const pieces = '1 piece at Store A, 38 pieces at Store B: take them out first.';
  const order = '19 on the way to Store A: close the order on the Restock page.';
  const review = '2 to review at Store B: decide them first.';
  await refused(DELETE_PRODUCT, [ids.empty, ids.user], `This product cannot be deleted yet. ${pieces} ${order} ${review}`);

  await rows('UPDATE invex.product_stock SET quantity = 0 WHERE product_id = $1', [ids.empty]);
  await refused(DELETE_PRODUCT, [ids.empty, ids.user], `This product cannot be deleted yet. ${order} ${review}`);
  await rows(`UPDATE invex.restock_orders SET status = 'cancelled', closed_at = now() WHERE product_id = $1`, [ids.empty]);
  await refused(DELETE_PRODUCT, [ids.empty, ids.user], `This product cannot be deleted yet. ${review}`);
  await rows(`UPDATE invex.stock_reviews SET status = 'refused', decided_at = now(), decided_by = $1`, [ids.user]);
  await rows(DELETE_PRODUCT, [ids.empty, ids.user]);
  assert.equal((await rows('SELECT is_deleted FROM invex.products WHERE id = $1', [ids.empty]))[0].is_deleted, true);
});

it('sp_soft_delete_product refuses a product that is missing or already deleted', async () => {
  await refused(DELETE_PRODUCT, [999999, ids.user], 'Product not found.');
  await rows(DELETE_PRODUCT, [ids.empty, ids.user]);
  await refused(DELETE_PRODUCT, [ids.empty, ids.user], 'Product not found.');
});

const ON_HAND = 'SELECT invex.fn_validate_stock_out($1, $2, $3) AS on_hand';

it('fn_validate_stock_out returns what is on hand, 0 where the product was never stocked', async () => {
  assert.equal((await rows(ON_HAND, [ids.widget, ids.storeA, 3]))[0].on_hand, 10);
  assert.equal((await rows(ON_HAND, [ids.widget, ids.storeB, 3]))[0].on_hand, 0);
  assert.equal((await rows(ON_HAND, [999999, ids.storeA, 1]))[0].on_hand, 0);
});

it('fn_validate_stock_out refuses a quantity that is not positive', async () => {
  await refused(ON_HAND, [ids.widget, ids.storeA, 0], 'Quantity must be greater than 0.');
});

it('the procedures record their user as the author of the audit rows', async () => {
  await rows(TRANSFER, [ids.widget, ids.storeA, ids.storeB, 1, null, ids.user, null]);

  const authors = await rows(`SELECT DISTINCT changed_by FROM invex.audit_logs
                               WHERE table_name = 'product_stock' AND action = 'UPDATE' AND record_id IS NOT NULL
                                 AND changed_at >= now() - interval '1 minute' AND changed_by IS NOT NULL`);
  assert.deepEqual(authors, [{ changed_by: ids.user }]);
});

it('only the app\'s login may run the stock functions; the Ask login and Supabase API roles may not', async () => {
  // anon/authenticated exist only on Supabase; this covers whichever of the three roles exist.
  const callable = await rows(`SELECT r.rolname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                                CROSS JOIN pg_roles r
                                WHERE n.nspname = 'invex'
                                  AND p.proname IN ('fn_batches_add', 'fn_batches_take', 'fn_sync_batches',
                                                    'fn_move_batches', 'fn_validate_stock_out',
                                                    'fn_lot_for', 'fn_undated_lots')
                                  AND r.rolname IN ('invex_ask_reader', 'anon', 'authenticated')
                                  AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`);
  assert.deepEqual(callable, []);
});
