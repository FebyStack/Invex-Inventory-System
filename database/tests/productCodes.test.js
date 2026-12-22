// One code per product, given out in order when none is typed.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { signIn } = require('./setup');
const { start } = require('./api');
const { photos } = require('./photos');

let t;
let admin;
let category_id;

before(async () => {
  t = await start();
  admin = await signIn(t.db, t.ids.admin);
  category_id = (await t.db.query('SELECT id FROM invex.categories LIMIT 1')).rows[0].id;
});
after(() => t.stop());

let n = 0;
const create = (body) => t.call(admin, 'POST', '/products', { name: `Gauze ${n += 1}`, category_id, unit_price: 1, photos: photos(), ...body });
const next = async () => (await t.call(admin, 'GET', '/products/next-sku')).body.data.sku;

test('the first code is P-00001, and showing it reserves nothing', async () => {
  assert.equal(await next(), 'P-00001');
  assert.equal(await next(), 'P-00001');
  assert.equal((await create()).body.data.sku, 'P-00001');
  assert.equal(await next(), 'P-00002');
});

test('products created at the same moment without a code get different ones, with no gaps', async () => {
  const made = await Promise.all(Array.from({ length: 12 }, (_, i) => create({ name: `Item ${i}`, location_id: t.ids.storeA, initial_quantity: 2 })));
  assert.deepEqual(made.map((r) => r.status), Array(12).fill(201));
  assert.deepEqual(made.map((r) => r.body.data.sku).sort(), Array.from({ length: 12 }, (_, i) => `P-${String(i + 2).padStart(5, '0')}`));
});

test('a typed code is kept; a used one is refused and leaves nothing behind', async () => {
  assert.equal((await create({ sku: ' GLOVE-M ' })).body.data.sku, 'GLOVE-M');
  const before = (await t.db.query('SELECT count(*) AS n FROM invex.products')).rows[0].n;
  const again = await create({ sku: 'GLOVE-M' });
  assert.deepEqual([again.status, again.body.code], [409, 'CODE_TAKEN']);
  assert.equal((await create({ sku: 'x'.repeat(51) })).status, 400);
  assert.equal((await t.db.query('SELECT count(*) AS n FROM invex.products')).rows[0].n, before);
  assert.equal(await next(), 'P-00014');
});

test('the code is the same at every site and search finds it', async () => {
  const { id, sku } = (await create({ name: 'Syringe', location_id: t.ids.storeA, initial_quantity: 3 })).body.data;
  const moved = await t.call(admin, 'POST', '/transfers', { product_id: id, from_location_id: t.ids.storeA, to_location_id: t.ids.storeB, quantity: 1 });
  assert.equal(moved.status, 201, moved.text);
  for (const site of ['', `&location_id=${t.ids.storeA}`, `&location_id=${t.ids.storeB}`]) {
    const { body } = await t.call(admin, 'GET', `/products?search=${sku.toLowerCase()}${site}`);
    assert.deepEqual(body.data.map((p) => [p.id, p.sku]), [[id, sku]], site);
  }
});

test('an unknown or deleted category or supplier is refused with a plain message, and changes nothing', async () => {
  const gone = (await t.db.query("INSERT INTO invex.categories (name, is_deleted) VALUES ('Old', TRUE) RETURNING id")).rows[0].id;
  const { id } = (await create({ name: 'Tape' })).body.data;
  const count = async () => (await t.db.query('SELECT count(*)::int AS n FROM invex.products')).rows[0].n;
  const total = await count();
  for (const [bad, message] of [
    [{ category_id: 999999 }, /^That category does not exist/], [{ supplier_id: 999999 }, /^That supplier does not exist/],
    [{ category_id: gone }, /was deleted/], [{ category_id: 'abc' }, /^Choose a valid category/], [{ category_id: null }, /^Choose a valid category/],
  ]) {
    for (const r of [await create({ name: 'Never', ...bad }), await t.call(admin, 'PUT', `/products/${id}`, { name: 'Never', ...bad })]) {
      assert.equal(r.status, 400, `${JSON.stringify(bad)} ${r.text}`);
      assert.match(r.body.message, message);
    }
  }
  assert.equal(await count(), total);
  assert.equal((await t.call(admin, 'GET', `/products/${id}`)).body.data.name, 'Tape');
});

test('imported rows get codes too', async () => {
  const row = (name) => ({ name, unit_price: 2, initial_quantity: 1, location_id: t.ids.storeA, category_id });
  const r = await t.call(admin, 'POST', '/import/products/commit', { rows: [row('CSV 1'), row('CSV 2')] });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual((await t.db.query("SELECT sku FROM invex.products WHERE name LIKE 'CSV %' ORDER BY name")).rows.map((p) => p.sku), ['P-00016', 'P-00017']);
});
