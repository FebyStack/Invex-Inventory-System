// What the server accepts from a client: bad ids, numbers and text are refused with a plain 4xx; names and codes that
// differ only in capitals are one.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { signIn, addUser, setStock } = require('./setup');
const { start } = require('./api');
const bcrypt = require('bcrypt');

const PASSWORD = 'Correct-Horse-1';
let t;
let admin;
let boss;
let staff;
let category_id;
let supplier_id;
let found;
let batchB;
let gadgetBatch;

before(async () => {
  t = await start();
  admin = await signIn(t.db, t.ids.admin);
  boss = await signIn(t.db, t.ids.user);
  staff = await signIn(t.db, await addUser(t.db, 'helper', 'staff', t.ids.storeA));
  const one = async (sql) => (await t.db.query(sql)).rows[0].id;
  category_id = await one('SELECT id FROM invex.categories LIMIT 1');
  supplier_id = await one("INSERT INTO invex.suppliers (name) VALUES ('Acme') RETURNING id");
  found = await one("SELECT id FROM invex.reason_codes WHERE code = 'FOUND'");
  await setStock(t.db, t.ids.widget, t.ids.storeB, 3);
  const batch = (product, site) => one(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
    VALUES (${product}, ${site}, 'OTHER', 1, '2027-01-31') RETURNING id`);
  batchB = await batch(t.ids.widget, t.ids.storeB);
  gadgetBatch = await batch(t.ids.gadget, t.ids.storeA);
});
after(() => t.stop());

const RAW = /invalid input|syntax|constraint|violates|relation|column|out of range|too long for type|operator|integer:|invex\./i;
const refused = async (token, method, url, body, status = 400) => {
  const r = await t.call(token, method, url, body);
  const what = `${method} ${url} ${JSON.stringify(body)} -> ${r.status} ${r.text}`;
  assert.equal(r.status, status, what);
  assert.doesNotMatch(r.body.message, RAW, what);
  return r;
};
const count = async () => (await t.db.query(`SELECT
  (SELECT count(*) FROM invex.orders) + (SELECT count(*) FROM invex.stock_adjustments) + (SELECT count(*) FROM invex.location_transfer_logs)
  + (SELECT count(*) FROM invex.products) + (SELECT count(*) FROM invex.product_batches) AS rows,
  (SELECT sum(quantity) FROM invex.product_stock) AS units`)).rows[0];

const bodies = () => {
  const { widget: product_id, storeA: a, storeB: b } = t.ids;
  return {
    '/adjustments': { product_id, location_id: a, adjustment_type: 'INCREASE', quantity_change: 1, reason_code_id: found },
    '/transfers': { product_id, from_location_id: a, to_location_id: b, quantity: 1 },
    '/orders': { order_type: 'IN', destination_location_id: a, items: [{ product_id, quantity: 1, unit_price: 1 }] },
    '/locations/import-stock': { product_id, allocations: [{ location_id: a, quantity: 1 }] },
    '/batches': { product_id, location_id: a, batch_no: 'N1', quantity: 1, expiry_date: '2027-01-31' },
    '/products': { name: 'Gauze', category_id, unit_price: 1 },
  };
};
const BAD_IDS = ['1.9', 1.9, [1, 2], 'abc', -1, 1e12];
const BAD_QUANTITIES = ['1.9', 1.9, [1, 2], 'abc', -1, 1e12];

test('bad ids and quantities are refused on every write, and nothing is saved', async () => {
  const start = await count();
  const each = async (url, change, values) => {
    for (const value of values) {
      const body = structuredClone(bodies()[url]);
      change(body, value);
      await refused(admin, 'POST', url, body);
    }
  };
  for (const url of ['/adjustments', '/transfers', '/locations/import-stock', '/batches']) await each(url, (b, v) => { b.product_id = v; }, BAD_IDS);
  await each('/orders', (b, v) => { b.items[0].product_id = v; }, BAD_IDS);
  await each('/orders', (b, v) => { b.supplier_id = v; }, BAD_IDS);
  await each('/orders', (b, v) => { b.destination_location_id = v; }, BAD_IDS);
  await each('/orders', (b, v) => { b.items[0].quantity = v; }, [...BAD_QUANTITIES, 0]);
  await each('/orders', (b, v) => { b.items[0].unit_price = v; }, [-1, 'abc', [1, 2], 1e12]);
  await each('/adjustments', (b, v) => { b.location_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.reason_code_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.batch_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.quantity_change = v; }, [...BAD_QUANTITIES, 0]);
  await each('/transfers', (b, v) => { b.from_location_id = v; }, BAD_IDS);
  await each('/transfers', (b, v) => { b.batch_id = v; }, BAD_IDS);
  await each('/transfers', (b, v) => { b.quantity = v; }, [...BAD_QUANTITIES, 0]);
  await each('/locations/import-stock', (b, v) => { b.allocations[0].location_id = v; }, BAD_IDS);
  await each('/locations/import-stock', (b, v) => { b.allocations[0].quantity = v; }, BAD_QUANTITIES);
  await each('/batches', (b, v) => { b.quantity = v; }, BAD_QUANTITIES);
  await each('/products', (b, v) => { b.category_id = v; }, BAD_IDS);
  await each('/products', (b, v) => { b.supplier_id = v; }, BAD_IDS);
  await each('/products', (b, v) => { b.initial_quantity = v; }, BAD_QUANTITIES);
  await each('/products', (b, v) => { b.reorder_level = v; }, BAD_QUANTITIES);
  const product = `/products/${t.ids.widget}`;
  for (const v of BAD_QUANTITIES) {
    await refused(admin, 'POST', `${product}/set-stock`, { target_quantity: v, location_id: t.ids.storeA });
    await refused(admin, 'POST', `${product}/adjust-stock`, { changes: [{ location_id: t.ids.storeA, target_quantity: v }] });
  }
  await refused(admin, 'POST', `/products/${t.ids.widget}.9/set-stock`, { target_quantity: 1, location_id: t.ids.storeA });
  await refused(admin, 'POST', `/products/${t.ids.widget}.9/adjust-stock`, { changes: [{ location_id: t.ids.storeA, target_quantity: 1 }] });
  for (const url of ['/products', '/categories', '/suppliers', '/batches']) await refused(admin, 'PUT', `${url}/abc`, { name: 'x', quantity: 1 });
  for (const url of ['/products', '/categories', '/suppliers', '/batches']) await refused(admin, 'DELETE', `${url}/abc`);
  for (const url of ['/orders', '/adjustments', '/transfers', '/reason-codes']) await refused(boss, 'DELETE', `${url}/abc`);
  assert.deepEqual(await count(), start);
});

test('over-long text and negative numbers are a 400 with a plain message', async () => {
  const long = 'x'.repeat(300);
  const start = await count();
  const product = { name: 'Gauze', category_id, unit_price: 1 };
  for (const change of [{ name: long }, { unit_price: -1 }, { unit_price: 1e12 }, { reorder_level: -1 }, { name: ['a'] }]) {
    await refused(admin, 'POST', '/products', { ...product, ...change });
    await refused(admin, 'PUT', `/products/${t.ids.widget}`, change);
  }
  const location = { name: 'Site C' };
  for (const change of [{ name: long }, { code: long }, { address_line: long }, { city: long }, { postal_code: long }, { color: long }]) {
    await refused(boss, 'POST', '/locations', { ...location, ...change });
    await refused(boss, 'PUT', `/locations/${t.ids.storeB}`, change);
  }
  await refused(admin, 'POST', '/categories', { name: long });
  await refused(admin, 'PUT', `/categories/${category_id}`, { name: long });
  for (const key of ['name', 'contact_person', 'phone', 'email', 'address_line', 'barangay', 'city', 'province', 'postal_code']) {
    await refused(admin, 'POST', '/suppliers', { name: 'Supplier', [key]: long });
    await refused(admin, 'PUT', `/suppliers/${supplier_id}`, { name: 'Supplier', [key]: long });
  }
  await refused(boss, 'POST', '/reason-codes', { code: long, description: 'd', adjustment_type: 'BOTH' });
  await refused(boss, 'POST', '/reason-codes', { code: 'C', description: long, adjustment_type: 'BOTH' });
  await refused(boss, 'POST', '/reason-codes', { code: 5, description: 'd', adjustment_type: 'BOTH' });
  await refused(admin, 'POST', '/batches', { ...bodies()['/batches'], batch_no: long });
  await refused(admin, 'PUT', `/batches/${t.ids.batch}`, { batch_no: long });
  await refused(admin, 'PUT', `/batches/${t.ids.batch}`, { quantity: -1 });
  await refused(admin, 'PUT', `/batches/${t.ids.batch}`, { expiry_date: 'soon' });
  await refused(admin, 'POST', '/orders', { ...bodies()['/orders'], reference_no: long });
  await refused(boss, 'PUT', '/orders/1', { reference_no: long });
  const account = { username: 'new', full_name: 'New', password: PASSWORD, location_id: t.ids.storeA };
  for (const key of ['username', 'full_name', 'email']) {
    await refused(admin, 'POST', '/users', { ...account, [key]: key === 'email' ? `${long}@example.com` : long });
  }
  await refused(admin, 'POST', '/import/products/commit', {
    rows: [{ name: long, unit_price: 1, category_id, location_id: t.ids.storeA }],
  });
  assert.deepEqual(await count(), start);
});

test('an unexpected database error sends no database text', async () => {
  await t.db.query('ALTER TABLE invex.suppliers RENAME TO suppliers_gone');
  try {
    const r = await refused(admin, 'GET', '/suppliers', undefined, 500);
    assert.equal(r.body.message, 'Something went wrong. Try again.');
    assert.equal(r.body.stack, undefined);
  } finally {
    await t.db.query('ALTER TABLE invex.suppliers_gone RENAME TO suppliers');
  }
});

test('a batch of another site or another product is refused', async () => {
  const start = await count();
  for (const batch_id of [batchB, gadgetBatch, 999999]) {
    await refused(staff, 'POST', '/adjustments', { ...bodies()['/adjustments'], batch_id });
    await refused(staff, 'POST', '/transfers', { ...bodies()['/transfers'], batch_id });
  }
  assert.deepEqual(await count(), start);
  const own = await t.call(staff, 'POST', '/adjustments', { ...bodies()['/adjustments'], batch_id: t.ids.batch });
  assert.equal(own.status, 201, own.text);
});

test('the dashboard counts low and out per product and site, like the low-stock list', async () => {
  await t.db.query('UPDATE invex.products SET reorder_level = 5 WHERE id = $1', [t.ids.widget]);
  await setStock(t.db, t.ids.widget, t.ids.storeA, 100);
  await setStock(t.db, t.ids.widget, t.ids.storeB, 2);
  await setStock(t.db, t.ids.gadget, t.ids.storeB, 0);
  const list = (await t.call(admin, 'GET', '/reports/low-stock')).body.data;
  const { lowStock, outOfStock } = (await t.call(admin, 'GET', '/reports/dashboard')).body.data.summary;
  assert.deepEqual([list.length, lowStock, outOfStock], [1, 1, 1]);
});

test('made at the same moment, names and codes still cannot differ in capitals only', async () => {
  const both = async (make) => (await Promise.all(['Dana', 'dana'].map(make))).map((r) => r.status).sort();
  assert.deepEqual(await both((name) => t.call(boss, 'POST', '/users',
    { username: name, full_name: 'Dana', email: `${name.charCodeAt(0)}@example.com`, password: PASSWORD, location_id: t.ids.storeA })), [201, 409]);
  assert.deepEqual(await both((sku) => t.call(admin, 'POST', '/products', { name: 'Tape', category_id, unit_price: 1, sku })), [201, 409]);
});

test('product codes are one whatever the capitals', async () => {
  await t.db.query('DROP INDEX invex.idx_products_sku_lower'); // an older database that already has a pair
  const create = (body) => t.call(admin, 'POST', '/products', { name: 'Tape', category_id, unit_price: 1, ...body });
  const first = (await create({ sku: 'p-00007' })).body.data;
  const again = await create({ sku: 'P-00007' });
  assert.deepEqual([again.status, again.body.code], [409, 'CODE_TAKEN'], again.text);
  assert.equal((await create()).body.data.sku, 'P-00008'); // the next free code sees the lower-case one
  const renamed = await t.call(admin, 'PUT', `/products/${t.ids.widget}`, { sku: 'P-00007' });
  assert.deepEqual([renamed.status, renamed.body.code], [409, 'CODE_TAKEN'], renamed.text);
  assert.equal((await t.call(admin, 'PUT', `/products/${first.id}`, { sku: 'P-00007' })).status, 200); // its own capitals
  // Older data may hold such a pair: both can still be edited.
  await t.db.query("UPDATE invex.products SET sku = 'gadget' WHERE id = $1", [t.ids.empty]);
  assert.equal((await t.call(admin, 'PUT', `/products/${t.ids.empty}`, { sku: 'gadget', name: 'Old' })).status, 200);
  const imported = await t.call(admin, 'POST', '/import/products/commit', {
    rows: [{ name: 'From file', unit_price: 1, category_id, location_id: t.ids.storeA }],
  });
  assert.equal(imported.body.data[0].sku, 'P-00009', imported.text);
});

test('usernames and emails ignore capitals, at sign-in and when taken', async () => {
  await t.db.query('DROP INDEX invex.idx_users_username_lower'); // an older database that already has a pair
  const create = (body) => t.call(boss, 'POST', '/users', { full_name: 'Ana', password: PASSWORD, location_id: t.ids.storeA, ...body });
  const ana = await create({ username: 'Ana', email: 'Ana@Example.com' });
  assert.equal(ana.status, 201, ana.text);
  const login = (body) => t.call(null, 'POST', '/auth/login', { password: PASSWORD, ...body });
  for (const body of [{ username: 'ana' }, { username: 'ANA' }, { email: 'ana@example.COM' }]) {
    const r = await login(body);
    assert.equal(r.body.user?.username, 'Ana', r.text);
  }
  const twin = await create({ username: 'ana', email: 'other@example.com' });
  assert.deepEqual([twin.status, twin.body.code], [409, 'USERNAME_TAKEN'], twin.text);
  const bob = (await create({ username: 'bob', email: 'bob@example.com' })).body.data;
  const rename = await t.call(boss, 'PUT', `/users/${bob.id}`, { username: 'ANA' });
  assert.deepEqual([rename.status, rename.body.code], [409, 'USERNAME_TAKEN'], rename.text);
  assert.equal((await t.call(boss, 'PUT', `/users/${bob.id}`, { username: 'Bob' })).status, 200);

  // A pair from before this rule: each signs in with its own capitals and can still be edited; a third spelling is nobody.
  const hash = await bcrypt.hash(PASSWORD, 4);
  for (const name of ['Cara', 'cara']) {
    await t.db.query("INSERT INTO invex.users (username, password, full_name, role, location_id) VALUES ($1, $2, $1, 'staff', $3)",
      [name, hash, t.ids.storeA]);
  }
  for (const name of ['Cara', 'cara']) {
    const r = await login({ username: name });
    assert.equal(r.body.user?.username, name, r.text);
    assert.equal((await t.call(boss, 'PUT', `/users/${r.body.user.id}`, { username: name, full_name: 'Cara C' })).status, 200);
  }
  assert.equal((await login({ username: 'CARA' })).status, 401);
});

test('019 still runs on a database that has such pairs, and leaves them alone', async () => {
  const file = require('node:path').join(__dirname, '../migrations/019_roles_sites_signin.sql');
  await t.db.query(require('node:fs').readFileSync(file, 'utf8'));
  const { rows } = await t.db.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'invex' AND indexname LIKE 'idx%lower'");
  assert.deepEqual(rows, []);
});
