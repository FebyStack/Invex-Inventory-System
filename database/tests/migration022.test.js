// Migration 022 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration, setStock } = require('./setup');

const FILE = '022_scan_undo_devices.sql';
let db;
let ids;
let before022;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  users: await rows('SELECT id, username, password, role, location_id, disabled_at FROM invex.users ORDER BY id'),
  sessions: await rows('SELECT id, user_id, token_hash, created_at, last_used_at, expires_at, ended_at FROM invex.sessions ORDER BY id'),
  submissions: await rows('SELECT user_id, key, request_hash, created_at, result FROM invex.submissions ORDER BY key'),
  orders: await rows('SELECT id, order_type, user_id, order_date, made_at, reason, is_deleted FROM invex.orders ORDER BY id'),
  adjustments: await rows('SELECT id, product_id, adjustment_type, quantity_change, batch_id, user_id, is_deleted FROM invex.stock_adjustments ORDER BY id'),
  reviews: await rows('SELECT id, kind, status, user_id, submission_id, decided_at FROM invex.stock_reviews ORDER BY id'),
  logs: await rows('SELECT id, user_id, action FROM invex.activity_logs ORDER BY id'),
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock ORDER BY id'),
  audit: (await rows('SELECT count(*)::int AS n FROM invex.audit_logs'))[0].n,
});
const adjust = async (type, quantity, batch = null, to = null) => {
  const [{ id: reason }] = await rows(`SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'`);
  return (await rows('CALL invex.sp_adjust_stock($1, $2, $3, $4, $5, $6, NULL, $7, $8, NULL)',
    [ids.widget, ids.storeA, type, quantity, reason, ids.admin, batch, to]))[0].p_adjustment_id;
};
const adjustment = async (id) => (await rows('SELECT lots, device_id, undone_at FROM invex.stock_adjustments WHERE id = $1', [id]))[0];

before(async () => {
  rebuild({ upTo: '021' });
  db = await connect();
  ids = await seed(db);
  await db.query('UPDATE invex.products SET track_expiry = TRUE WHERE id = $1', [ids.widget]);
  await setStock(db, ids.widget, ids.storeA, 4);
  await db.query(`INSERT INTO invex.sessions (user_id, token_hash, ended_at) VALUES ($1, repeat('a', 64), NULL), ($1, repeat('b', 64), now())`, [ids.admin]);
  await db.query(`INSERT INTO invex.submissions (user_id, key, request_hash, result)
    VALUES ($1, 'form-key-0000001', repeat('c', 64), NULL), ($2, 'form-key-0000001', repeat('d', 64), NULL), ($1, 'device-key-00001', repeat('e', 64), '{"status":"saved"}')`, [ids.admin, ids.user]);
  await db.query(`INSERT INTO invex.orders (order_type, source_location_id, user_id) VALUES ('OUT', $1, $2)`, [ids.storeA, ids.admin]);
  await adjust('DECREASE', 1, ids.batch);
  await db.query(`INSERT INTO invex.stock_reviews (kind, location_id, product_id, quantity, user_id, submission_id) VALUES ('short', $1, $2, 1, $3, 'device-key-00001')`,
    [ids.storeA, ids.widget, ids.admin]);
  await db.query(`INSERT INTO invex.activity_logs (user_id, action) VALUES ($1, 'LOGIN')`, [ids.admin]);
  before022 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('everything that was there is still there, and nobody has a PIN yet', async () => {
  assert.deepEqual(await contents(), before022);
  assert.deepEqual(await rows('SELECT DISTINCT pin_hash, pin_failed, pin_locked_until FROM invex.users'), [{ pin_hash: null, pin_failed: 0, pin_locked_until: null }]);
  assert.deepEqual(await rows('SELECT DISTINCT device_id, undone_at, undone_by, undo_reason FROM invex.orders'), [{ device_id: null, undone_at: null, undone_by: null, undo_reason: null }]);
  assert.deepEqual(await rows('SELECT lots FROM invex.stock_adjustments'), [{ lots: null }], 'nobody noted the lots of an older change');
  assert.deepEqual(await rows('SELECT 1 FROM invex.devices'), []);
});

test('running it again keeps devices, their sessions and what they sent', async () => {
  const [{ id }] = await rows(`INSERT INTO invex.devices (name, location_id, created_by) VALUES ('Front desk', $1, $2) RETURNING id`, [ids.storeA, ids.admin]);
  await db.query(`INSERT INTO invex.sessions (device_id, token_hash, expires_at) VALUES ($1, repeat('f', 64), 'infinity')`, [id]);
  await db.query(`INSERT INTO invex.submissions (device_id, key, request_hash, result) VALUES ($1, 'device-key-00002', repeat('0', 64), '{}')`, [id]);
  await db.query(`INSERT INTO invex.orders (order_type, source_location_id, device_id) VALUES ('OUT', $1, $2)`, [ids.storeA, id]);
  await db.query(`INSERT INTO invex.stock_reviews (kind, location_id, device_id) VALUES ('person', $1, $2)`, [ids.storeA, id]);
  await db.query(`INSERT INTO invex.activity_logs (action, device_id) VALUES ('X', $1)`, [id]);
  const now = await contents();
  applyMigration(FILE);
  assert.deepEqual(await contents(), now);
});

test('a session, a submission, an order and a review belong to somebody', async () => {
  const [{ id }] = await rows('SELECT id FROM invex.devices LIMIT 1');
  await assert.rejects(db.query(`INSERT INTO invex.sessions (token_hash) VALUES (repeat('1', 64))`), /sessions_owner_check/);
  await assert.rejects(db.query(`INSERT INTO invex.sessions (user_id, device_id, token_hash) VALUES ($1, $2, repeat('1', 64))`, [ids.admin, id]), /sessions_owner_check/);
  await assert.rejects(db.query(`INSERT INTO invex.submissions (key, request_hash) VALUES ('nobody-key-00001', repeat('1', 64))`), /submissions_owner_check/);
  await assert.rejects(db.query(`INSERT INTO invex.orders (order_type, source_location_id) VALUES ('OUT', $1)`, [ids.storeA]), /orders_owner_check/);
  await assert.rejects(db.query(`INSERT INTO invex.stock_reviews (kind) VALUES ('person')`), /stock_reviews_owner_check/);
});

test('one submission key per person and per device, and one device record whoever sends it', async () => {
  const [{ id }] = await rows('SELECT id FROM invex.devices LIMIT 1');
  const add = (user, device, key, result = null) => db.query(
    `INSERT INTO invex.submissions (user_id, device_id, key, request_hash, result) VALUES ($1, $2, $3, repeat('2', 64), $4)`, [user, device, key, result]);
  await assert.rejects(add(ids.admin, null, 'form-key-0000001'), /submissions_by_user/);
  await assert.rejects(add(null, id, 'device-key-00002'), /submissions_by_device/);
  await assert.rejects(add(ids.user, null, 'device-key-00002', '{}'), /submissions_device_key/);
});

test('a change notes what it did to each lot', async () => {
  // LOT-1 holds 3 after the change in `before`; a second one expires later.
  const lot2 = (await rows(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, 'LOT-2', 5, '2028-01-31') RETURNING id`,
    [ids.widget, ids.storeA]))[0].id;
  await setStock(db, ids.widget, ids.storeA, 8);
  assert.deepEqual((await adjustment(await adjust('DECREASE', 4))).lots, [{ batch_id: ids.batch, quantity: -3 }, { batch_id: lot2, quantity: -1 }]);
  assert.deepEqual((await adjustment(await adjust('INCREASE', 2, lot2))).lots, [{ batch_id: lot2, quantity: 2 }]);
  const moved = await adjustment(await adjust('TRANSFER', 1, lot2, ids.storeB));
  const there = (await rows(`SELECT id FROM invex.product_batches WHERE batch_no = 'LOT-2' AND location_id = $1`, [ids.storeB]))[0].id;
  assert.deepEqual(moved.lots, [{ batch_id: lot2, quantity: -1 }, { batch_id: there, quantity: 1 }]);
  await assert.rejects(adjust('DECREASE', 100), /Insufficient stock/);
  await assert.rejects(adjust('OTHER', 1), /Unknown adjustment type/);
  for (const n of [0, null]) await assert.rejects(adjust('INCREASE', n), /greater than 0/);
});

test('the audit trail names the device, never a PIN, and is not filled with wrong tries', async () => {
  const [{ id }] = await rows('SELECT id FROM invex.devices LIMIT 1');
  const audit = () => rows(`SELECT changed_by, device_id, device_name, changed_by_name, old_data, new_data FROM invex.vw_audit_trail WHERE table_name = 'users' ORDER BY id`);
  const n = (await audit()).length;
  await db.query('UPDATE invex.users SET pin_failed = 3, pin_locked_until = now() WHERE id = $1', [ids.admin]);
  assert.equal((await audit()).length, n);
  await db.query('BEGIN');
  await db.query(`SELECT set_config('app.user_id', '', true), set_config('app.device_id', $1, true)`, [String(id)]);
  await db.query(`UPDATE invex.users SET pin_hash = 'SECRET-HASH' WHERE id = $1`, [ids.admin]);
  await db.query('COMMIT');
  const row = (await audit()).at(-1);
  assert.deepEqual([row.changed_by, row.device_id, row.device_name, row.changed_by_name], [null, id, 'Front desk', 'Front desk']);
  assert.doesNotMatch(JSON.stringify(row), /SECRET-HASH|pin_hash/);
});

test('nobody but the app reads devices', async () => {
  for (const { role } of await rows(`SELECT rolname AS role FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'invex_ask_reader')`)) {
    assert.deepEqual(await rows(`SELECT has_table_privilege($1, 'invex.devices', 'SELECT') AS ok`, [role]), [{ ok: false }], role);
  }
  assert.deepEqual(await rows(`SELECT 1 FROM information_schema.role_table_grants WHERE table_schema = 'invex' AND table_name = 'devices' AND grantee = 'PUBLIC'`), []);
});
