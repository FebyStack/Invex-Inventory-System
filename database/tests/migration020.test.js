// Migration 020 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration } = require('./setup');

const FILE = '020_offline_sync.sql';
let db;
let before020;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  orders: await rows('SELECT id, order_type, user_id, reference_no, notes, order_date FROM invex.orders ORDER BY id'),
  items: await rows('SELECT id, order_id, product_id, batch_id, quantity, unit_price FROM invex.order_items ORDER BY id'),
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock ORDER BY id'),
  batches: await rows('SELECT id, batch_no, quantity FROM invex.product_batches ORDER BY id'),
  submissions: await rows('SELECT user_id, key, request_hash FROM invex.submissions ORDER BY key'),
  sessions: await rows('SELECT id, user_id, token_hash, ended_at FROM invex.sessions ORDER BY id'),
});

let ids;
before(async () => {
  rebuild({ upTo: '019' });
  db = await connect();
  ids = await seed(db);
  const [{ id }] = await rows(`INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no, notes) VALUES ('OUT', $1, $2, 'OUT-1', 'old') RETURNING id`, [ids.storeA, ids.admin]);
  await db.query('INSERT INTO invex.order_items (order_id, product_id, batch_id, quantity, unit_price) VALUES ($1, $2, $3, 3, 10)', [id, ids.widget, ids.batch]);
  await db.query(`INSERT INTO invex.submissions (user_id, key, request_hash) VALUES ($1, 'aaaaaaaaaaaaaaaaaaaa', repeat('a', 64)), ($2, 'aaaaaaaaaaaaaaaaaaaa', repeat('a', 64))`, [ids.admin, ids.user]);
  await db.query(`INSERT INTO invex.sessions (user_id, token_hash) VALUES ($1, repeat('b', 64))`, [ids.admin]);
  before020 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('nothing that was there is lost or changed', async () => {
  assert.deepEqual(await contents(), before020);
});

test('old records read as made online, with nothing short', async () => {
  assert.deepEqual(await rows('SELECT made_at, reason, saved_offline FROM invex.orders'), [{ made_at: null, reason: null, saved_offline: false }]);
  assert.deepEqual(await rows('SELECT short_quantity FROM invex.order_items'), [{ short_quantity: 0 }]);
});

test('running it again keeps the reviews made since', async () => {
  await db.query(`INSERT INTO invex.stock_reviews (kind, user_id) VALUES ('held', $1)`, [ids.admin]);
  applyMigration(FILE);
  assert.equal((await rows('SELECT 1 FROM invex.stock_reviews')).length, 1);
  assert.equal((await rows(`SELECT 1 FROM pg_trigger WHERE tgrelid = 'invex.stock_reviews'::regclass AND NOT tgisinternal`)).length, 1);
});

test('the database refuses a line of nothing, a negative one, an unknown review and an open review with a decision', async () => {
  const [{ id }] = before020.orders;
  const line = (quantity, short) => db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, short_quantity, unit_price) VALUES ($1, $2, $3, $4, 1)', [id, ids.widget, quantity, short]);
  for (const [quantity, short] of [[0, 0], [-1, 5], [1, -1]]) await assert.rejects(line(quantity, short), /check/);
  await line(0, 4);
  const review = (kind, status, decided) => db.query('INSERT INTO invex.stock_reviews (kind, status, decided_at, user_id) VALUES ($1, $2, $3, $4)', [kind, status, decided, ids.admin]);
  await assert.rejects(review('nonsense', 'waiting', null), /check/);
  await assert.rejects(review('short', 'nonsense', new Date()), /check/);
  await assert.rejects(review('short', 'waiting', new Date()), /check/);
  await assert.rejects(review('short', 'checked', null), /check/);
});

test('one device record is one submission whoever sends it; the older kind of key still belongs to one person', async () => {
  const claim = (user) => db.query(`INSERT INTO invex.submissions (user_id, key, request_hash, result) VALUES ($1, 'bbbbbbbbbbbbbbbbbbbb', repeat('c', 64), '{}') ON CONFLICT DO NOTHING`, [user]);
  assert.deepEqual([(await claim(ids.admin)).rowCount, (await claim(ids.user)).rowCount], [1, 0]);
});

test('nobody but the app reads or writes reviews, and what only orders used is gone', async () => {
  const roles = (await rows(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'invex_ask_reader')`)).map((r) => r.rolname);
  for (const role of ['public', ...roles]) {
    const [{ ok }] = await rows(`SELECT has_table_privilege($1, 'invex.stock_reviews', 'SELECT, INSERT, UPDATE, DELETE') AS ok`, [role]);
    assert.equal(ok, false, role);
  }
  assert.deepEqual(await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'invex'::regnamespace 
    AND (proname LIKE 'sp_process_stock%' OR proname = 'fn_calculate_order_total')`), []);
});
