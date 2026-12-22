// Migration 023 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, setStock, addUser } = require('./setup');

const FILE = '023_restock_push_labels.sql';
let db;
let ids;
let before023;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock WHERE product_id = ANY($1) ORDER BY id', [[ids.widget, ids.gadget]]),
  products: await rows('SELECT id, name, sku, unit_price, track_expiry, is_deleted FROM invex.products ORDER BY id'),
  notifications: await rows('SELECT id, type, dedup_key, title FROM invex.notifications ORDER BY id'),
  reviews: await rows('SELECT id, kind, status FROM invex.stock_reviews ORDER BY id'),
  forecast: await rows('SELECT product_id, location_id, on_hand, avg_daily_usage FROM invex.vw_stock_forecast WHERE product_id = ANY($1) ORDER BY 1, 2', [[ids.widget, ids.gadget]]),
});
const levels = (product) => rows('SELECT location_id, quantity, low_level, fill_level FROM invex.product_stock WHERE product_id = $1 ORDER BY location_id', [product]);

before(async () => {
  rebuild({ upTo: '022' });
  db = await connect();
  ids = await seed(db);
  await db.query('UPDATE invex.products SET reorder_level = CASE id WHEN $1 THEN 8 WHEN $2 THEN 2147483647 ELSE 3 END', [ids.widget, ids.gadget]);
  await setStock(db, ids.widget, ids.storeB, 2);
  ids.gone = (await rows(`INSERT INTO invex.products (name, sku, category_id, unit_price, reorder_level, is_deleted) VALUES ('GONE', 'GONE', 1, 1, 5, TRUE) RETURNING id`))[0].id;
  ids.left = await addUser(db, 'left', 'staff', ids.storeA);
  await db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [ids.left]);
  const note = (key, read) => db.query(
    `INSERT INTO invex.notifications (type, dedup_key, title, body, is_read, location_id) VALUES ('LOW_STOCK', $1, $1, 'x', $2, $3)`, [key, read, ids.storeA]);
  await note('read', true);
  await note('unread', false);
  await note('resolved:77', true);
  await db.query(`INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ('clock', $1, $2)`, [ids.storeA, ids.admin]);
  before023 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('the level of a product is now its level at each site it is kept at, and twice that is what to fill up to', async () => {
  assert.deepEqual(await contents(), before023);
  assert.deepEqual(await levels(ids.widget), [
    { location_id: ids.storeA, quantity: 10, low_level: 8, fill_level: 16 },
    { location_id: ids.storeB, quantity: 2, low_level: 8, fill_level: 16 },
  ]);
  assert.deepEqual(await levels(ids.gadget), [{ location_id: ids.storeA, quantity: 5, low_level: 2147483647, fill_level: 2147483647 }]);
  assert.deepEqual(await levels(ids.empty), [ids.storeA, ids.storeB].map((location_id) => ({ location_id, quantity: 0, low_level: 3, fill_level: 6 })),
    'never stocked anywhere: its level is kept at every site');
  assert.deepEqual(await levels(ids.gone), []);
  assert.deepEqual(await rows(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'invex' AND column_name = 'reorder_level'`), []);
});

test('levels are whole numbers from 0, and filling up goes at least to the low level', async () => {
  const set = (low, fill) => db.query('UPDATE invex.product_stock SET low_level = $1, fill_level = $2 WHERE product_id = $3', [low, fill, ids.widget]);
  await assert.rejects(set(-1, 5), /product_stock_levels_check/);
  await assert.rejects(set(5, 4), /product_stock_levels_check/);
});

test('an alert that was read stays read for everybody who can sign in, and only for them', async () => {
  const reads = await rows(`SELECT n.dedup_key, r.user_id FROM invex.notification_reads r JOIN invex.notifications n ON n.id = r.notification_id ORDER BY 2`);
  assert.deepEqual(reads, [ids.user, ids.admin].sort((a, b) => a - b).map((user_id) => ({ dedup_key: 'read', user_id })));
});

test('every site is open from 9 to 6 until somebody changes it', async () => {
  assert.deepEqual(await rows('SELECT DISTINCT open_time::text, close_time::text FROM invex.locations'), [{ open_time: '09:00:00', close_time: '18:00:00' }]);
});

test('running it again keeps levels, orders, labels, hours and reads', async () => {
  await db.query('UPDATE invex.product_stock SET low_level = 1, fill_level = 9 WHERE product_id = $1', [ids.widget]);
  await db.query(`UPDATE invex.locations SET open_time = '07:30' WHERE id = $1`, [ids.storeA]);
  await db.query(`INSERT INTO invex.restock_orders (product_id, location_id, quantity, expected_date, ordered_by) VALUES ($1, $2, 5, '2030-01-01', $3)`, [ids.widget, ids.storeB, ids.admin]);
  await db.query(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, created_by) VALUES ('IVX-AAAABBBBCCCCDDDD', $1, 3, 3, $2)`, [ids.widget, ids.admin]);
  const all = async () => ({ ...(await contents()), levels: await levels(ids.widget), hours: await rows('SELECT open_time FROM invex.locations ORDER BY id'),
    orders: await rows('SELECT * FROM invex.restock_orders'), labels: await rows('SELECT * FROM invex.box_labels'), reads: await rows('SELECT * FROM invex.notification_reads ORDER BY 1, 2') });
  const now = await all();
  applyMigration(FILE);
  assert.deepEqual(await all(), now);
});

test('Ask still reads its views, and nobody but the app the new tables and functions', async () => {
  const may = async (role, what) => (await rows(`SELECT has_table_privilege($1, $2, 'SELECT') AS ok`, [role, what]))[0].ok;
  for (const view of ['ask_v_products', 'ask_v_stock']) assert.equal(await may('invex_ask_reader', `invex.${view}`), true, view);
  const tables = ['restock_orders', 'restock_receipts', 'restock_sends', 'notification_reads', 'push_subscriptions', 'box_labels', 'vw_stock_forecast', 'active_products'];
  for (const { role } of await rows(`SELECT rolname AS role FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'invex_ask_reader')`)) {
    for (const table of tables) assert.equal(await may(role, `invex.${table}`), false, `${role} ${table}`);
  }
  assert.deepEqual(await rows(`SELECT table_name FROM information_schema.role_table_grants WHERE table_schema = 'invex' AND table_name = ANY($1) AND grantee = 'PUBLIC'`, [tables]), []);
  assert.deepEqual(await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'invex'::regnamespace AND proname IN ('fn_restock', 'fn_get_low_stock') AND has_function_privilege('invex_ask_reader', oid, 'EXECUTE')`), []);
});
