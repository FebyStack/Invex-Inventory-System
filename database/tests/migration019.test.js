// Migration 019 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, applyMigration } = require('./setup');

const FILE = '019_roles_sites_signin.sql';
let db;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const id = async (sql, params) => (await rows(`${sql} RETURNING id`, params))[0].id;

// What must be the same before and after.
const contents = async () => ({
  users: await rows('SELECT id, username, email, is_deleted FROM invex.users ORDER BY id'),
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock WHERE quantity > 0 ORDER BY id'),
  products: await rows('SELECT id, sku, name FROM invex.products ORDER BY id'),
  orders: await rows('SELECT id, order_type, reference_no, user_id FROM invex.orders ORDER BY id'),
  items: await rows('SELECT order_id, product_id, quantity, unit_price FROM invex.order_items ORDER BY id'),
  batches: await rows('SELECT id, batch_no, quantity FROM invex.product_batches ORDER BY id'),
  alerts: await rows('SELECT id, title, is_read FROM invex.notifications ORDER BY id'),
});

let siteA;
let siteB;
let before019;

before(async () => {
  rebuild({ upTo: '018' });
  db = await connect();
  siteA = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Site A', 'A', 'store')`);
  siteB = await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Site B', 'B', 'store')`);
  const user = (name, role, site) => id(
    `INSERT INTO invex.users (username, password, full_name, email, role, location_id) VALUES ($1, 'x', $1, $2, $3, $4)`,
    [name, `${name}@example.com`, role, site]);
  const boss = await user('boss', 'super_admin', null);
  await user('manager', 'sub_admin', siteA);
  await user('helper', 'staff', siteB);
  const category = await id(`INSERT INTO invex.categories (name) VALUES ('Test')`);
  const product = (name) => id(`INSERT INTO invex.products (name, sku, category_id, unit_price, reorder_level) VALUES ($1, $1, $2, 10, 5)`, [name, category]);
  const gloves = await product('GLOVES');
  const gauze = await product('GAUZE');
  await product('gauze'); // older data can hold codes and names that differ in capitals only
  await user('Helper', 'staff', siteB);
  // The old triggers made a 0 row for both products at both sites. Gloves: stocked at A, used up at B.
  const stock = (p, site, sku, quantity) => db.query(
    'UPDATE invex.product_stock SET location_sku = $3, quantity = $4 WHERE product_id = $1 AND location_id = $2', [p, site, sku, quantity]);
  await stock(gloves, siteA, 'A-001', 7);
  await stock(gloves, siteB, 'B-001', 0);
  await stock(gauze, siteB, null, 3); // stocked, but never given a site code
  await id(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, 'LOT-1', 7, '2027-01-31')`, [gloves, siteA]);
  const order = await id(`INSERT INTO invex.orders (order_type, destination_location_id, user_id, reference_no) VALUES ('IN', $1, $2, 'IN-A-001-00001')`, [siteA, boss]);
  await db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 7, 10)', [order, gloves]);
  await db.query(`INSERT INTO invex.notifications (type, dedup_key, title, body) VALUES ('LOW_STOCK', 'LOW_STOCK:1', 'Low stock', 'x')`);
  before019 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('no account, stock, order, batch or alert is lost', async () => {
  assert.deepEqual(await contents(), before019);
});

test('sub admins become admins of every site; staff keep their site; the old role is refused', async () => {
  assert.deepEqual(await rows('SELECT username, role, location_id, disabled_at FROM invex.users ORDER BY username'), [
    { username: 'boss', role: 'super_admin', location_id: null, disabled_at: null },
    { username: 'helper', role: 'staff', location_id: siteB, disabled_at: null },
    { username: 'Helper', role: 'staff', location_id: siteB, disabled_at: null },
    { username: 'manager', role: 'admin', location_id: null, disabled_at: null },
  ]);
  await assert.rejects(db.query(`UPDATE invex.users SET role = 'sub_admin'`), /users_role_check/);
});

test('pairs that differ in capitals only are left alone: there is no rule against them then', async () => {
  assert.deepEqual(await rows("SELECT indexname FROM pg_indexes WHERE schemaname = 'invex' AND indexname LIKE 'idx%lower'"), []);
});

test('a stock row stays only where the product was stocked, used-up ones included', async () => {
  assert.deepEqual(await rows(`SELECT p.sku, l.code, ps.quantity FROM invex.product_stock ps
      JOIN invex.products p ON p.id = ps.product_id JOIN invex.locations l ON l.id = ps.location_id ORDER BY 1, 2`), [
    { sku: 'GAUZE', code: 'B', quantity: 3 },
    { sku: 'GLOVES', code: 'A', quantity: 7 },
    { sku: 'GLOVES', code: 'B', quantity: 0 },
  ]);
  await id(`INSERT INTO invex.locations (name, code, type) VALUES ('Site C', 'C', 'store')`);
  assert.equal((await rows('SELECT 1 FROM invex.product_stock')).length, 3, 'a new site starts empty');
});

test('nothing in the database reads the old site code any more', async () => {
  assert.deepEqual(await rows(`SELECT viewname AS name FROM pg_views WHERE schemaname = 'invex' AND definition LIKE '%location_sku%'
    UNION ALL SELECT proname FROM pg_proc WHERE pronamespace = 'invex'::regnamespace AND prosrc LIKE '%location_sku%'
    UNION ALL SELECT table_name FROM information_schema.columns WHERE table_schema = 'invex' AND column_name LIKE '%location_sku'`), []);
});

test('the rebuilt views and functions answer with the product code', async () => {
  assert.deepEqual(await rows('SELECT sku, location_name, current_stock FROM invex.fn_get_low_stock(NULL) ORDER BY 1, 2'), [
    { sku: 'GAUZE', location_name: 'Site B', current_stock: 3 }, { sku: 'GLOVES', location_name: 'Site B', current_stock: 0 }]);
  assert.deepEqual(await rows('SELECT sku FROM invex.fn_get_expiring_batches(3650, NULL)'), [{ sku: 'GLOVES' }]);
  assert.equal((await rows('SELECT sku FROM invex.vw_stock_forecast')).length, 3);
  assert.equal((await rows('SELECT sku FROM invex.fn_top_movers(NULL)')).length, 3);
});

test('the Ask views stay behind their site filter, and only the owner reads the sign-in tables', async () => {
  assert.deepEqual(await rows(`SELECT relname FROM pg_class WHERE relnamespace = 'invex'::regnamespace AND relname LIKE 'ask\\_v\\_%'
                               AND NOT COALESCE('security_barrier=true' = ANY(reloptions), FALSE)`), []);
  assert.deepEqual(await rows(`SELECT t FROM unnest(ARRAY['sessions', 'sign_in_tries']) t
                               WHERE has_table_privilege('invex_ask_reader', 'invex.' || t, 'SELECT')`), []);
  assert.deepEqual(await rows(`SELECT 1 FROM pg_proc WHERE proname = 'fn_get_low_stock' AND has_function_privilege('invex_ask_reader', oid, 'EXECUTE')`), []);
});
