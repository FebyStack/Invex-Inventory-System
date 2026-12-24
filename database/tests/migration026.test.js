// Migration 026 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, setStock } = require('./setup');

const FILE = '026_counts.sql';
let db; let ids; let old;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  stock: await rows('SELECT * FROM invex.product_stock ORDER BY id'),
  lots: await rows('SELECT * FROM invex.product_batches ORDER BY id'),
  adjustments: await rows('SELECT * FROM invex.stock_adjustments ORDER BY id'),
  orders: await rows('SELECT * FROM invex.orders ORDER BY id'),
  labels: await rows('SELECT * FROM invex.box_labels ORDER BY id'),
  reviews: await rows('SELECT * FROM invex.stock_reviews ORDER BY id'),
  movements: await rows('SELECT * FROM invex.stock_movements ORDER BY source_type, source_id, movement_id, location_id'),
  ask: [await rows('SELECT * FROM invex.ask_v_stock ORDER BY 1, 4'), await rows('SELECT * FROM invex.ask_v_batches ORDER BY 1, 2')],
  codes: await rows(`SELECT * FROM invex.reason_codes WHERE code <> 'COUNT' ORDER BY id`),
});

before(async () => {
  rebuild({ upTo: '025' });
  db = await connect();
  ids = await seed(db);
  await setStock(db, ids.widget, ids.storeB, 2);
  const [{ id: reason }] = await rows(`SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'`);
  await db.query(`CALL invex.sp_adjust_stock($1, $2, 'INCREASE', 3, $3, $4, 'by hand', $5, NULL)`, [ids.widget, ids.storeA, reason, ids.admin, ids.batch]);
  await db.query(`INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no) VALUES ('OUT', $1, $2, 'OUT-1')`, [ids.storeA, ids.user]);
  await db.query(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, created_by) VALUES ('IVX-AAAABBBBCCCCDDDD', $1, 3, 3, $2)`, [ids.widget, ids.admin]);
  await db.query(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, transfer_id) VALUES ('separate_delivery', $1, $2, NULL)`, [ids.storeA, ids.admin]);
  old = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('everything that was there is as it was, and every site has the usual number of counts a day', async () => {
  assert.deepEqual(await contents(), old);
  assert.equal(old.adjustments.length, 1);
  const [{ usual }] = await rows(`SELECT column_default::int AS usual FROM information_schema.columns WHERE table_schema = 'invex' AND table_name = 'locations' AND column_name = 'daily_counts'`);
  assert.deepEqual((await rows('SELECT DISTINCT daily_counts FROM invex.locations')).map((l) => l.daily_counts), [usual]);
  assert.deepEqual(await rows('SELECT id FROM invex.counts'), []);
});

test('what was expected follows from the stock and from what waits to be written off', async () => {
  const add = async (counted, stock, reported) => (await rows(
    `INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, reported, status, counted_by) VALUES ($1, $2, now(), $3, $4, $5, 'matched', $6) RETURNING expected, difference`,
    [ids.storeA, ids.gadget, counted, stock, reported, ids.admin]))[0];
  const cases = [[18, 20, 0, 20, -2], [22, 20, 0, 20, 2], [18, 20, 2, 18, 0], [19, 20, 2, 19, 0], [20, 20, 2, 20, 0], [21, 20, 2, 20, 1], [17, 20, 2, 18, -1], [0, 3, 5, 0, 0]];
  for (const [counted, stock, reported, expected, difference] of cases) assert.deepEqual(await add(counted, stock, reported), { expected, difference }, `${counted} of ${stock}, ${reported} reported`);
});

test('the database keeps one waiting count per product and site, and running it again keeps the counts', async () => {
  const wait = (site) => rows(`INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, status, counted_by) VALUES ($1, $2, now(), 1, 20, 'waiting', $3) RETURNING id`, [site, ids.gadget, ids.admin]);
  const [{ id }] = await wait(ids.storeA);
  await assert.rejects(wait(ids.storeA), /counts_one_waiting/);
  await wait(ids.storeB);
  await rows(`INSERT INTO invex.count_tasks (location_id, day, product_id, count_id) VALUES ($1, '2026-01-01', $2, $3)`, [ids.storeA, ids.gadget, id]);
  await rows(`INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ('count_difference', $1, $2), ('count_changed', $1, $2), ('counted_twice', $1, $2)`, [ids.storeA, ids.admin]);
  await rows('UPDATE invex.locations SET daily_counts = 7 WHERE id = $1', [ids.storeA]);
  await assert.rejects(rows('UPDATE invex.locations SET daily_counts = 51'), /daily_counts/);
  const all = async () => [await contents(), await rows('SELECT * FROM invex.counts ORDER BY id'), await rows('SELECT * FROM invex.count_tasks'), await rows('SELECT id, daily_counts FROM invex.locations ORDER BY id')];
  const now = await all();
  applyMigration(FILE);
  assert.deepEqual(await all(), now);
  assert.ok((await rows(`SELECT 1 FROM invex.audit_logs WHERE table_name = 'counts' AND record_id = $1`, [id])).length);
});

test('an adjustment names a person or a device', async () => {
  const add = (user) => rows(`INSERT INTO invex.stock_adjustments (product_id, location_id, adjustment_type, quantity_change, reason_code_id, user_id)
    VALUES ($1, $2, 'DECREASE', 1, (SELECT id FROM invex.reason_codes WHERE code = 'COUNT'), $3)`, [ids.gadget, ids.storeA, user]);
  await assert.rejects(add(null), /stock_adjustments_owner_check/);
  await add(ids.admin);
});

test('Ask still reads its views, and nobody but the app the new tables', async () => {
  const may = async (role, what) => (await rows(`SELECT has_table_privilege($1, $2, 'SELECT') AS ok`, [role, what]))[0].ok;
  for (const { table_name } of await rows(`SELECT table_name FROM information_schema.views WHERE table_schema = 'invex' AND table_name LIKE 'ask\\_v\\_%'`)) {
    assert.equal(await may('invex_ask_reader', `invex.${table_name}`), true, table_name);
  }
  const tables = ['counts', 'count_tasks', 'open_counts'];
  for (const { role } of await rows(`SELECT rolname AS role FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'invex_ask_reader')`)) {
    for (const table of tables) assert.equal(await may(role, `invex.${table}`), false, `${role} ${table}`);
  }
  assert.deepEqual(await rows(`SELECT table_name FROM information_schema.role_table_grants WHERE table_schema = 'invex' AND table_name = ANY($1) AND grantee = 'PUBLIC'`, [tables]), []);
});
