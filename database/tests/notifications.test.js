// Low-stock and expiry alerts come back when the problem does. Runs the real scanner on the throwaway test database.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { DB, rebuild, seed, connect } = require('./setup');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', NOTIF_SCAN_INTERVAL_MS: '0',
  SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
});
const { pool } = require('../../backend/src/config/db');
const model = require('../../backend/models/notificationModel');
const { runScan, composeDigest } = require('../../backend/services/notificationService');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

let db;
let ids;
const setStock = (quantity) => db.query(
  'UPDATE invex.product_stock SET quantity = $1 WHERE product_id = $2 AND location_id = $3', [quantity, ids.gadget, ids.storeA]);
const scan = () => runScan({ silent: true });
const isLow = (n) => n.title === 'Low stock — GADGET';
const unreadLow = async () => (await model.listActive(100)).filter(isLow);

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  await db.query('UPDATE invex.products SET reorder_level = 5 WHERE id = $1', [ids.gadget]);
});
after(async () => {
  await db?.end();
  await pool.end();
});

test('a read low-stock alert stays read while the item is still low', async () => {
  await setStock(3);
  assert.equal((await scan()).newlyCreated.filter(isLow).length, 1);
  await model.markRead((await unreadLow())[0].id);

  assert.equal((await scan()).newlyCreated.filter(isLow).length, 0);
  assert.equal((await unreadLow()).length, 0);
});

test('after restocking, running low again raises a new alert', async () => {
  await setStock(50);
  await scan();
  await setStock(2);

  assert.equal((await scan()).newlyCreated.filter(isLow).length, 1);
  assert.equal((await unreadLow()).length, 1);
});

test('restocking clears an unread alert from the bell and keeps it in the records', async () => {
  const [{ id }] = await unreadLow();
  await setStock(50);
  await scan();

  assert.equal((await unreadLow()).length, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM invex.notifications WHERE id = $1', [id])).rows[0].n, 1);
});

test('an expiry alert comes back when the batch is refilled', async () => {
  const setBatch = (quantity) => db.query(
    'UPDATE invex.product_batches SET quantity = $1, expiry_date = CURRENT_DATE + 3 WHERE id = $2', [quantity, ids.batch]);
  const isExpiring = (n) => n.type === 'EXPIRING_BATCH';
  await setBatch(4);
  assert.equal((await scan()).newlyCreated.filter(isExpiring).length, 1);
  await model.markAllRead();
  await setBatch(0);
  await scan();
  await setBatch(4);

  assert.equal((await scan()).newlyCreated.filter(isExpiring).length, 1);
});

test('names are shown as text in the alert email, never as HTML', () => {
  const { html, text } = composeDigest([{ type: 'LOW_STOCK', title: '<a href="https://x.test">Fix</a>', body: "3 'left' & low" }]);
  assert.ok(!html.includes('<a '));
  assert.ok(html.includes('&#60;a href=&#34;https://x.test&#34;&#62;Fix&#60;/a&#62;') && html.includes('3 &#39;left&#39; &#38; low'));
  assert.ok(text.includes('<a href="https://x.test">Fix</a>'));
});
