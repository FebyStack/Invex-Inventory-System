// Migration 025 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, setStock } = require('./setup');

const FILE = '025_transfers.sql';
let db; let ids; let old;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  stock: await rows('SELECT * FROM invex.product_stock ORDER BY id'),
  logs: await rows('SELECT * FROM invex.location_transfer_logs ORDER BY id'),
  adjustments: await rows('SELECT * FROM invex.stock_adjustments ORDER BY id'),
  orders: await rows('SELECT * FROM invex.orders ORDER BY id'),
  labels: await rows('SELECT * FROM invex.box_labels ORDER BY id'),
  reviews: await rows('SELECT id, kind, status FROM invex.stock_reviews ORDER BY id'),
  movements: await rows('SELECT * FROM invex.stock_movements ORDER BY source_type, source_id, movement_id, location_id'),
  ask: await rows('SELECT order_date, order_type, reference_no, from_location, to_location FROM invex.ask_v_orders ORDER BY 1, 3'),
});

before(async () => {
  rebuild({ upTo: '024' });
  db = await connect();
  ids = await seed(db);
  await setStock(db, ids.widget, ids.storeB, 2);
  // Transfers as they were made before: at once, as an adjustment, and as an order.
  await db.query('CALL invex.sp_transfer_stock($1, $2, $3, 3, NULL, $4, $5, NULL)', [ids.widget, ids.storeA, ids.storeB, ids.user, 'old one']);
  [{ id: ids.reason }] = await rows(`SELECT id FROM invex.reason_codes WHERE code = 'TRANSFER'`);
  await db.query(`CALL invex.sp_adjust_stock($1, $2, 'TRANSFER', 1, $5, $3, NULL, NULL, $4, NULL)`, [ids.gadget, ids.storeA, ids.user, ids.storeB, ids.reason]);
  await db.query(`INSERT INTO invex.orders (order_type, source_location_id, destination_location_id, user_id, reference_no) VALUES ('TRANSFER', $1, $2, $3, 'TR-1')`, [ids.storeA, ids.storeB, ids.user]);
  await db.query(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, created_by) VALUES ('IVX-AAAABBBBCCCCDDDD', $1, 3, 3, $2)`, [ids.widget, ids.admin]);
  await db.query(`INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ('label_used', $1, $2)`, [ids.storeA, ids.admin]);
  old = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('everything that was there is as it was, the old transfers too', async () => {
  assert.deepEqual(await contents(), old);
  assert.deepEqual(old.logs.map((l) => l.quantity), [3]);
  assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift'), []);
});

test('running it again keeps the new transfers', async () => {
  const [{ id }] = await rows(`INSERT INTO invex.transfers (from_location_id, to_location_id, status, sent_by, sent_at) VALUES ($1, $2, 'in_transit', $3, now()) RETURNING id`, [ids.storeA, ids.storeB, ids.admin]);
  const [{ id: item }] = await rows('INSERT INTO invex.transfer_items (transfer_id, product_id, sent) VALUES ($1, $2, 2) RETURNING id', [id, ids.widget]);
  await rows(`INSERT INTO invex.transfer_lots (item_id, batch_id, lot, expiry, sent) VALUES ($1, $2, 'LOT-1', '2027-01-31', 2)`, [item, ids.batch]);
  await rows(`UPDATE invex.box_labels SET status = 'in_transit', location_id = $1, received_at = now()`, [ids.storeA]);
  await rows(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, transfer_id) VALUES ('transfer_difference', $1, $2, $3), ('separate_delivery', $1, $2, NULL)`, [ids.storeB, ids.admin, id]);
  await rows(`INSERT INTO invex.notifications (type, dedup_key, title, body) VALUES ('TRANSFER', 'TRANSFER:1:1', 'x', 'x')`);
  const all = async () => [await contents(), await rows('SELECT * FROM invex.transfers'), await rows('SELECT * FROM invex.transfer_items'), await rows('SELECT * FROM invex.transfer_lots')];
  const now = await all();
  applyMigration(FILE);
  assert.deepEqual(await all(), now);
  assert.deepEqual((await rows(`SELECT quantity_change, location_id FROM invex.stock_movements WHERE source_type = 'TRANSFER_OUT' AND quantity_change = -2 AND source_id = $1`, [id])), [{ quantity_change: -2, location_id: ids.storeA }]);
  assert.ok((await rows(`SELECT 1 FROM invex.audit_logs WHERE table_name = 'transfers' AND record_id = $1`, [id])).length);
});

test('what only the old transfers used is gone', async () => {
  assert.deepEqual(await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'invex'::regnamespace AND proname IN ('sp_transfer_stock', 'fn_move_batches')`), []);
  assert.deepEqual(await rows(`SELECT table_name FROM information_schema.views WHERE table_schema = 'invex' AND table_name IN ('transfer_log_details', 'active_transfer_logs')`), []);
  await assert.rejects(db.query(`CALL invex.sp_adjust_stock($1, $2, 'TRANSFER', 1, $4, $3, NULL, NULL)`, [ids.gadget, ids.storeA, ids.user, ids.reason]), /INCREASE or DECREASE/);
});

test('Ask still reads its views, and nobody but the app the new tables and functions', async () => {
  const may = async (role, what) => (await rows(`SELECT has_table_privilege($1, $2, 'SELECT') AS ok`, [role, what]))[0].ok;
  for (const { table_name } of await rows(`SELECT table_name FROM information_schema.views WHERE table_schema = 'invex' AND table_name LIKE 'ask\\_v\\_%'`)) {
    assert.equal(await may('invex_ask_reader', `invex.${table_name}`), true, table_name);
  }
  const tables = ['transfers', 'transfer_items', 'transfer_lots', 'stock_movements'];
  for (const { role } of await rows(`SELECT rolname AS role FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'invex_ask_reader')`)) {
    for (const table of tables) assert.equal(await may(role, `invex.${table}`), false, `${role} ${table}`);
  }
  assert.deepEqual(await rows(`SELECT table_name FROM information_schema.role_table_grants WHERE table_schema = 'invex' AND table_name = ANY($1) AND grantee = 'PUBLIC'`, [tables]), []);
  assert.deepEqual(await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'invex'::regnamespace AND proname IN ('trg_transfers_override', 'sp_adjust_stock') AND has_function_privilege('invex_ask_reader', oid, 'EXECUTE')`), []);
});
