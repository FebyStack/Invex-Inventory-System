// What the server accepts from a client: bad ids, numbers and text are refused with a plain 4xx; names and codes that
// differ only in capitals are one.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { signIn, addUser, setLevels, setStock } = require('./setup');
const { start } = require('./api');
const { photos } = require('./photos');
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
    '/adjustments': { product_id, location_id: a, adjustment_type: 'INCREASE', quantity_change: 1, reason_code_id: found, batch_id: t.ids.batch },
    '/transfers': { product_id, from_location_id: a, to_location_id: b, quantity: 1 },
    '/products': { name: 'Gauze', category_id, unit_price: 1, photos: photos() },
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
  for (const url of ['/adjustments', '/transfers']) await each(url, (b, v) => { b.product_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.location_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.reason_code_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.batch_id = v; }, BAD_IDS);
  await each('/adjustments', (b, v) => { b.quantity_change = v; }, [...BAD_QUANTITIES, 0]);
  await each('/transfers', (b, v) => { b.from_location_id = v; }, BAD_IDS);
  await each('/transfers', (b, v) => { b.batch_id = v; }, BAD_IDS);
  await each('/transfers', (b, v) => { b.quantity = v; }, [...BAD_QUANTITIES, 0]);
  await each('/products', (b, v) => { b.category_id = v; }, BAD_IDS);
  await each('/products', (b, v) => { b.supplier_id = v; }, BAD_IDS);
  await each('/products', (b, v) => { b.initial_quantity = v; }, BAD_QUANTITIES);
  await each('/products', (b, v) => { b.levels = [{ location_id: t.ids.storeA, low_level: v, fill_level: 2147483647 }]; }, BAD_QUANTITIES);
  for (const url of ['/products', '/categories', '/suppliers']) await refused(admin, 'PUT', `${url}/abc`, { name: 'x' });
  for (const url of ['/products', '/categories', '/suppliers']) await refused(admin, 'DELETE', `${url}/abc`);
  await refused(boss, 'DELETE', '/reason-codes/abc');
  assert.deepEqual(await count(), start);
});

test('over-long text and negative numbers are a 400 with a plain message', async () => {
  const long = 'x'.repeat(300);
  const start = await count();
  const product = bodies()['/products'];
  for (const change of [{ name: long }, { unit_price: -1 }, { unit_price: 1e12 }, { levels: [{ location_id: t.ids.storeA, low_level: -1, fill_level: 1 }] }, { name: ['a'] }]) {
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
    await refused(admin, 'POST', '/adjustments', { ...bodies()['/adjustments'], batch_id });
    await refused(staff, 'POST', '/transfers', { ...bodies()['/transfers'], batch_id });
  }
  assert.deepEqual(await count(), start);
  const own = await t.call(admin, 'POST', '/adjustments', { ...bodies()['/adjustments'], batch_id: t.ids.batch });
  assert.equal(own.status, 201, own.text);
});

test('the dashboard counts low and out per product and site, like the low-stock list', async () => {
  await setStock(t.db, t.ids.widget, t.ids.storeA, 100);
  await setStock(t.db, t.ids.widget, t.ids.storeB, 2);
  await setLevels(t.db, t.ids.widget, 5);
  await setStock(t.db, t.ids.gadget, t.ids.storeB, 0);
  const list = (await t.call(admin, 'GET', '/reports/low-stock')).body.data;
  const { lowStock, outOfStock } = (await t.call(admin, 'GET', '/reports/dashboard')).body.data.summary;
  assert.deepEqual([list.length, lowStock, outOfStock], [1, 1, 1]);
});

test('on the dashboard and per site, expired pieces are nothing to use', async () => {
  const read = async () => {
    const { summary, charts } = (await t.call(admin, 'GET', '/reports/dashboard')).body.data;
    const sites = (await t.call(admin, 'GET', '/locations/summary')).body.data.global.out;
    return { out: summary.outOfStock, pieces: Number(charts.stockByCategory.find((c) => c.category_name === 'Test').total_quantity), sites };
  };
  const before = await read();
  await setStock(t.db, t.ids.gadget, t.ids.storeB, 7); // no levels there
  await t.db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, 'PAST', 7, '2020-01-01')`, [t.ids.gadget, t.ids.storeB]);
  const now = await read();
  assert.deepEqual(now, before);
  await setStock(t.db, t.ids.gadget, t.ids.storeB, 0);
});

test('the dashboard and Ask add up more pieces than fit in one record', async () => {
  const most = 2147483647;
  await t.db.query(`WITH o AS (INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no, reason) VALUES ('OUT', $1, $2, 'BIG', 'used') RETURNING id)
    INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) SELECT o.id, p, $4, 0 FROM o, unnest($3::int[]) p`, [t.ids.storeA, t.ids.admin, [t.ids.widget, t.ids.gadget], most]);
  await t.db.query(`WITH o AS (INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no, reason) VALUES ('OUT', $1, $2, 'BIG', 'used') RETURNING id)
    INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) SELECT o.id, $3, $4, 0 FROM o`, [t.ids.storeA, t.ids.admin, t.ids.widget, most]);
  const r = await t.call(admin, 'GET', '/reports/dashboard');
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.data.charts.stockMovementSeries.at(-1).out >= 3 * most);
  const ask = require('../../backend/models/askModel');
  assert.equal((await ask.topMovers({ direction: 'fast', days: 30, locationId: null, limit: 1 }))[0].units_out, 2 * most);
  assert.equal(Math.max(...(await ask.orders({ days: 30, locationId: null })).map((o) => o.total_quantity)), 2 * most);
  assert.equal(Number((await t.db.query('SELECT max(total_quantity) AS n FROM invex.ask_v_orders')).rows[0].n), 2 * most);
  const { status, text } = await t.call(admin, 'GET', '/restock/suggestions');
  assert.equal(status, 200, text);
  await t.db.query('UPDATE invex.products SET track_expiry = TRUE WHERE id = $1', [t.ids.widget]);
  for (const lot of ['BIG-1', 'BIG-2']) {
    await t.db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, $3, $4, '2099-01-31')`, [t.ids.widget, t.ids.storeA, lot, most]);
  }
  assert.ok((await t.db.query('SELECT batch_total::float8 AS n FROM invex.vw_batch_drift WHERE product_id = $1', [t.ids.widget])).rows[0].n >= 2 * most);
  await t.db.query("DELETE FROM invex.product_batches WHERE batch_no LIKE 'BIG-%'");
});

test('made at the same moment, names and codes still cannot differ in capitals only', async () => {
  const both = async (make) => (await Promise.all(['Dana', 'dana'].map(make))).map((r) => r.status).sort();
  assert.deepEqual(await both((name) => t.call(boss, 'POST', '/users',
    { username: name, full_name: 'Dana', email: `${name.charCodeAt(0)}@example.com`, password: PASSWORD, location_id: t.ids.storeA })), [201, 409]);
  assert.deepEqual(await both((sku) => t.call(admin, 'POST', '/products', { name: sku === 'dana' ? 'Tape' : 'Gauze', category_id, photos: photos(), sku })), [201, 409]);
});

test('the name of a deleted category is free again, and of a live one it is not', async () => {
  const add = (name) => t.call(admin, 'POST', '/categories', { name });
  const first = (await add('Syringes')).body.category.id;
  await refused(admin, 'POST', '/categories', { name: 'syringes' }, 409);
  assert.equal((await t.call(admin, 'DELETE', `/categories/${first}`)).status, 200);
  const second = await add('Syringes');
  assert.equal(second.status, 201, second.text);
  assert.notEqual(second.body.category.id, first);
  const other = (await add('Needles')).body.category.id;
  await refused(admin, 'PUT', `/categories/${other}`, { name: 'Syringes' }, 409);
});

test('product codes are one whatever the capitals', async () => {
  await t.db.query('DROP INDEX invex.idx_products_sku_lower'); // an older database that already has a pair
  let n = 0;
  const create = (body) => t.call(admin, 'POST', '/products', { name: `Roll ${n += 1}`, category_id, photos: photos(), ...body });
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

test('an edit of a supplier, a category, a site or a product changes what was sent and leaves the rest alone', async () => {
  const site = { name: 'Site C', code: 'SITE-C', city: 'Town' };
  const product = { name: 'Edited thing', category_id, supplier_id, unit_price: 5, unit_of_measure: 'box', photos: photos() };
  for (const [token, path, first, one, other] of [
    [admin, '/suppliers', { name: 'Supplier C', phone: '123', city: 'Town' }, { phone: '456' }, { city: 'City' }],
    [admin, '/categories', { name: 'Category C', description: 'Old', color: '#112233' }, { description: 'New' }, { color: '#445566' }],
    [boss, '/locations', site, { open_time: '08:00' }, { close_time: '20:00' }],
    [admin, '/products', product, { unit_price: 7 }, { maker: 'Maker' }],
  ]) {
    const made = await t.call(token, 'POST', path, first);
    assert.equal(made.status, 201, made.text);
    const url = `${path}/${made.body.data.id}`;
    const read = async () => { const { data, supplier, category } = (await t.call(token, 'GET', url)).body; return data ?? supplier ?? category; };
    const before = await read();
    for (const change of [one, other]) assert.equal((await t.call(token, 'PUT', url, change)).status, 200, `${url} ${JSON.stringify(change)}`);
    const now = await read();
    for (const key of Object.keys(before)) {
      const sent = { ...one, ...other }[key];
      if (key !== 'updated_at') assert.deepEqual(typeof sent === 'number' ? Number(now[key]) : now[key], sent ?? before[key], `${url} ${key}`);
    }
    if (path !== '/locations' && path !== '/products') await refused(token, 'PUT', url, { name: ' ' });
  }
});

test('a list or an object where one value belongs, and a day that does not exist, are refused everywhere', async () => {
  const one = async (method, url, body) => assert.match((await refused(admin, method, url, body)).body.message, /must be one value|only once|Choose a real/, `${method} ${url} ${JSON.stringify(body)}`);
  for (const url of ['/products?search=1&search=2', '/products?search[toString]=1', '/records?kind[]=stock_in', '/reports/dashboard?days=1&days=2', '/users?x=1&x=2', '/labels.pdf?ids=1&ids=2']) await one('GET', url);
  for (const url of ['/orders?date_from=2026-02-30', '/audit-logs?start_date=0000-00-00', '/activity-logs?end_date=2026-13-01', '/transfers?date_to=soon', '/records?from=2027-02-29']) await one('GET', url);
  for (const odd of [{ toString: 1 }, { a: 1 }, ['a'], [[]], {}]) {
    await one('POST', '/categories', { name: 'Odd', color: odd });
    await one('POST', '/users', { username: 'odd', full_name: 'Odd', password: PASSWORD, role: odd });
    await one('POST', '/products', { ...bodies()['/products'], sku: odd });
    await one('POST', '/import/products/commit', { rows: [{ name: odd }] });
    await one('DELETE', '/push/subscribe', { endpoint: odd });
    await one('POST', '/scan/code', { code: odd, location_id: t.ids.storeA });
  }
  await one('POST', '/restock/ordered', { product_id: t.ids.widget, location_id: t.ids.storeA, quantity: 1, expected_date: '2027-02-30' });
  assert.equal((await t.call(null, 'POST', '/auth/login', { username: { toString: 1 }, password: 'x' })).status, 400);
  assert.equal((await t.call(admin, 'GET', '/activity-logs?offset=99999999999999999999')).status, 200);
  let deep = 'x';
  for (let i = 0; i < 5000; i += 1) deep = { who: deep };
  await one('POST', '/categories', { name: 'Deep', who: deep });
});

test('characters no text needs are taken out of what is saved; line breaks stay', async () => {
  const dirt = '\u0000\u000b\u001d\ufffe\uffff\ud800';
  const { body } = await t.call(admin, 'POST', '/categories', { name: `Cl${dirt}ean`, description: `one\r\ntwo\t3 ñ 👩‍⚕️${dirt}` });
  assert.deepEqual([body.data.name, body.data.description], ['Clean', 'one\r\ntwo\t3 ñ 👩‍⚕️']);
  assert.equal((await t.call(admin, 'GET', `/products?search=WID%00${encodeURIComponent('\ufffe')}GET`)).body.data[0].name, 'WIDGET');

  const id = `dirty-${'x'.repeat(16)}`;
  const record = { id, kind: 'stock_out', location_id: t.ids.storeA, made_at: new Date().toISOString(), live: true, v: 1,
    data: { reason: 'other', note: `half${dirt}\nbox`, items: [{ product_id: t.ids.widget, quantity: 1 }], [`o${dirt}dd`]: { toString: 1 } } };
  const sent = await t.call(staff, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: [record] });
  assert.ok(['saved', 'review'].includes(sent.body.results[0].status), sent.text);
  const { rows: [row] } = await t.db.query('SELECT notes FROM invex.orders ORDER BY id DESC LIMIT 1');
  assert.match(row.notes, /half\nbox/);
});

test('a small body that unpacks to something huge is refused at the limit of its route', async () => {
  const { gzipSync } = require('node:zlib');
  const huge = gzipSync(Buffer.alloc(200 * 1024 * 1024, 32));
  const routes = [['POST', '/auth/login'], ['POST', '/categories'], ['POST', '/sync'], ['POST', '/sync/handover'], ['POST', '/products'], ['PUT', `/products/${t.ids.widget}`],
    ['POST', '/products/read-photos'], ['PUT', `/products/${t.ids.widget}/barcodes/1/pack-size`], ['POST', '/scan/code'], ['POST', '/scan/photo'], ['POST', '/import/products/commit'], ['POST', '/ask']];
  const start = process.memoryUsage().rss;
  for (const [method, url] of routes) {
    for (const type of ['application/json', 'application/x-www-form-urlencoded']) {
      const r = await t.call(admin, method, url, huge, { 'Content-Type': type, 'Content-Encoding': 'gzip' });
      assert.ok(type === 'application/json' ? r.status === 413 : r.status < 500, `${method} ${url} ${type} -> ${r.status}`);
    }
  }
  assert.ok(process.memoryUsage().rss - start < 150 * 1024 * 1024);

  const ExcelJS = require('exceljs');
  const upload = async (text) => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Data').addRows([['name', 'unit_of_measure', 'unit_price'], [text, 'pcs', 1]]);
    const body = new FormData();
    body.append('file', new Blob([await book.xlsx.writeBuffer()]), 'p.xlsx');
    const r = await t.page('/api/import/products', { method: 'POST', headers: { Authorization: `Bearer ${admin}` }, body });
    return [r.status, (await r.json()).message];
  };
  assert.deepEqual(await upload('Gauze'), [200, 'Parsed 1 row.']);
  const [status, message] = await upload('a'.repeat(30_000_000));
  assert.deepEqual([status, /too large to read/.test(message)], [400, true]);
});
