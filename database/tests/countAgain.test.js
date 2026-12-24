// Pieces of a transfer come into a stock, or leave it again, after one of its sites counted: that site counts the product again, and then
// Invex has what is on the shelf. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, GOOD, ago } = require('./countKit');
const { shareDevice } = require('./pins');

let k; let A; let B;
before(async () => { k = await countKit(); A = k.ids.storeA; B = k.ids.storeB; });
after(() => k?.t.stop());

const late = (minutes) => ({ live: false, made_at: ago(minutes) });
const today = async (site) => { const r = await k.t.call(k.token.admin, 'GET', `/counts/today?location_id=${site}`); assert.equal(r.status, 200, r.text); return r.body.data.items; };
/** Is it on the list: true while it is to be counted, false when that is done, undefined when it is not there. */
const open = async (p, site) => { const item = (await today(site)).find((i) => i.product_id === p); return item && !item.done; };
const both = async (p) => [await open(p, A), await open(p, B)];
const press = async (who, id, step, body) => { const r = await k.step(who, id, step, body); assert.equal(r.status, 200, r.text); };
const sent = async (p, pieces, more) => k.saved(await k.send([[p, pieces]], more)).id;
const receive = (id, p, pieces, more) => k.receive(id, [[p, pieces]], more);
const outcome = (id, p, what) => press('admin', id, 'resolve', { items: [{ product_id: p, outcome: what }] });
const decide = async (p, action = 'approve') => { const [review] = await k.waiting(p, 'count_difference'); const r = await k.decide(review.id, { action }); assert.equal(r.status, 200, r.text); };
/** Somebody counts what is on the shelf, and an admin approves it. */
const counted = async (p, site, pieces, more) => {
  await k.count([[p, pieces]], { by: site === A ? 'a' : 'b', site, ...more });
  if ((await k.waiting(p, 'count_difference')).length) await decide(p);
};
/** Only these sites have to count it, and then Invex has what is on both shelves. */
const thenRight = async (p, sites, shelf) => {
  assert.deepEqual(await both(p), [A, B].map((site) => (sites.includes(site) ? true : undefined)));
  for (const site of sites) await counted(p, site, shelf[site]);
  for (const site of [A, B]) await k.right(p, shelf[site], site);
  assert.deepEqual([(await both(p)).includes(true), (await k.waiting(p)).map((r) => r.kind)], [false, []]);
};

/** 32 were at Site A and 12 left, but Invex got the delivery of 25 last, so it took only 7 for the transfer. Then Site A counts its 20. */
const bookedInPart = async () => {
  const p = await k.product(7);
  const r = await k.send([[p, 12]], late(50));
  assert.equal(r.record.items[0].short, 5);
  k.saved(await k.move('stock_in', [[p, 25]], late(60)));
  await counted(p, A, 20);
  await k.right(p, 20);
  return { p, id: r.record.id };
};

test('booked in part, cancelled, and back', async () => {
  const { p, id } = await bookedInPart();
  await press('admin', id, 'cancel', { reason: 'Wrong site' });
  assert.deepEqual(await both(p), [undefined, undefined]);
  await press('a2', id, 'confirm-back');
  await thenRight(p, [A], { [A]: 32, [B]: 0 });
});

test('booked in part, some received and the rest returned', async () => {
  const { p, id } = await bookedInPart();
  await receive(id, p, 4);
  await outcome(id, p, 'returned');
  await thenRight(p, [A], { [A]: 28, [B]: 4 });
});

test('booked in part, received, counted at both sites, and taken back', async () => {
  const { p, id } = await bookedInPart();
  await receive(id, p, 12);
  await counted(p, B, 12);
  await counted(p, A, 20);
  await k.right(p, 12, B);
  assert.deepEqual([(await both(p)).includes(true), await k.waiting(p)], [false, []]);
  await press('admin', id, 'reverse', { reason: 'Wrong site' });
  await thenRight(p, [A, B], { [A]: 32, [B]: 0 });
});

test('found: both sites counted meanwhile', async () => {
  const p = await k.product(50);
  const id = await sent(p, 10);
  await receive(id, p, 8);
  await counted(p, A, 40);
  await counted(p, B, 8);
  await outcome(id, p, 'lost');
  assert.deepEqual(await both(p), [undefined, undefined], 'no piece came into a stock');
  const q = await k.product(50);
  const two = await sent(q, 10);
  await receive(two, q, 8);
  await counted(q, A, 40);
  await counted(q, B, 8);
  await outcome(two, q, 'found');
  await thenRight(q, [A, B], { [A]: 40, [B]: 10 });
});

test('pieces that were used before anybody pressed Receive', async () => {
  for (const [used, status] of [[5, 'matched'], [6, 'corrected'], [12, 'waiting']]) {
    const p = await k.product(100);
    await k.move('stock_in', [[p, 60]], { by: 'b', site: B, ...late(1440) });
    const id = await sent(p, 5);
    const r = await k.count([[p, 65 - used]], { by: 'b', site: B });
    assert.equal(r.record.items[0].status, status);
    if (status === 'waiting') await decide(p);
    await receive(id, p, 5);
    await thenRight(p, [B], { [A]: 95, [B]: 65 - used });
  }
});

test('a box that is marked as sent and still stands there', async () => {
  for (const [stock, pieces] of [[100, 5], [40, 10]]) {
    const p = await k.product(stock);
    const id = await sent(p, pieces);
    await counted(p, A, stock);
    await k.right(p, stock);
    await receive(id, p, pieces);
    await thenRight(p, [A], { [A]: stock - pieces, [B]: pieces });
  }
});

test('extra pieces of which only some are those of the transfer', async () => {
  for (const by of ['b', 'admin']) {
    for (const first of ['step', 'decision']) {
      const p = await k.product(100);
      await k.move('stock_in', [[p, 25]], { by: 'b', site: B, ...late(1440) });
      const id = await sent(p, 5);
      if (by === 'admin' && first === 'step') continue; // answered at once
      const r = await k.count([[p, 33, by === 'admin' ? { of_transfer: true } : {}]], { by, site: B });
      assert.equal(r.record.items[0].status, by === 'admin' ? 'closed' : 'waiting');
      if (by === 'b' && first === 'decision') await decide(p, 'transfer');
      await receive(id, p, 5);
      if (by === 'b' && first === 'step') {
        assert.equal((await open(p, B)) ?? false, false, 'not while its count waits');
        await decide(p, 'transfer');
      }
      await thenRight(p, [B], { [A]: 95, [B]: 33 });
    }
  }
});

test('extra pieces that are just those of the transfer: nobody counts again', async () => {
  for (const first of ['step', 'decision']) {
    const p = await k.product({ L1: [60, GOOD], L2: [40, GOOD] });
    const id = await sent(p, 70);
    await k.count([[p, 70]], { by: 'b', site: B });
    if (first === 'decision') await decide(p, 'transfer');
    await receive(id, p, 70);
    if (first === 'step') await decide(p, 'transfer');
    assert.deepEqual(await both(p), [undefined, undefined]);
    await k.right(p, 70, B);
  }
});

test('more than was sent, and a count that finds the pieces of another transfer: it is still to be counted', async () => {
  for (const by of ['b', 'admin']) {
    const p = await k.product(100);
    const other = await sent(p, 4);
    await receive(await sent(p, 5), p, 7);
    assert.deepEqual(await both(p), [true, true]);
    await k.count([[p, 9, by === 'admin' ? { of_transfer: true } : {}]], { by, site: B });
    if (by === 'b') await decide(p, 'transfer');
    assert.deepEqual([await both(p), (await k.waiting(p)).map((r) => r.kind)], [[true, true], ['transfer_difference']]);
    await receive(other, p, 4);
    await thenRight(p, [A, B], { [A]: 89, [B]: 11 });
  }
});

test('a count that waits answers it while it waits', async () => {
  // Approved, it says what was on the shelf before the pieces came back, so the product is counted again.
  for (const action of ['approve', 'refuse']) {
    const { p, id } = await bookedInPart();
    await k.count([[p, 11]]);
    await press('admin', id, 'cancel', { reason: 'Wrong site' });
    await press('a2', id, 'confirm-back');
    assert.equal((await open(p, A)) ?? false, false);
    await decide(p, action);
    await thenRight(p, [A], { [A]: action === 'approve' ? 23 : 32, [B]: 0 });
  }
});

test('a receipt that comes late goes by when it was made', async () => {
  const start = async () => {
    const p = await k.product(0);
    await k.move('stock_in', [[p, 100]], late(1440));
    return [p, await sent(p, 5, late(60))];
  };
  // Counted before it, or also after it.
  const [p, id] = await start();
  await counted(p, A, 100, late(40));
  await receive(id, p, 5, late(20));
  await thenRight(p, [A], { [A]: 95, [B]: 5 });
  const [q, two] = await start();
  await counted(q, A, 100, late(40));
  await counted(q, A, 95, late(10));
  await receive(two, q, 5, late(20));
  assert.notEqual(await open(q, A), true);
  await k.right(q, 95);
  // The count is what comes last.
  const [z, three] = await start();
  await receive(three, z, 5, late(20));
  await counted(z, A, 100, late(40));
  await thenRight(z, [A], { [A]: 95, [B]: 5 });
  const [y, four] = await start();
  await receive(four, y, 5, late(20));
  await counted(y, A, 95, late(10));
  await counted(y, A, 100, late(40));
  assert.notEqual(await open(y, A), true, 'a later count stands');
});

test('counted before it was sent, or after the step: nothing to count', async () => {
  const p = await k.product(100);
  await counted(p, A, 100);
  const id = await sent(p, 5);
  await receive(id, p, 5);
  await counted(p, A, 95);
  assert.deepEqual((await both(p)).includes(true), false);
});

test('it stays on the list until somebody counts it, on any day and with no daily counts', async () => {
  const app = { ...await import('../../frontend/src/lib/counts.ts'), ...await import('../../frontend/src/lib/today.ts') };
  const ipad = await shareDevice(k.t, { name: 'Front', site: A });
  for (const daily of [0, 1]) {
    await k.rows('UPDATE invex.locations SET daily_counts = $1', [daily]);
    const { p, id } = await bookedInPart();
    await press('admin', id, 'cancel', { reason: 'Wrong site' });
    await press('a2', id, 'confirm-back');
    await k.rows('UPDATE invex.count_tasks SET day = day - 3');
    await k.rows(`UPDATE invex.count_tasks SET asked_at = asked_at - INTERVAL '3 days'`);
    await k.rows(`UPDATE invex.counts SET made_at = made_at - INTERVAL '3 days' WHERE product_id = $1`, [p]);
    for (let i = 0; i < 2; i += 1) assert.equal(await open(p, A), true);
    if (daily) assert.ok((await today(A)).some((i) => i.product_id !== p), 'what is chosen today is next to it');
    // It is on the Counts page and in Today, also from the copy on a shared iPad, and who counts sees no number, as for all of that list.
    for (const token of [k.token.a, ipad.token]) {
      const { body: stock } = await k.t.call(token, 'GET', '/sync/snapshot');
      assert.equal(stock.products.find((x) => x.id === p).on_hand, null);
      assert.equal(app.tasksOf(stock).find((t) => t.product.id === p).done, false);
      const cards = app.todayCards({ can: (what) => what === 'stock.count', shared: token === ipad.token, me: null, stock, waiting: [], transfers: null, reviews: null, expired: null });
      assert.ok(cards.some((card) => card.key === `count ${p}`));
    }
    const seen = await k.t.call(k.token.a, 'GET', `/products/${p}/stock`);
    const numbers = [...seen.text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '').matchAll(/\b(27|32)\b/g)]; // a time may hold any number
    assert.ok(seen.status === 200 && !numbers.length, seen.text);
    await counted(p, A, 32);
    await k.right(p, 32);
    assert.notEqual(await open(p, A), true);
    // Undone, it is open again.
    const [{ adjustment_id }] = (await k.counts(p)).slice(-1);
    assert.equal((await k.undo('admin', { kind: 'correction', id: adjustment_id }, 'x')).status, 200);
    assert.equal(await open(p, A), true);
  }
  await k.rows('UPDATE invex.locations SET daily_counts = 0');
});

test('somebody counts while the answer to Receive is on its way', async () => {
  const p = await k.product(30);
  k.saved(await k.move('stock_in', [[p, 20]], { by: 'b', site: B }));
  const id = await sent(p, 10);
  const { db } = k.t;
  await db.query('BEGIN');
  await db.query('SELECT 1 FROM invex.product_stock WHERE product_id = $1 AND location_id = $2 FOR UPDATE', [p, B]);
  const answer = receive(id, p, 10);
  await new Promise((r) => { setTimeout(r, 300); });
  // 20 on the shelf, the 10 of the parcel among them: 10 were used without a record.
  await db.query(`INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, status, counted_by) VALUES ($1, $2, clock_timestamp(), 20, 20, 'matched', $3)`, [B, p, k.people.b]);
  await db.query('COMMIT');
  k.saved(await answer);
  await thenRight(p, [B], { [A]: 20, [B]: 20 });
});
