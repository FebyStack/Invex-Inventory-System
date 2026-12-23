// Not received after a day: both sites are told, once a day, until it is. The clock is a parameter. And who waits for stock is
// told that it does not come. Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { kit } = require('./transferKit');
const { pushBox } = require('./pushBox');
const { remind } = require('../../backend/services/transferReminder');
const { runScan } = require('../../backend/services/notificationService');

const HOUR = 3_600_000;
let k; let box; let id; let sent;
const names = () => box.got.map((g) => g.name).sort();
const bell = async (who) => (await k.t.call(k.token[who], 'GET', '/notifications')).body.data.filter((n) => n.type === 'TRANSFER').map((n) => n.title);
const after_ = (hours) => remind(new Date(sent + hours * HOUR));

/** Waits for the messages of a step: its answer does not. */
async function told(n) {
  for (let i = 0; box.got.length < n && i < 100; i += 1) await new Promise((resolve) => { setTimeout(resolve, 20); });
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal(box.got.length, n, JSON.stringify(names()));
}

before(async () => {
  k = await kit();
  box = await pushBox();
  for (const who of ['a', 'b', 'admin', 'boss']) assert.equal((await k.t.call(k.token[who], 'POST', '/push/subscribe', box.subscribe(who))).status, 200);
});
after(async () => { await box?.stop(); await k?.t.stop(); });
beforeEach(async () => {
  await k.rows(`UPDATE invex.transfers SET status = 'cancelled', stopped_at = now(), back_at = now() WHERE status = 'in_transit'`);
  await k.rows('DELETE FROM invex.notifications');
  id = k.saved(await k.send([[await k.product(3), 3]])).id;
  sent = (await k.rows('SELECT sent_at FROM invex.transfers WHERE id = $1', [id]))[0].sent_at.getTime();
  box.got.length = 0;
});

test('after 24 hours, then every day, to the people of both sites and the admins', async () => {
  await after_(23.9);
  assert.deepEqual([names(), await bell('a')], [[], []]);
  await after_(24.1);
  await after_(24.2);
  await after_(47);
  assert.deepEqual(names(), ['a', 'admin', 'b'], 'once, an admin too');
  assert.deepEqual(box.got.find((g) => g.name === 'b').message, { title: 'Store B: a transfer from Store A is waiting', body: 'Open Invex to receive it.', link: `/transfers/${id}`, tag: `transfer-${id}` });
  assert.equal(box.got.find((g) => g.name === 'a').message.title, 'Store A: Store B has not received your transfer yet');
  assert.deepEqual([(await bell('a')).length, (await bell('b')).length, (await bell('admin')).length, (await bell('boss')).length], [1, 1, 2, 0]);
  // Read, and there again the next day.
  await k.t.call(k.token.b, 'POST', '/notifications/read-all');
  assert.deepEqual(await bell('b'), []);
  await after_(48.2);
  assert.equal(names().length, 6);
  assert.equal((await bell('b')).length, 1);
  await runScan({ silent: true });
  assert.equal((await bell('b')).length, 1, 'the scan leaves it');
});

test('two servers at the same moment send it once', async () => {
  await Promise.all([after_(25), after_(25), after_(25)]);
  assert.equal(names().length, 3);
});

test('it stops, and leaves the bell, once it is received or cancelled', async () => {
  await after_(25);
  k.saved(await k.receive(id, (await k.details('admin', id)).items.map((i) => [i.product_id, 3])));
  await runScan({ silent: true });
  assert.deepEqual([await bell('a'), await bell('b')], [[], []]);
  box.got.length = 0;
  await after_(50);
  assert.deepEqual(names(), []);
  const two = k.saved(await k.send([[await k.product(3), 3]]));
  await k.step('admin', two.id, 'cancel', { reason: 'x' });
  await told(1);
  box.got.length = 0;
  await remind(new Date(Date.now() + 30 * HOUR));
  assert.deepEqual(names(), []);
});

const lines = async (who) => (await k.t.call(k.token[who], 'GET', '/notifications')).body.data.filter((n) => n.type === 'TRANSFER').map((n) => [n.title, n.body, n.link]);

test('the site that asked is told that its request was declined, and why', async () => {
  const p = await k.product(5);
  const one = await k.request([[p, 2]]);
  const live = await k.t.openSocket(k.token.b);
  assert.equal((await k.step('a', one.id, 'decline', { reason: 'We need it here' })).status, 200);
  await told(2);
  const link = `/transfers/${one.id}`;
  const title = 'Store B: Store A declined your request';
  assert.deepEqual([names(), await lines('a'), await lines('b'), await lines('b2')], [['admin', 'b'], [], ...Array(2).fill([[title, 'Reason: We need it here', link]])]);
  // A locked phone shows it to anyone.
  assert.deepEqual(box.got.find((g) => g.name === 'b').message, { title, body: 'Open Invex to see it.', link, tag: `transfer-${one.id}` });
  assert.ok(live.messages.some((m) => m.type === 'notification:new' && m.data[0].title === title));
  live.close?.();

  await runScan({ silent: true });
  await k.t.call(k.token.b2, 'POST', '/notifications/read-all');
  assert.deepEqual([(await lines('b')).length, (await lines('b2')).length], [1, 0], 'until it is read');
  await k.rows(`UPDATE invex.transfers SET stopped_at = now() - INTERVAL '8 days' WHERE id = $1`, [one.id]);
  await runScan({ silent: true });
  assert.deepEqual(await lines('b'), [], 'not for ever');

  // By an admin, without a reason: who did it does not have to be told.
  const two = await k.request([[p, 1]]);
  box.got.length = 0;
  await k.step('admin', two.id, 'decline');
  await told(1);
  assert.deepEqual([names(), await lines('admin'), await lines('b')], [['b'], [], [[title, 'Nothing was sent.', `/transfers/${two.id}`]]]);
});

test('nor does stock come that an admin stopped; who takes back their own request knows', async () => {
  const p = await k.product(9);
  const [mine, theirs] = [await k.request([[p, 1]]), await k.request([[p, 1]])];
  await k.step('b', mine.id, 'withdraw', { reason: 'Found some' });
  await k.step('admin', theirs.id, 'withdraw', { reason: 'Asked twice' });
  await told(1);
  assert.deepEqual(await lines('b'), [['Store B: your request to Store A was withdrawn', 'Reason: Asked twice', `/transfers/${theirs.id}`]]);
  await k.rows('DELETE FROM invex.notifications');
  await after_(25);
  assert.equal((await lines('a')).length, 1);
  await k.step('admin', id, 'cancel', { reason: 'Wrong site' });
  await runScan({ silent: true });
  assert.deepEqual([await lines('a'), await lines('b')], [[], [['Store B: the transfer from Store A was cancelled', 'Reason: Wrong site', `/transfers/${id}`]]]);
});
