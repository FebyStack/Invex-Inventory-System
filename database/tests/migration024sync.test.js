// Migration 024 (sync) on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, addUser } = require('./setup');

const FILE = '024_what_if_fixes.sql';
let db;
let ids;
let before024;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock ORDER BY id'),
  users: await rows('SELECT id, username, pin_hash, pin_failed, pin_locked_until FROM invex.users ORDER BY id'),
  devices: await rows('SELECT id, name, revoked_at FROM invex.devices ORDER BY id'),
  sessions: await rows('SELECT id, user_id, device_id, ended_at, expires_at FROM invex.sessions ORDER BY id'),
  notifications: await rows('SELECT id, type, dedup_key, title FROM invex.notifications ORDER BY id'),
  reviews: await rows('SELECT id, kind, status, order_id, details FROM invex.stock_reviews ORDER BY id'),
  lines: await rows('SELECT order_id, product_id, quantity FROM invex.order_items ORDER BY id'),
});
const order = async (saved_offline) => (await rows(
  `INSERT INTO invex.orders (order_type, reference_no, user_id, source_location_id, saved_offline) VALUES ('OUT', $1, $2, $3, $4) RETURNING id`,
  [`T-${Math.random()}`, ids.admin, ids.storeA, saved_offline]))[0].id;
const line = (orderId, productId) => db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 1, 1)', [orderId, productId]);

before(async () => {
  rebuild({ upTo: '023' });
  db = await connect();
  ids = await seed(db);
  ids.ana = await addUser(db, 'ana', 'staff', ids.storeA);
  await db.query(`UPDATE invex.users SET pin_hash = 'x', pin_failed = 3 WHERE id = $1`, [ids.ana]);
  ids.device = (await rows(`INSERT INTO invex.devices (name, location_id, created_by) VALUES ('Desk', $1, $2) RETURNING id`, [ids.storeA, ids.admin]))[0].id;
  await db.query(`INSERT INTO invex.sessions (device_id, token_hash, expires_at) VALUES ($1, repeat('a', 64), 'infinity')`, [ids.device]);
  await db.query(`INSERT INTO invex.notifications (type, dedup_key, title, body, location_id) VALUES ('RESTOCK', 'r', 'r', 'x', $1)`, [ids.storeA]);
  await db.query(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, details) VALUES ('held', $1, $2, '{"message":"x"}')`, [ids.storeA, ids.ana]);
  await line(await order(true), ids.gadget);
  before024 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('what was there stays as it was, and the new columns say that nothing is known yet', async () => {
  assert.deepEqual(await contents(), before024);
  assert.deepEqual(await rows('SELECT pin_changed_at FROM invex.users WHERE id = $1', [ids.ana]), [{ pin_changed_at: null }]);
  assert.deepEqual(await rows('SELECT pin_contents_since FROM invex.devices'), [{ pin_contents_since: null }]);
  assert.deepEqual(await rows('SELECT DISTINCT handed_over FROM invex.sessions'), [{ handed_over: 0 }]);
});

test('a line for a deleted product is refused, except in a record that came late', async () => {
  await db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [ids.gadget]);
  await assert.rejects(line(await order(false), ids.gadget), /deleted/i);
  await line(await order(true), ids.gadget);
});

test('wrong PINs are a kind of alert; an unknown kind is still refused', async () => {
  const add = (type) => db.query(`INSERT INTO invex.notifications (type, dedup_key, title, body, location_id) VALUES ($1::text, $1::text, 'x', 'x', $2)`, [type, ids.storeA]);
  await add('WRONG_PINS');
  await assert.rejects(add('NO_SUCH_KIND'), /notifications_type_check/);
});

test('running it again keeps what was noted since', async () => {
  await db.query('UPDATE invex.users SET pin_changed_at = now() WHERE id = $1', [ids.ana]);
  await db.query('UPDATE invex.devices SET pin_contents_since = now()');
  await db.query('UPDATE invex.sessions SET handed_over = 7');
  const noted = () => rows('SELECT u.pin_changed_at, d.pin_contents_since, s.handed_over FROM invex.users u, invex.devices d, invex.sessions s WHERE u.id = $1', [ids.ana]);
  const was = [await noted(), await contents()];
  applyMigration(FILE);
  assert.deepEqual([await noted(), await contents()], was);
});
