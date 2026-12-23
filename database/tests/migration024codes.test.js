// Migration 024 (barcodes on several products, two kinds of review) on a database that already holds data. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration } = require('./setup');

const FILE = '024_what_if_fixes.sql';
let db;
let ids;
let before024;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  barcodes: await rows('SELECT * FROM invex.product_barcodes ORDER BY id'),
  reviews: await rows('SELECT * FROM invex.stock_reviews ORDER BY id'),
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock ORDER BY id'),
});
const code = (product, text) => db.query('INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, $2)', [product, text]);
const review = (kind) => db.query('INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ($1, $2, $3)', [kind, ids.storeA, ids.admin]);

before(async () => {
  rebuild({ upTo: '023' });
  db = await connect();
  ids = await seed(db);
  await db.query(`INSERT INTO invex.product_barcodes (product_id, code, pack_size) VALUES ($1, 'BOX', 30), ($1, 'PIECE', NULL)`, [ids.widget]);
  for (const kind of ['clock', 'no_barcode', 'label_used']) await review(kind);
  before024 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('what was there stays, and one code can be on two products, once on each', async () => {
  assert.deepEqual(await contents(), before024);
  await code(ids.gadget, 'BOX');
  await assert.rejects(code(ids.gadget, 'BOX'), /product_barcodes_code_product_key/);
  assert.equal((await rows(`SELECT 1 FROM invex.product_barcodes WHERE code = 'BOX'`)).length, 2);
});

test('the two new kinds of review are known, an unknown one is not', async () => {
  for (const kind of ['other_product', 'pack_size']) await review(kind);
  await assert.rejects(review('nothing'), /stock_reviews_kind_check/);
});

test('running it again keeps shared codes and the new reviews', async () => {
  const now = await contents();
  applyMigration(FILE);
  assert.deepEqual(await contents(), now);
});
