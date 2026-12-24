// A count that staff took back, and the next one of that product. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, PIN, ago } = require('./countKit');
const { shareDevice, setPin } = require('./pins');

let k;
before(async () => { k = await countKit(); });
after(() => k?.t.stop());

const get = async (who, path) => { const r = await k.t.call(k.token[who] ?? who, 'GET', path); assert.equal(r.status, 200, r.text); return r.body; };
/** What an admin has in To review about a product, in short: 'counted_twice 100 of 100 after 60 of 100'. */
const told = async (product, status = 'waiting') => (await get('admin', `/reviews?limit=200&status=${status}`)).data.filter((r) => r.product_id === product && r.details.twice)
  .map(({ kind, details: d }) => `${kind} ${d.counted === undefined ? 'nothing' : `${d.counted} of ${d.expected}`} after ${d.twice.map((t) => `${t.counted} of ${t.expected}`).join(', ')}`);
/** A count by staff that they take back. */
const takeBack = async (product, counted, more) => {
  const { record } = await k.count([[product, counted]], more);
  const r = await k.undo('a', record.undo);
  assert.equal(r.status, 200, r.text);
  return record;
};
const listed = async (product, who = 'a') => (await get(who, `/counts/today?location_id=${k.ids.storeA}`)).data.items.find((i) => i.product_id === product)?.done;

test('a second count that is right is saved as right, and an admin still sees both', async () => {
  const p = await k.product(100);
  await takeBack(p, 60);
  assert.deepEqual(await told(p), []);
  const r = await k.count([[p, 100]]);
  assert.deepEqual([r.status, r.reviews, k.short(r)], ['saved', [], 'matched 100 of 100']); // the normal words
  await k.right(p, 100);
  assert.deepEqual(await told(p), ['counted_twice 100 of 100 after 60 of 100']);
  const review = (await get('admin', '/reviews?kind=counted_twice')).data.find((one) => one.product_id === p);
  assert.deepEqual([review.user_id, review.details.twice[0].counted_by, review.details.twice[0].difference], [k.people.a, 'staff-a', -40]);
  for (const at of ['made_at', 'taken_back_at']) assert.ok(Math.abs(Date.now() - new Date(review.details.twice[0][at])) < 60_000, at);
  // It stops nothing: the product can be counted, and that one is not a second count.
  assert.equal(k.short(await k.count([[p, 99]])), 'corrected 99 of 100');
  assert.equal((await told(p)).length, 1);
  assert.equal((await k.decide(review.id, { action: 'checked' })).status, 200);
  await k.right(p, 99);
});

test('a small count that was corrected, taken back and counted again is seen too', async () => {
  for (const extra of [{}, { as_used: true }]) {
    const p = await k.product(100);
    const { record } = await k.count([[p, 97, extra]]);
    assert.equal((await k.undo('a', record.undo)).status, 200);
    assert.equal(k.short(await k.count([[p, 100]], { by: 'a2' })), 'matched 100 of 100');
    assert.deepEqual(await told(p), ['counted_twice 100 of 100 after 97 of 100']);
  }
});

test('a second count that is off follows the normal rules, and its review says it', async () => {
  const p = await k.product(100);
  await takeBack(p, 60);
  assert.equal(k.short(await k.count([[p, 98]])), 'corrected 98 of 100');
  assert.deepEqual(await told(p), ['counted_twice 98 of 100 after 60 of 100']);
  const q = await k.product(100);
  await takeBack(q, 60);
  const r = await k.count([[q, 80]]);
  assert.deepEqual([r.status, r.reviews], ['review', ['count_difference']]);
  assert.deepEqual(await told(q), ['count_difference 80 of 100 after 60 of 100']);
  // Taken back as well: the third says both.
  assert.equal((await k.undo('a', r.record.undo)).status, 200);
  assert.deepEqual(await told(q), []);
  await k.count([[q, 100]]);
  assert.deepEqual(await told(q), ['counted_twice 100 of 100 after 60 of 100, 80 of 100']);
});

test('a second count that a record from before explains still says it', async () => {
  const p = await k.product(100);
  await takeBack(p, 60);
  await k.count([[p, 80]], { live: false, made_at: ago(1) });
  await k.move('stock_out', [[p, 20]], { reason: 'used', live: false, made_at: ago(5) });
  assert.equal((await k.counts(p)).find((c) => c.counted === 80).status, 'matched');
  assert.deepEqual(await told(p), ['counted_twice 80 of 80 after 60 of 100']);
});

test('late counts go by when Invex gets them', async () => {
  const p = await k.product(100);
  await takeBack(p, 60);
  // Made before the one that was taken back, on a device that was offline.
  const r = await k.count([[p, 100]], { by: 'a2', live: false, made_at: ago(3 * 1440) });
  assert.equal(k.short(r), 'matched 100 of 100');
  assert.ok(!r.reviews.includes('counted_twice'));
  assert.deepEqual(await told(p), ['counted_twice 100 of 100 after 60 of 100']);
});

test('an admin who counts, decides or takes it back has seen it', async () => {
  const p = await k.product(100);
  await takeBack(p, 60);
  await k.count([[p, 100]], { by: 'admin' });
  await k.count([[p, 100]]);
  assert.deepEqual(await told(p), []);
  const q = await k.product(100);
  const { record } = await k.count([[q, 60]]);
  assert.equal((await k.undo('admin', record.undo)).status, 200);
  await k.count([[q, 100]]);
  assert.deepEqual(await told(q), []);
  const z = await k.product(100);
  await takeBack(z, 60);
  await k.count([[z, 80]]);
  const [{ id }] = await k.waiting(z, 'count_difference');
  assert.equal((await k.decide(id, { action: 'refuse' })).status, 200);
  await k.count([[z, 100]]);
  assert.deepEqual(await told(z), []);
});

test('a product with a count that was taken back is on the list until it is counted, for staff without its number', async () => {
  const p = await k.product(100);
  await listed(p); // the list of today is made
  await k.rows('DELETE FROM invex.count_tasks WHERE product_id = $1', [p]);
  assert.equal(await listed(p), undefined);
  await takeBack(p, 60);
  assert.equal(await listed(p), false);
  const { body } = await k.t.call(k.token.a, 'GET', '/sync/snapshot');
  assert.deepEqual([body.counts.items.filter((i) => i.product_id === p), body.products.find((i) => i.id === p).on_hand], [[{ product_id: p, done: false }], null]);
  const item = async (who) => (await get(who, '/records?kind=count')).data.find((r) => r.items[0].product_id === p).items[0].quantity;
  assert.deepEqual([await item('a'), await item('admin')], [null, -40]);
  await k.count([[p, 100]]);
  assert.equal(await listed(p), undefined);
  // One that is on the list already, and was done by another count.
  const q = await k.product(100);
  await k.rows(`INSERT INTO invex.count_tasks (location_id, day, product_id) VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2)`, [k.ids.storeA, q]);
  await k.count([[q, 100]]);
  assert.equal(await listed(q), true);
  await takeBack(q, 60);
  assert.equal(await listed(q), false);
  await k.count([[q, 100]]);
  assert.equal(await listed(q), true);
});

test('a large difference that was taken back and not counted again comes to To review by itself, once', async () => {
  const [p, small] = [await k.product(100), await k.product(100)];
  await takeBack(p, 60);
  await takeBack(small, 97);
  const ago_ = (days) => k.rows(`UPDATE invex.counts SET taken_back_at = ((now() AT TIME ZONE 'Asia/Manila')::date - $2::int + TIME '23:59') AT TIME ZONE 'Asia/Manila' WHERE product_id = ANY($1)`, [[p, small], days]);
  await ago_(1);
  assert.deepEqual(await told(p), []);
  await ago_(2);
  const before = (await get('a', '/reviews/count')).data.waiting;
  await Promise.all([1, 2, 3].map(() => get('admin', '/reviews/count'))); // at the same moment
  assert.deepEqual([await told(p), await told(small)], [['counted_twice nothing after 60 of 100'], []]);
  assert.equal((await get('a', '/reviews/count')).data.waiting, before);
  const [{ id }] = await k.waiting(p, 'counted_twice');
  assert.equal((await k.decide(id, { action: 'checked' })).status, 200);
  assert.deepEqual(await told(p), []);
  assert.equal(await listed(p), undefined);
});

test('however often it is taken back, all of them are told until an admin has seen them', async () => {
  // [counted, small]: small ones are corrected at once.
  for (const live of [true, false]) {
    for (const rounds of [[60, 98], [98, 60], [98, 97], [60, 98, 70], [97, 60, 98], [98, 97, 96], [100, 60], [60, 100, 98]]) {
      const p = await k.product(100);
      const more = () => (live ? {} : { live, made_at: ago(1) });
      const before = [];
      for (const counted of rounds) {
        const { record } = await k.count([[p, counted]], more());
        // One that is right leaves nothing to take back.
        if (counted === 100) { assert.equal(record.undo, null); continue; }
        assert.equal((await k.undo('a', record.undo)).status, 200);
        before.push(`${counted} of 100`);
        assert.equal(await listed(p), false);
      }
      await k.count([[p, 100]], { ...more(), by: 'a2' });
      const all = `counted_twice 100 of 100 after ${before.join(', ')}`;
      assert.equal((await told(p)).filter((one) => one === all).length, 1, String(rounds)); // those of the counts in between stay, too
      await k.right(p, 100);
      // The next one says nothing new, and once an admin has checked it, neither does another that is taken back.
      await k.count([[p, 100]], more());
      assert.equal((await told(p)).filter((one) => one === all).length, 1);
      for (const { id } of await k.waiting(p, 'counted_twice')) assert.equal((await k.decide(id, { action: 'checked' })).status, 200);
      await takeBack(p, 70, more());
      await k.count([[p, 100]], more());
      assert.deepEqual(await told(p), ['counted_twice 100 of 100 after 70 of 100']);
    }
  }
});

test('staff and a shared iPad never see that review, and count and take back as usual', async () => {
  for (const who of ['a', 'a2']) await setPin(k.t, k.people[who], PIN);
  const ipad = await shareDevice(k.t);
  const p = await k.product(100);
  const first = await k.count([[p, 60]], { on: ipad });
  const { kind, id } = first.record.undo;
  const undone = await k.t.call(ipad.token, 'POST', `/records/${kind}/${id}/undo`, { who: await ipad.who(k.people.a, `undo:${kind}:${id}`, PIN, [null]) });
  assert.equal(undone.status, 200, undone.text);
  const second = await k.count([[p, 80]], { on: ipad, by: 'a2' });
  assert.deepEqual(second.reviews, ['count_difference']);
  const third = await k.product(100);
  await takeBack(third, 60);
  const r = await k.count([[third, 100]], { on: ipad });
  assert.deepEqual([r.status, r.reviews], ['saved', []]);
  assert.deepEqual([await told(p), await told(third)], [['count_difference 80 of 100 after 60 of 100'], ['counted_twice 100 of 100 after 60 of 100']]);
  for (const who of [ipad.token, 'a', 'a2']) {
    for (const query of ['', '?kind=counted_twice', '?status=waiting&limit=200']) {
      const { data, total } = await get(who, `/reviews${query}`);
      assert.ok(data.every((one) => one.kind !== 'counted_twice' && !('twice' in (one.details ?? {}))), query);
      if (query === '?kind=counted_twice') assert.equal(total, 0);
    }
    assert.equal((await get(who, '/reviews/count')).data.waiting, (await get(who, '/reviews?status=waiting')).total);
  }
});
