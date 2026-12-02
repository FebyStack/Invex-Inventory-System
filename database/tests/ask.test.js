// Ask Invex tests: fn_top_movers (fast / slow movers) and the ask_history cache table.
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
const stocked = (product, location, sku) => db.query(
  'UPDATE invex.product_stock SET location_sku = $3 WHERE product_id = $1 AND location_id = $2', [product, location, sku]);
// One order with one line; daysAgo sets order_date.
const order = async (type, product, location, quantity, daysAgo = 5, deleted = false) => {
  const [{ id }] = await rows(
    `INSERT INTO invex.orders (order_type, source_location_id, user_id, order_date, is_deleted)
     VALUES ($1, $2, $3, now() - make_interval(days => $4), $5) RETURNING id`,
    [type, location, ids.user, daysAgo, deleted]);
  await db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 10)',
    [id, product, quantity]);
};
const movers = (loc, days, limit, slowest) => rows(
  'SELECT * FROM invex.fn_top_movers($1,$2,$3,$4)', [loc, days, limit, slowest]);
const arrange = async () => {
  await stocked(ids.widget, ids.storeA, 'W-A');
  await stocked(ids.gadget, ids.storeA, 'G-A');
  await stocked(ids.empty, ids.storeA, 'E-A');
  await stocked(ids.widget, ids.storeB, 'W-B');
};
const names = (r) => r.map((x) => x.product_name);

it('fast movers are ordered by units out', async () => {
  await arrange();
  await order('OUT', ids.widget, ids.storeA, 30);
  await order('OUT', ids.gadget, ids.storeA, 5);
  const r = await movers(ids.storeA, 30, 10, false);
  assert.deepEqual(names(r), ['WIDGET', 'GADGET', 'EMPTY']);
  assert.deepEqual(r.map((x) => x.units_out), ['30', '5', '0']);
});

it('slow movers reverse the order', async () => {
  await arrange();
  await order('OUT', ids.widget, ids.storeA, 30);
  await order('OUT', ids.gadget, ids.storeA, 5);
  assert.deepEqual(names(await movers(ids.storeA, 30, 10, true)), ['EMPTY', 'GADGET', 'WIDGET']);
});

it('only orders inside the window count', async () => {
  await arrange();
  await order('OUT', ids.widget, ids.storeA, 100, 40);
  await order('OUT', ids.widget, ids.storeA, 30, 5);
  assert.equal((await movers(ids.storeA, 30, 10, false))[0].units_out, '30');
  assert.equal((await movers(ids.storeA, 60, 10, false))[0].units_out, '130');
});

it('each row carries the SKU of its own stock row', async () => {
  await arrange();
  const r = await movers(null, 30, 10, false);
  const skuAt = (product, loc) => r.find((x) => x.product_name === product && x.location_name === loc).sku;
  assert.equal(skuAt('WIDGET', 'Store A'), 'W-A');
  assert.equal(skuAt('WIDGET', 'Store B'), 'W-B');
});

it('a null location means every location', async () => {
  await arrange();
  await order('OUT', ids.widget, ids.storeB, 9);
  const r = await movers(null, 30, 10, false);
  assert.equal(r.length, 4);
  assert.ok(r.some((x) => x.location_name === 'Store B'));
});

it('limit is respected', async () => {
  await arrange();
  assert.equal((await movers(ids.storeA, 30, 1, false)).length, 1);
});

it('IN, TRANSFER and deleted orders do not count', async () => {
  await arrange();
  await order('IN', ids.widget, ids.storeA, 99);
  await order('TRANSFER', ids.widget, ids.storeA, 99);
  await order('OUT', ids.widget, ids.storeA, 99, 5, true);
  await order('OUT', ids.widget, ids.storeA, 7);
  const r = await movers(ids.storeA, 30, 10, false);
  assert.equal(r.find((x) => x.product_name === 'WIDGET').units_out, '7');
});

it('deleted order items do not count', async () => {
  await arrange();
  await order('OUT', ids.widget, ids.storeA, 99);
  await db.query('UPDATE invex.order_items SET is_deleted = TRUE');
  await order('OUT', ids.widget, ids.storeA, 7);
  const r = await movers(ids.storeA, 30, 10, false);
  assert.equal(r.find((x) => x.product_name === 'WIDGET').units_out, '7');
});

it('rows with no location SKU are skipped', async () => {
  await arrange();
  const r = await movers(null, 30, 10, false);
  assert.ok(!r.some((x) => x.product_name === 'GADGET' && x.location_name === 'Store B'));
});

it('ties are ordered by product name', async () => {
  await arrange();
  assert.deepEqual(names(await movers(ids.storeA, 30, 10, false)), ['EMPTY', 'GADGET', 'WIDGET']);
});

it('on_hand comes from current stock', async () => {
  await arrange();
  const r = await movers(ids.storeA, 30, 10, false);
  assert.equal(r.find((x) => x.product_name === 'WIDGET').on_hand, 10);
});

const ASK = `INSERT INTO invex.ask_history (user_id, question_norm, question, tool) VALUES ($1, 'fast movers', 'Fast movers?', 'top_movers')`;

it('ask_history rejects a duplicate (user, question_norm)', async () => {
  await db.query(ASK, [ids.user]);
  await db.query('SAVEPOINT dup');
  await assert.rejects(db.query(ASK, [ids.user]), { code: '23505' });
  await db.query('ROLLBACK TO SAVEPOINT dup');
});

it('deleting a user removes their history', async () => {
  const [{ id }] = await rows(`INSERT INTO invex.users (username, password, full_name, role)
                               VALUES ('other', 'x', 'Other', 'super_admin') RETURNING id`);
  await db.query(ASK, [id]);
  await db.query('DELETE FROM invex.users WHERE id = $1', [id]);
  assert.equal((await rows('SELECT count(*)::int AS n FROM invex.ask_history WHERE user_id = $1', [id]))[0].n, 0);
});
