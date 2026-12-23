// Not received after a day: both sites are told, once a day, until it is. The clock is a parameter. Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { kit } = require('./transferKit');
const { pushBox } = require('./pushBox');
const { shareDevice } = require('./pins');
const { remind } = require('../../backend/services/transferReminder');
const { runScan } = require('../../backend/services/notificationService');

const HOUR = 3_600_000;
let k; let box; let id; let sent;
const names = () => box.got.map((g) => g.name).sort();
const bell = async (who) => (await k.t.call(k.token[who], 'GET', '/notifications')).body.data.filter((n) => n.type === 'TRANSFER').map((n) => n.title);
const after_ = (hours) => remind(new Date(sent + hours * HOUR));

before(async () => {
  k = await kit();
  box = await pushBox();
  k.token.device = (await shareDevice(k.t, { site: k.ids.storeB })).token;
  for (const who of ['a', 'b', 'admin', 'boss', 'device']) assert.equal((await k.t.call(k.token[who], 'POST', '/push/subscribe', box.subscribe(who))).status, 200);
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
  assert.deepEqual(names(), ['a', 'admin', 'b', 'device'], 'once, an admin too');
  assert.deepEqual(box.got.find((g) => g.name === 'b').message, { title: 'Store B: a transfer from Store A is waiting', body: 'Open Invex to receive it.', link: `/transfers/${id}`, tag: `transfer-${id}` });
  assert.equal(box.got.find((g) => g.name === 'a').message.title, 'Store A: Store B has not received your transfer yet');
  assert.deepEqual([(await bell('a')).length, (await bell('b')).length, (await bell('admin')).length, (await bell('boss')).length], [1, 1, 2, 0]);
  // Read, and there again the next day.
  await k.t.call(k.token.b, 'POST', '/notifications/read-all');
  assert.deepEqual(await bell('b'), []);
  await after_(48.2);
  assert.equal(names().length, 8);
  assert.equal((await bell('b')).length, 1);
  await runScan({ silent: true });
  assert.equal((await bell('b')).length, 1, 'the scan leaves it');
});

test('two servers at the same moment send it once', async () => {
  await Promise.all([after_(25), after_(25), after_(25)]);
  assert.equal(names().length, 4);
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
  await remind(new Date(Date.now() + 30 * HOUR));
  assert.deepEqual(names(), []);
});
