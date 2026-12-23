// Migration 024 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, setLevels } = require('./setup');

const FILE = '024_what_if_fixes.sql';
let db;
let ids;
let before024;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const TODAY = `(now() AT TIME ZONE 'Asia/Manila')::date`;
const contents = async () => ({
  products: await rows('SELECT * FROM invex.products ORDER BY id'), stock: await rows('SELECT * FROM invex.product_stock ORDER BY id'),
  lots: await rows('SELECT * FROM invex.product_batches ORDER BY id'), orders: await rows('SELECT * FROM invex.restock_orders ORDER BY id'),
});

before(async () => {
  rebuild({ upTo: '023' });
  db = await connect();
  ids = await seed(db);
  await setLevels(db, ids.widget, 5, 20);
  await db.query(`UPDATE invex.product_batches SET quantity = 6, expiry_date = ${TODAY} - 1 WHERE id = $1`, [ids.batch]);
  await db.query(`INSERT INTO invex.restock_orders (product_id, location_id, quantity, received, expected_date, ordered_by)
    SELECT $1, $2, n, 1, ${TODAY} - n, $3 FROM unnest(ARRAY[13, 14]) n`, [ids.widget, ids.storeA, ids.admin]);
  before024 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('no data changes, and only the order nobody hears of any more is not waited for', async () => {
  assert.deepEqual(await contents(), before024);
  const [low] = await rows('SELECT on_hand, expired, usable, on_order, amount, state FROM invex.fn_restock()');
  assert.deepEqual(low, { on_hand: 10, expired: 6, usable: 4, on_order: 12, amount: 4, state: 'late' });
  assert.deepEqual(await rows('SELECT quantity FROM invex.open_restock_orders'), [{ quantity: 13 }]);
  assert.deepEqual(await rows('SELECT on_hand, expired, usable FROM invex.vw_stock_forecast WHERE product_id = $1', [ids.widget]), [{ on_hand: 10, expired: 6, usable: 4 }]);
});

test('Ask still reads its views, and nothing else', async () => {
  const [{ stock, orders, usable, open }] = await rows(`SELECT has_table_privilege('invex_ask_reader', 'invex.ask_v_stock', 'SELECT') AS stock,
    has_table_privilege('invex_ask_reader', 'invex.ask_v_orders', 'SELECT') AS orders, has_table_privilege('invex_ask_reader', 'invex.vw_usable_stock', 'SELECT') AS usable,
    has_table_privilege('invex_ask_reader', 'invex.open_restock_orders', 'SELECT') AS open`);
  assert.deepEqual({ stock, orders, usable, open }, { stock: true, orders: true, usable: false, open: false });
  await db.query('BEGIN');
  await db.query('SET LOCAL ROLE invex_ask_reader');
  assert.deepEqual(await rows(`SELECT on_hand, expired FROM invex.ask_v_stock WHERE product = 'WIDGET'`), [{ on_hand: 4, expired: 6 }]);
  assert.equal((await rows('SELECT count(*)::int AS n FROM invex.ask_v_orders'))[0].n, 0);
  await db.query('ROLLBACK');
});
