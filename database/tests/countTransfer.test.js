// A count that finds pieces of a transfer before anybody pressed its step. However it goes, they are in the stock once. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, PIN, ago } = require('./countKit');
const { shareDevice, setPin } = require('./pins');

let k, A, B;
before(async () => { k = await countKit(); A = k.ids.storeA; B = k.ids.storeB; });
after(() => k?.t.stop());

/** 100 at Site A, 50 at Site B, for a day already. */
const both = async () => {
  const p = await k.product(100);
  await k.move('stock_in', [[p, 50]], { by: 'b', site: B, live: false, made_at: ago(1440) });
  return p;
};
const sent = async (p, pieces, more) => k.saved(await k.send([[p, pieces]], more)).id;
const one = async (p) => { const [review, ...none] = await k.waiting(p, 'count_difference'); assert.deepEqual(none, []); return review; };
const named = (review) => review.details.transfers.map((t) => [t.id, t.pieces]);
const last = async (p, site) => { const c = (await k.counts(p, site)).at(-1); return `${c.status} ${c.counted} of ${c.expected}`; };
const decide = async (review, action, who) => { const r = await k.decide(review.id, { action }, who); assert.equal(r.status, 200, r.text); return r.body; };
const press = async (who, id, step, body) => { const r = await k.step(who, id, step, body); assert.equal(r.status, 200, r.text); };

// What can be open, where its pieces stand when somebody counts, and the step that puts them in the stock there.
const cases = () => ({
  'on its way': { site: B, by: 'b', open: async (p) => sent(p, 5), found: 5, step: async (id, p) => k.saved(await k.receive(id, [[p, 5]], { by: 'b2' })) },
  'cancelled and back on the shelf': {
    site: A, by: 'a', found: 4, step: (id) => press('a2', id, 'confirm-back'),
    open: async (p) => { const id = await sent(p, 4); await press('admin', id, 'cancel', { reason: 'Wrong site' }); return id; },
  },
  'missing and found': {
    site: B, by: 'b', found: 2, step: (id, p) => press('admin', id, 'resolve', { items: [{ product_id: p, outcome: 'found' }] }),
    open: async (p) => { const id = await sent(p, 10); await k.receive(id, [[p, 8]]); return id; },
  },
  'missing and never sent': {
    site: A, by: 'a', found: 2, step: (id, p) => press('admin', id, 'resolve', { items: [{ product_id: p, outcome: 'returned' }] }),
    open: async (p) => { const id = await sent(p, 10); await k.receive(id, [[p, 8]]); return id; },
  },
});

test('its pieces are in the stock once, whatever is pressed first', async () => {
  for (const [what, { site, by, open, found, step }] of Object.entries(cases())) {
    for (const first of ['step', 'decision']) {
      const p = await both();
      const id = await open(p);
      const was = await k.stock(p, site);
      const r = await k.count([[p, was + found]], { by, site });
      assert.deepEqual([r.status, r.reviews, r.record.items[0].status], ['review', ['count_difference'], 'waiting'], what);
      assert.ok(!('transfers' in r.record.items[0]));
      await k.right(p, was, site);
      const review = await one(p);
      assert.deepEqual(named(review), [[id, found]], what);
      if (first === 'step') await step(id, p);
      const { data } = await decide(review, 'transfer');
      assert.equal(data.status, 'checked');
      if (first === 'decision') { await k.right(p, was, site); await step(id, p); }
      await k.right(p, was + found, site);
      await k.whole(p, 50);
      assert.equal(await last(p, site), `closed ${was + found} of ${was}`);
      // Counted again it is right, and nothing is open.
      assert.equal(k.short(await k.count([[p, was + found]], { by, site })), `matched ${was + found} of ${was + found}`);
      assert.deepEqual(await k.waiting(p), []);
    }
  }
});

test('pieces that are really extra are added, before or after the step', async () => {
  for (const first of ['step', 'decision']) {
    for (const extra of [1, 30]) {
      const p = await both();
      const id = await sent(p, 5);
      await k.count([[p, 50 + extra]], { by: 'b', site: B });
      const review = await one(p);
      if (first === 'step') k.saved(await k.receive(id, [[p, 5]]));
      await decide(review, 'approve');
      if (first === 'decision') k.saved(await k.receive(id, [[p, 5]]));
      await k.right(p, 55 + extra, B);
      assert.deepEqual(await k.waiting(p), []);
    }
  }
});

test('fewer or as many as expected, or a transfer that has nothing to come here, changes nothing', async () => {
  const p = await both();
  await sent(p, 5);
  assert.equal(k.short(await k.count([[p, 50]], { by: 'b', site: B })), 'matched 50 of 50');
  assert.equal(k.short(await k.count([[p, 48]], { by: 'b', site: B })), 'corrected 48 of 50');
  assert.equal(k.short(await k.count([[p, 97]])), 'corrected 97 of 95'); // where it was sent from
  const q = await both();
  const r = await k.t.call(k.token.b, 'POST', '/transfers/request', { from_location_id: A, to_location_id: B, items: [{ product_id: q, quantity: 5 }] });
  assert.equal(r.status, 201, r.text);
  assert.equal(k.short(await k.count([[q, 52]], { by: 'b', site: B })), 'corrected 52 of 50');
});

test('a count that comes late goes by what was open when it was made', async () => {
  const p = await both();
  const id = await sent(p, 5, { live: false, made_at: ago(60) });
  await k.receive(id, [[p, 5]], { live: false, made_at: ago(20) });
  // Made after it was received: nothing was open.
  assert.equal(k.short(await k.count([[p, 57]], { by: 'b', site: B, live: false, made_at: ago(10) })), 'corrected 57 of 55');
  const q = await both();
  const two = await sent(q, 5, { live: false, made_at: ago(60) });
  await k.receive(two, [[q, 5]], { live: false, made_at: ago(20) });
  // Made while the parcel stood there.
  assert.equal(k.short(await k.count([[q, 55]], { by: 'b', site: B, live: false, made_at: ago(30) })), 'waiting 55 of 50');
  await decide(await one(q), 'transfer');
  await k.right(q, 55, B);
  // Also when it was taken back since.
  const z = await both();
  const three = await sent(z, 5, { live: false, made_at: ago(60) });
  await k.receive(three, [[z, 5]], { live: false, made_at: ago(20) });
  await press('admin', three, 'reverse', { reason: 'Wrong product' });
  await k.count([[z, 55]], { by: 'b', site: B, live: false, made_at: ago(30) });
  assert.deepEqual(named(await one(z)), [[three, 5]]);
  await decide(await one(z), 'transfer');
  await k.right(z, 50, B);
});

test('a receipt or a sending from before a count, that arrives after it', async () => {
  // Received before the count: that explains it.
  const p = await both();
  const id = await sent(p, 5, { live: false, made_at: ago(60) });
  await k.count([[p, 55]], { by: 'b', site: B, live: false, made_at: ago(10) });
  assert.equal(await last(p, B), 'waiting 55 of 50');
  await k.receive(id, [[p, 5]], { live: false, made_at: ago(20) });
  assert.equal(await last(p, B), 'matched 55 of 55');
  assert.deepEqual(await k.waiting(p), []);
  await k.right(p, 55, B);
  // Nobody knew yet that it was sent: what the count corrected is taken back until an admin says what it was.
  for (const action of ['transfer', 'approve']) {
    for (const by of ['b', 'admin']) {
      const q = await both();
      assert.equal(k.short(await k.count([[q, 55]], { by, site: B, live: false, made_at: ago(10) })), 'corrected 55 of 50');
      const two = k.saved(await k.send([[q, 5]], { live: false, made_at: ago(60) })).id;
      const review = await one(q);
      assert.deepEqual([named(review), await last(q, B)], [[[two, 5]], 'waiting 55 of 50']);
      await k.right(q, 50, B);
      await decide(review, action);
      await k.right(q, action === 'approve' ? 55 : 50, B);
      k.saved(await k.receive(two, [[q, 5]]));
      await k.right(q, action === 'approve' ? 60 : 55, B);
    }
  }
  // A count that waited already names it now, and one that an admin approved without knowing it waits again.
  const z = await both();
  await k.count([[z, 80]], { by: 'b', site: B, live: false, made_at: ago(10) });
  const three = k.saved(await k.send([[z, 30]], { live: false, made_at: ago(60) })).id;
  assert.deepEqual(named(await one(z)), [[three, 30]]);
  const y = await both();
  await k.count([[y, 80]], { by: 'b', site: B, live: false, made_at: ago(10) });
  await decide(await one(y), 'approve');
  const four = k.saved(await k.send([[y, 30]], { live: false, made_at: ago(60) })).id;
  assert.deepEqual([named(await one(y)), await k.stock(y, B)], [[[four, 30]], 50]);
});

test('a late record from before a count that was right then makes it ask', async () => {
  const p = await both();
  const id = await sent(p, 5, { live: false, made_at: ago(60) });
  // 5 were used and are not recorded yet, 5 of the parcel are counted.
  assert.equal(k.short(await k.count([[p, 50]], { by: 'b', site: B, live: false, made_at: ago(30) })), 'matched 50 of 50');
  await k.count([[p, 49]], { by: 'b', site: B, live: false, made_at: ago(20) });
  const out = await k.move('stock_out', [[p, 5]], { by: 'b', site: B, reason: 'used', live: false, made_at: ago(40) });
  assert.equal(out.status, 'review', JSON.stringify(out));
  assert.equal(await k.stock(p, B), 45);
  // Only the last count is asked about.
  assert.deepEqual((await k.counts(p, B)).map((c) => `${c.status} ${c.counted} of ${c.expected}`), ['closed 50 of 45', 'waiting 49 of 45']);
  assert.deepEqual(named(await one(p)), [[id, 5]]);
  await decide(await one(p), 'transfer');
  k.saved(await k.receive(id, [[p, 5]]));
  await k.right(p, 50, B);
  // An earlier one waits already.
  const q = await both();
  const two = await sent(q, 5, { live: false, made_at: ago(60) });
  await k.count([[q, 50]], { by: 'b', site: B, live: false, made_at: ago(10) });
  await k.count([[q, 55]], { by: 'b', site: B, live: false, made_at: ago(30) });
  await k.move('stock_out', [[q, 5]], { by: 'b', site: B, reason: 'used', live: false, made_at: ago(40) });
  assert.deepEqual((await k.counts(q, B)).map((c) => `${c.status} ${c.counted} of ${c.expected}`), ['closed 55 of 45', 'waiting 50 of 45']);
  await decide(await one(q), 'transfer');
  k.saved(await k.receive(two, [[q, 5]]));
  await k.right(q, 50, B);
});

test('pieces that a count added and that are used since stay, and an admin is told of the transfer', async () => {
  const p = await both();
  await k.count([[p, 55]], { by: 'b', site: B, live: false, made_at: ago(30) });
  k.saved(await k.move('stock_out', [[p, 53]], { by: 'b', site: B, reason: 'used' }));
  const send = await k.send([[p, 5]], { live: false, made_at: ago(60) });
  assert.equal(send.record.items[0].quantity, 5);
  await k.right(p, 2, B);
  assert.equal(await last(p, B), 'corrected 55 of 50');
  const [changed, ...none] = await k.waiting(p, 'count_changed');
  assert.deepEqual([named(changed), none], [[[send.record.id, 5]], []]);
  // Counted again once it is received, it is right.
  k.saved(await k.receive(send.record.id, [[p, 5]]));
  assert.equal(k.short(await k.count([[p, 2]], { by: 'b', site: B, live: false, made_at: ago(0) })), 'waiting 2 of 7');
});

test('an admin who counts is asked first, as at a stock in', async () => {
  const p = await both();
  const id = await sent(p, 5);
  const count = (extra, more) => k.count([[p, 55, extra]], { by: 'admin', site: B, ...more });
  const stop = k.refused(await count(), 'TRANSFER_ON_WAY', { item: 0, product_id: p });
  assert.deepEqual(stop.transfers.map((t) => [t.id, t.from.name, Object.keys(t).sort()]), [[id, stop.transfers[0].from.name, ['from', 'id', 'sent_at', 'to']]]); // never how many
  assert.deepEqual([(await k.counts(p, B)).length, await k.stock(p, B)], [0, 50]);
  k.refused(await count({ of_transfer: 'yes' }), 'INVALID_RECORD');
  assert.equal(k.short(await count({ of_transfer: true })), 'closed 55 of 50');
  assert.deepEqual([await k.stock(p, B), await k.waiting(p)], [50, []]);
  k.saved(await k.receive(id, [[p, 5]]));
  await k.right(p, 55, B);
  const q = await both();
  const two = await sent(q, 5);
  assert.equal(k.short(await k.count([[q, 52, { of_transfer: false }]], { by: 'admin', site: B })), 'corrected 52 of 50');
  k.saved(await k.receive(two, [[q, 5]]));
  await k.right(q, 57, B);
  // Offline there is nobody to ask: it waits. What staff say about it does not count.
  const z = await both();
  await sent(z, 5);
  assert.equal(k.short(await k.count([[z, 55]], { by: 'admin', site: B, live: false, made_at: new Date().toISOString() })), 'waiting 55 of 50');
  const y = await both();
  await sent(y, 5);
  assert.equal(k.short(await k.count([[y, 55, { of_transfer: false }]], { by: 'b', site: B })), 'waiting 55 of 50');
});

test('staff and a shared iPad hear nothing of the pieces', async () => {
  for (const who of ['b', 'admin']) await setPin(k.t, k.people[who], PIN);
  const ipad = await shareDevice(k.t, { name: 'Back', site: B });
  const p = await both();
  await sent(p, 7);
  const r = await k.count([[p, 53]], { by: 'b', site: B, on: ipad });
  assert.equal(r.status, 'review');
  assert.ok(!/transfer|\b7\b/.test(JSON.stringify(r).replace(/"id":"[^"]+"/g, '')), JSON.stringify(r));
  for (const who of [k.token.b, ipad.token]) {
    const { body } = await k.t.call(who, 'GET', '/reviews?status=waiting&limit=200');
    const mine = body.data.find((one_) => one_.product_id === p);
    assert.ok(mine && !('transfers' in mine.details), JSON.stringify(mine));
  }
  // An admin on that iPad is asked too.
  const q = await both();
  await sent(q, 5);
  k.refused(await k.count([[q, 55]], { by: 'admin', site: B, on: ipad }), 'TRANSFER_ON_WAY');
  assert.equal(k.short(await k.count([[q, 55, { of_transfer: true }]], { by: 'admin', site: B, on: ipad })), 'closed 55 of 50');
});

test('the third answer is only for a count that names a transfer, and only once', async () => {
  const p = await both();
  await k.count([[p, 90]], { by: 'b', site: B });
  const review = await one(p);
  k.no(await k.decide(review.id, { action: 'transfer' }), 400, 'INVALID_ACTION');
  await decide(review, 'refuse');
  const q = await both();
  await sent(q, 5);
  const { record } = await k.count([[q, 55]], { by: 'b', site: B });
  const two = await one(q);
  await decide(two, 'transfer');
  k.no(await k.decide(two.id, { action: 'approve' }), 409, 'ALREADY_DECIDED');
  for (const who of ['b', 'admin']) k.no(await k.undo(who, record.undo), 409, 'ALREADY_DECIDED');
  await k.right(q, 50, B);
});

test('a transfer is not taken back while a count of its pieces waits', async () => {
  const p = await both();
  const id = await sent(p, 20);
  k.saved(await k.receive(id, [[p, 20]]));
  await k.count([[p, 40]], { by: 'b', site: B });
  const { message } = k.no(await k.step('admin', id, 'reverse', { reason: 'Wrong site' }), 409, 'COUNT_WAITING');
  assert.match(message, /^A count of MOVE\d+ at .+ waits for an admin\. Decide that one first\.$/);
  await decide(await one(p), 'approve');
  await press('admin', id, 'reverse', { reason: 'Wrong site' });
  await k.whole(p, 50 - 30);
});

test('the first pieces ever of a product at a site, and a count of them, at the same moment', async () => {
  for (let i = 0; i < 25; i += 1) {
    const p = await k.product(100);
    const id = i % 2 ? await sent(p, 3, { live: false, made_at: ago(30) }) : null;
    assert.deepEqual(await k.rows('SELECT 1 FROM invex.product_stock WHERE product_id = $1 AND location_id = $2 AND quantity > 0', [p, B]), []);
    if (i % 3) await k.rows('DELETE FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [p, B]);
    await Promise.all([
      id ? k.receive(id, [[p, 3]], { live: false, made_at: ago(20) }) : k.move('stock_in', [[p, 3]], { by: 'b', site: B, live: false, made_at: ago(20) }),
      k.count([[p, 3]], { by: i % 4 < 2 ? 'b2' : 'admin', site: B, live: false, made_at: ago(10) }),
    ]);
    for (const review of await k.waiting(p, 'count_difference')) await decide(review, 'approve');
    await k.right(p, 3, B);
  }
});
