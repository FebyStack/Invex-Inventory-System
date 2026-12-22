// Migration 014 makes batches add up to the stock. It runs before 019, so it is tested on a database built up to 018.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, applyMigration, setStock } = require('./setup');

let db;
let med;
let siteA;
let siteB;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const id = async (sql, params) => (await rows(`${sql} RETURNING id`, params))[0].id;
const batch = (site, no, quantity, expiry) => db.query(
  `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, $3, $4, $5)`,
  [med, site, no, quantity, expiry]);

before(async () => {
  rebuild({ upTo: '018' });
  db = await connect();
  siteA = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Site A', 'A', 'store')`);
  siteB = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Site B', 'B', 'store')`);
  const category = await id(`INSERT INTO invex.categories (name) VALUES ('Test')`);
  med = await id(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry) VALUES ('MED', 'MED', $1, 10, TRUE)`, [category]);
});
after(() => db?.end());

test('014 backfill closes drift and is a no-op when run again', async () => {
  await setStock(db, med, siteA, 10);
  await setStock(db, med, siteB, 4);
  await batch(siteA, 'INIT-MED', 11, '2027-06-30'); // 15 in batches, 10 on the shelf
  await batch(siteA, 'LOT-E', 4, '2027-01-15');
  await batch(siteB, 'LOT-F', 0, '2027-01-15'); // nothing in batches, 4 on the shelf
  const drift = () => rows('SELECT * FROM invex.vw_batch_drift');
  assert.equal((await drift()).length, 2);

  applyMigration('014_batch_backfill.sql');
  assert.deepEqual(await drift(), []);
  const totals = () => rows('SELECT location_id, batch_no, quantity FROM invex.product_batches ORDER BY id');
  const first = await totals();
  applyMigration('014_batch_backfill.sql');
  assert.deepEqual(await totals(), first);
});
