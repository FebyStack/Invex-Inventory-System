// The hourly restock message: when, once, to whom, and what is in it. The clock is a parameter.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { addUser, setLevels, setStock, signIn } = require('./setup');
const { start } = require('./api');
const { pushBox } = require('./pushBox');
const pushService = require('../../backend/services/pushService');
const restockService = require('../../backend/services/restockService');
const { runScan } = require('../../backend/services/notificationService');
const { manilaToday, addDays } = require('../../backend/services/askTime');

let t; let db; let ids; let box; const token = {};
/** That time of the day in Manila; `day` 1 is tomorrow. */
const at = (time, day = 0) => new Date(`${addDays(manilaToday(), day)}T${time}+08:00`);
const tick = (time, day) => restockService.tick(at(time, day));
const sends = async () => (await db.query(
  `SELECT l.code || ' ' || to_char(s.hour AT TIME ZONE 'Asia/Manila', 'HH24:MI') AS at, s.items, s.sent, s.failed FROM invex.restock_sends s JOIN invex.locations l ON l.id = s.location_id ORDER BY s.hour, l.code`)).rows;
const hours = async (site = 'A') => (await sends()).filter((s) => s.at.startsWith(site)).map((s) => s.at.slice(2));
const open = (site, from, to) => db.query('UPDATE invex.locations SET open_time = $2, close_time = $3 WHERE id = $1', [site, from, to]);
const bell = async (who) => (await t.call(token[who], 'GET', '/notifications')).body.data.filter((n) => n.type === 'RESTOCK').map((n) => n.title);
const quiet = async (work) => { const { error } = console; const lines = []; console.error = (...a) => lines.push(a.join(' ')); try { await work(); } finally { console.error = error; } return lines; };

before(async () => {
  t = await start();
  ({ db, ids } = t);
  box = await pushBox();
  const people = { a: await addUser(db, 'staff-a', 'staff', ids.storeA), b: await addUser(db, 'staff-b', 'staff', ids.storeB), admin: ids.admin, boss: ids.user };
  for (const [who, id] of Object.entries(people)) {
    token[who] = await signIn(db, id);
    assert.equal((await t.call(token[who], 'POST', '/push/subscribe', box.subscribe(who))).status, 200);
  }
});
after(async () => { await box.stop(); await t.stop(); });
// Store A is open 9 to 18 and has two items to order; Store B has none.
beforeEach(async () => {
  await db.query('DELETE FROM invex.restock_sends; DELETE FROM invex.restock_orders; DELETE FROM invex.notifications');
  for (const site of [ids.storeA, ids.storeB]) await open(site, '09:00', '18:00');
  await db.query('DELETE FROM invex.product_stock WHERE location_id = $1', [ids.storeB]);
  await setStock(db, ids.widget, ids.storeA, 1);
  await setStock(db, ids.gadget, ids.storeA, 1);
  await setLevels(db, [ids.widget, ids.gadget], 5);
  box.got.length = 0;
});

test('one message per site and hour, to its people, with a number and no names', async () => {
  await tick('10:00:10');
  await tick('10:01:10');
  await tick('10:59:59');
  assert.deepEqual(await sends(), [{ at: 'A 10:00', items: 2, sent: 2, failed: 0 }, { at: 'B 10:00', items: 0, sent: 0, failed: 0 }]);
  assert.deepEqual(box.got.map((g) => g.name).sort(), ['a', 'admin']);
  assert.deepEqual(box.got[0].message, { title: 'Store A: 2 items to order', body: 'Open Invex to see the list.', link: '/restock', tag: `restock-${ids.storeA}` });
  assert.equal(box.got[0].headers.topic, `restock-${ids.storeA}`);
  await tick('11:00:00');
  assert.equal(box.got.length, 4);
});

test('from opening to closing, both included, and not outside', async () => {
  for (const time of ['08:59', '09:00', '09:30', '17:59', '18:00', '18:30', '19:00', '23:59', '00:00']) await tick(`${time}:00`);
  assert.deepEqual(await hours(), ['09:00', '17:00', '18:00']);
});

test('a server that starts at 9:40 still sends nine o\'clock\'s', async () => {
  await tick('09:40:00');
  assert.deepEqual(await hours(), ['09:00']);
});

test('opening hours that are no full hour, past midnight, or a single one', async () => {
  const day = async () => { await db.query('DELETE FROM invex.restock_sends'); for (let h = 0; h < 24; h += 1) await tick(`${String(h).padStart(2, '0')}:05:00`); return (await hours()).map((h) => Number(h.slice(0, 2))); };
  await open(ids.storeA, '08:30', '11:45');
  assert.deepEqual(await day(), [9, 10, 11]);
  await open(ids.storeA, '22:00', '02:00');
  assert.deepEqual(await day(), [0, 1, 2, 22, 23]);
  await open(ids.storeA, '09:00', '09:00');
  assert.deepEqual(await day(), [9]);
  await open(ids.storeA, '00:00', '23:59');
  assert.equal((await day()).length, 24);
});

test('opening hours changed during the day count from then on, and an hour is never sent twice', async () => {
  await tick('10:05:00');
  await open(ids.storeA, '14:00', '20:00');
  await tick('11:05:00');
  await open(ids.storeA, '08:00', '20:00');
  await tick('10:50:00');
  await tick('19:05:00');
  assert.deepEqual(await hours(), ['10:00', '19:00']);
});

test('two servers at the same moment send once', async () => {
  await Promise.all([1, 2, 3, 4].map(() => tick('10:00:00')));
  assert.equal(box.got.length, 2);
  assert.equal((await sends()).length, 2);
});

test('a server that stops half way does not send that hour again, but the bell has it', async () => {
  const { send } = pushService;
  pushService.send = () => { throw new Error('stopped'); };
  const log = await quiet(() => tick('10:00:00'));
  pushService.send = send;
  assert.equal(log.length, 1);
  await tick('10:01:00');
  assert.deepEqual((await sends())[0], { at: 'A 10:00', items: 2, sent: null, failed: null });
  assert.deepEqual([box.got.length, await bell('a')], [0, ['Store A: 2 items to order']]);
  await tick('11:00:00');
  assert.equal(box.got.length, 2);
});

test('one site that fails does not stop the next', async () => {
  await setStock(db, ids.widget, ids.storeB, 1);
  await setLevels(db, [ids.widget, ids.gadget], 5);
  const { send } = pushService;
  pushService.send = (subscriptions, message, ...more) => { if (message.title.startsWith('Store A')) throw new Error('stopped'); return send(subscriptions, message, ...more); };
  await quiet(() => tick('10:00:00'));
  pushService.send = send;
  assert.deepEqual(box.got.map((g) => g.message.title), ['Store B: 1 item to order', 'Store B: 1 item to order']);
});

test('ordered items are quiet until they are late; nothing to order disturbs nobody', async () => {
  const order = async (product_id) => (await t.call(token.admin, 'POST', '/restock/ordered', { product_id, location_id: ids.storeA, quantity: 9, expected_date: manilaToday() })).body.data;
  await order(ids.widget);
  await tick('10:00:00');
  assert.equal(box.got[0].message.title, 'Store A: 1 item to order');
  await order(ids.gadget);
  box.got.length = 0;
  await tick('11:00:00');
  assert.deepEqual([box.got.length, (await sends()).at(-2)], [0, { at: 'A 11:00', items: 0, sent: 0, failed: 0 }]);
  await tick('09:00:00', 1);
  assert.equal(box.got[0].message.title, 'Store A: 2 items to order');
});

test('the bell: one per site, unread again every hour, gone when there is nothing to order; not for a super admin', async () => {
  const socket = { a: await t.openSocket(token.a), b: await t.openSocket(token.b), boss: await t.openSocket(token.boss) };
  await tick('10:00:00');
  assert.deepEqual([await bell('a'), await bell('b'), await bell('admin'), await bell('boss')], [['Store A: 2 items to order'], [], ['Store A: 2 items to order'], []]);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  const live = (who) => socket[who].messages.filter((m) => m.type === 'notification:new').flatMap((m) => m.data.map((n) => [n.type, n.link]));
  assert.deepEqual([live('a'), live('b'), live('boss')], [[['RESTOCK', '/restock']], [], []]);

  await t.call(token.a, 'POST', '/notifications/read-all');
  assert.deepEqual([await bell('a'), (await bell('admin')).length], [[], 1]);
  await runScan({ silent: true });
  assert.deepEqual(await bell('a'), []);
  await tick('11:00:00');
  assert.deepEqual([(await bell('a')).length, (await bell('admin')).length], [1, 1]);

  await setStock(db, ids.widget, ids.storeA, 50);
  await runScan({ silent: true });
  assert.deepEqual(await bell('a'), ['Store A: 1 item to order']);
  await setStock(db, ids.gadget, ids.storeA, 50);
  await runScan({ silent: true });
  assert.deepEqual([await bell('a'), await bell('admin')], [[], []]);
});

test('a deleted site gets nothing', async () => {
  await db.query('UPDATE invex.locations SET is_deleted = TRUE WHERE id = $1', [ids.storeA]);
  await tick('10:00:00');
  assert.deepEqual(await hours(), []);
  await db.query('UPDATE invex.locations SET is_deleted = FALSE');
});
