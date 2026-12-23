// Low-stock and expiry alerts come back when the problem does. Runs the real scanner on the throwaway test database.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { addUser, setStock, signIn } = require('./setup');
const { start } = require('./api');
const model = require('../../backend/models/notificationModel');
const { runScan, composeDigest } = require('../../backend/services/notificationService');

let t;
let db;
let ids;
const stockA = (quantity) => setStock(db, ids.gadget, ids.storeA, quantity);
const scan = () => runScan({ silent: true });
const isLow = (n) => n.title === 'Low stock — GADGET';
const unreadLow = async () => (await model.listActive(null, 100)).filter(isLow);

before(async () => {
  t = await start();
  ({ db, ids } = t);
  await db.query('UPDATE invex.products SET reorder_level = 5 WHERE id = $1', [ids.gadget]);
});
after(() => t.stop());

test('a read low-stock alert stays read while the item is still low', async () => {
  await stockA(3);
  assert.equal((await scan()).newlyCreated.filter(isLow).length, 1);
  await model.markRead(null, (await unreadLow())[0].id);

  assert.equal((await scan()).newlyCreated.filter(isLow).length, 0);
  assert.equal((await unreadLow()).length, 0);
});

test('after restocking, running low again raises a new alert', async () => {
  await stockA(50);
  await scan();
  await stockA(2);

  assert.equal((await scan()).newlyCreated.filter(isLow).length, 1);
  assert.equal((await unreadLow()).length, 1);
});

test('restocking clears an unread alert from the bell and keeps it in the records', async () => {
  const [{ id }] = await unreadLow();
  await stockA(50);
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
  await model.markAllRead(null);
  await setBatch(0);
  await scan();
  await setBatch(4);

  assert.equal((await scan()).newlyCreated.filter(isExpiring).length, 1);
});

test('each site has its own alert, and staff only get their own site\'s: list, live push and read marks', async () => {
  await model.markAllRead(null);
  const people = { a: await addUser(db, 'staff-a', 'staff', ids.storeA), b: await addUser(db, 'staff-b', 'staff', ids.storeB), admin: ids.admin, boss: ids.user };
  const token = {};
  const socket = {};
  for (const [who, id] of Object.entries(people)) {
    token[who] = await signIn(db, id);
    socket[who] = await t.openSocket(token[who]);
  }
  await stockA(2);
  await setStock(db, ids.gadget, ids.storeB, 0);
  await runScan({ silent: false });

  const seen = async (who) => (await t.call(token[who], 'GET', '/notifications')).body.data.map((n) => `${n.type} ${n.location_id}`).sort();
  const [A, B] = [`LOW_STOCK ${ids.storeA}`, `OUT_OF_STOCK ${ids.storeB}`];
  assert.deepEqual(await seen('a'), [A]);
  assert.deepEqual(await seen('b'), [B]);
  assert.deepEqual(await seen('admin'), [A, B]);
  assert.deepEqual(await seen('boss'), [A, B]);

  await new Promise((resolve) => { setTimeout(resolve, 50); });
  const pushed = (who) => socket[who].messages.filter((m) => m.type === 'notification:new').flatMap((m) => m.data.map((n) => `${n.type} ${n.location_id}`)).sort();
  assert.deepEqual(pushed('a'), [A]);
  assert.deepEqual(pushed('b'), [B]);
  assert.deepEqual(pushed('admin'), [A, B]);

  // Marking another site's alert as read, one or all, does not touch it.
  const { id } = (await t.call(token.b, 'GET', '/notifications')).body.data[0];
  assert.equal((await t.call(token.a, 'POST', `/notifications/${id}/read`)).status, 404);
  assert.equal((await t.call(token.a, 'POST', '/notifications/read-all')).status, 200);
  assert.deepEqual(await seen('a'), []);
  assert.deepEqual(await seen('b'), [B]);
});

test('names are shown as text in the alert email, never as HTML', () => {
  const { html, text } = composeDigest([{ type: 'LOW_STOCK', title: '<a href="https://x.test">Fix</a>', body: "3 'left' & low" }]);
  assert.ok(!html.includes('<a '));
  assert.ok(html.includes('&#60;a href=&#34;https://x.test&#34;&#62;Fix&#60;/a&#62;') && html.includes('3 &#39;left&#39; &#38; low'));
  assert.ok(text.includes('<a href="https://x.test">Fix</a>'));
});
