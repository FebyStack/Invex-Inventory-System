// Migration 024 (lots) on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, setStock } = require('./setup');

const FILE = '024_what_if_fixes.sql';
let db;
let ids;
let drift; // product → pieces in no lot, before
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const stock = () => rows('SELECT product_id, location_id, quantity FROM invex.product_stock ORDER BY id');
const lots = (product) => rows(`SELECT location_id, batch_no, quantity, expiry_date::text AS expiry FROM invex.product_batches
  WHERE product_id = $1 AND NOT is_deleted ORDER BY location_id, id`, [product]);

before(async () => {
  rebuild({ upTo: '023' });
  db = await connect();
  ids = await seed(db);
  const product = async (name, tracked = true) => (await one(
    'INSERT INTO invex.products (name, sku, category_id, track_expiry) VALUES ($1, $1, 1, $2) RETURNING id', [name, tracked])).id;
  Object.assign(ids, { loose: await product('LOOSE'), full: await product('FULL'), over: await product('OVER'), free: await product('FREE', false) });
  for (const [id, quantity, lot] of [[ids.loose, 9, 4], [ids.full, 5, 5], [ids.over, 1, 3], [ids.free, 7, 2]]) {
    await setStock(db, id, ids.storeA, quantity);
    await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, 'L1', $3, '2037-01-31')`, [id, ids.storeA, lot]);
  }
  await setStock(db, ids.loose, ids.storeB, 2);
  ids.box = (await one(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, status, location_id, received_at, created_by)
    VALUES ('IVX-AAAAAAAAAAAAAAAA', $1, 5, 5, 'in_stock', $2, now(), $3) RETURNING id`, [ids.loose, ids.storeA, ids.admin])).id;
  ids.review = (await one(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, product_id, quantity, reason)
    VALUES ('write_off', $1, $2, $3, 1, 'damaged') RETURNING id`, [ids.storeA, ids.admin, ids.loose])).id;
  drift = await stock();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('pieces that were in no lot are in one without a date, with their boxes and reports; the stock is as it was', async () => {
  assert.deepEqual(await stock(), drift);
  const l1 = (quantity) => ({ location_id: ids.storeA, batch_no: 'L1', quantity, expiry: '2037-01-31' });
  const undated = (location_id, quantity) => ({ location_id, batch_no: 'No date', quantity, expiry: null });
  assert.deepEqual(await lots(ids.loose), [l1(4), undated(ids.storeA, 5), undated(ids.storeB, 2)]);
  assert.deepEqual([await lots(ids.full), await lots(ids.over), await lots(ids.free)], [[l1(5)], [l1(3)], [l1(2)]]);
  const { id } = await one(`SELECT id FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND batch_no = 'No date'`, [ids.loose, ids.storeA]);
  assert.equal((await one('SELECT batch_id FROM invex.box_labels WHERE id = $1', [ids.box])).batch_id, id);
  assert.equal((await one('SELECT batch_id FROM invex.stock_reviews WHERE id = $1', [ids.review])).batch_id, id);
});

test('the lot of a name and a date: the one there, an empty one, a new one, or the name with the date', async () => {
  const lotFor = async (name, expiry) => {
    const { id } = await one('SELECT invex.fn_lot_for($1, $2, $3, $4) AS id', [ids.full, ids.storeA, name, expiry]);
    const lot = await one('SELECT batch_no, expiry_date::text AS expiry, quantity FROM invex.product_batches WHERE id = $1', [id]);
    await db.query('UPDATE invex.product_batches SET quantity = quantity + 1 WHERE id = $1', [id]);
    return Object.values(lot);
  };
  assert.deepEqual(await lotFor('l1', '2037-01-31'), ['L1', '2037-01-31', 5]);
  assert.deepEqual(await lotFor('L1', '2037-02-28'), ['L1 (2037-02-28)', '2037-02-28', 0]);
  assert.deepEqual(await lotFor('L1', '2037-02-28'), ['L1 (2037-02-28)', '2037-02-28', 1]);
  assert.deepEqual(await lotFor('L1 (2037-02-28)', '2037-02-28'), ['L1 (2037-02-28)', '2037-02-28', 2]);
  assert.deepEqual(await lotFor('L1', null), ['L1 (no date)', null, 0]);
  const long = 'L'.repeat(50);
  assert.deepEqual(await lotFor(long, '2037-01-01'), [long, '2037-01-01', 0]);
  assert.deepEqual(await lotFor(long, '2037-01-02'), [`${'L'.repeat(37)} (2037-01-02)`, '2037-01-02', 0]);
  await db.query(`UPDATE invex.product_batches SET quantity = 0 WHERE batch_no = 'L1' AND product_id = $1`, [ids.full]);
  assert.deepEqual(await lotFor('L1', '2037-03-31'), ['L1', '2037-03-31', 0]);
  await db.query(`UPDATE invex.product_batches SET is_deleted = TRUE, deleted_at = now() WHERE batch_no = 'L1' AND product_id = $1`, [ids.full]);
  assert.deepEqual(await lotFor('L1', '2037-04-30'), ['L1', '2037-04-30', 0]);
});
