// Counts and records that arrive late: the stock stays what was counted, whatever order they come in. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, GOOD, LATER, SOON, ago } = require('./countKit');

let k;
before(async () => { k = await countKit(); });
after(() => k?.t.stop());

/** A product whose stock is `pieces` since an hour ago. */
const old = (lots, extra) => k.product(lots, extra);
const later = (made_at) => ({ live: false, made_at });
const changed = async (p) => (await k.waiting(p, 'count_changed')).map((r) => ({ was: r.details.was, now: { expected: r.details.expected, difference: r.details.difference } }));
/** Every correction of a product that stands, and the count says the same. */
const standing = async (p) => {
  const [{ n }] = await k.rows(`SELECT COALESCE(sum(quantity_change), 0)::int AS n FROM invex.stock_movements WHERE product_id = $1 AND reason_code_id = (SELECT id FROM invex.reason_codes WHERE code = 'COUNT')`, [p]);
  return n;
};

test('a count made earlier is compared with the stock of that moment, not of its arrival', async () => {
  const p = await old({ L1: [20, GOOD] });
  k.saved(await k.move('stock_out', [[p, 6]], { reason: 'used', by: 'a2', ...later(ago(10)) }));
  // Counted 20 minutes ago, when there were 20.
  assert.equal(k.short(await k.count([[p, 19]], later(ago(20)))), 'corrected 19 of 20');
  await k.right(p, 13);
  // And one after the use.
  assert.equal(k.short(await k.count([[p, 13]], later(ago(5)))), 'matched 13 of 13');
  assert.deepEqual(await changed(p), []);
});

test('pieces used before the count, sent after it, are not taken off twice', async () => {
  const p = await old({ L1: [20, GOOD] });
  assert.equal(k.short(await k.count([[p, 18]], later(ago(10)))), 'corrected 18 of 20');
  const r = await k.move('stock_out', [[p, 2]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  assert.deepEqual([r.status, r.reviews, r.record.items[0].on_hand], ['review', ['count_changed'], 18]);
  await k.right(p, 18);
  assert.deepEqual(await changed(p), [{ was: { expected: 20, difference: -2 }, now: { expected: 18, difference: 0 } }]);
  assert.deepEqual((await k.counts(p)).map((c) => [c.status, c.stock, c.adjustment_id]), [['matched', 18, null]]);
  assert.equal(await standing(p), 0);
  // One more: now there were more than Invex knew of. Still one thing to look at.
  await k.move('stock_out', [[p, 1]], { reason: 'used', by: 'a2', ...later(ago(30)) });
  await k.right(p, 18);
  assert.deepEqual(await changed(p), [{ was: { expected: 20, difference: -2 }, now: { expected: 17, difference: 1 } }]);
  assert.equal(await standing(p), 1);
  assert.deepEqual((await k.counts(p)).map((c) => c.status), ['corrected']);
  const [review] = await k.waiting(p, 'count_changed');
  assert.equal((await k.decide(review.id, { action: 'approve' })).body.code, 'INVALID_ACTION');
  assert.equal((await k.decide(review.id, { action: 'checked' })).status, 200);
});

test('a delivery from before the count, sent after it, does not come on top of it', async () => {
  const p = await old({ L1: [20, GOOD] });
  assert.equal(k.short(await k.count([[p, 24]], { by: 'admin', ...later(ago(10)) })), 'corrected 24 of 20');
  assert.deepEqual(await k.lots(p), [`20 L1 ${GOOD}`, '4 No date null']);
  await k.move('stock_in', [[p, 4, { lot: 'L2', expiry: LATER }]], { by: 'a2', ...later(ago(20)) });
  await k.right(p, 24);
  assert.deepEqual(await k.lots(p), [`20 L1 ${GOOD}`, `4 L2 ${LATER}`], 'the pieces have their date now');
  assert.deepEqual((await k.counts(p)).map((c) => c.status), ['matched']);
});

test('used pieces of a count: the order is replaced too', async () => {
  const p = await old({ L1: [20, GOOD] });
  const first = await k.count([[p, 17, { as_used: true }]], { by: 'admin', ...later(ago(10)) });
  await k.move('stock_out', [[p, 1]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  await k.right(p, 17);
  const [count] = await k.counts(p);
  assert.deepEqual([count.expected, count.difference, String(count.order_id) !== first.record.undo.id], [19, -2, true]);
  assert.equal((await k.undo('admin', first.record.undo)).body.code, 'ALREADY_UNDONE');
  assert.equal((await k.undo('admin', { kind: 'stock_out', id: count.order_id })).status, 200);
  await k.right(p, 19);
});

test('what does not touch the stock before the count changes nothing', async () => {
  const p = await old({ L1: [20, GOOD] });
  const r = await k.count([[p, 18]], later(ago(10)));
  await k.move('stock_out', [[p, 3]], { reason: 'used', ...later(ago(5)) }); // after the count
  await k.right(p, 15);
  assert.deepEqual(await changed(p), []);
  const [count] = await k.counts(p);
  assert.equal(String(count.adjustment_id), r.record.undo.id);
  // Another product, another site: nothing.
  const q = await old({ L1: [20, GOOD] });
  await k.move('stock_out', [[q, 3]], { reason: 'used', ...later(ago(20)) });
  assert.equal((await k.counts(p))[0].id, count.id);
  await k.right(p, 15);
});

test('of several counts only the first one after the record changes', async () => {
  const p = await old({ L1: [30, GOOD] });
  await k.count([[p, 28]], later(ago(30)));
  await k.count([[p, 26]], later(ago(20)));
  await k.count([[p, 27]], later(ago(10)));
  await k.right(p, 27);
  await k.move('stock_out', [[p, 2]], { reason: 'used', by: 'a2', ...later(ago(40)) });
  await k.right(p, 27);
  assert.deepEqual((await k.counts(p)).map((c) => [c.stock, c.difference]), [[28, 0], [28, -2], [26, 1]]);
  assert.equal((await changed(p)).length, 1);
  // Between the first and the second.
  await k.move('stock_out', [[p, 1]], { reason: 'used', by: 'a2', ...later(ago(25)) });
  await k.right(p, 27);
  assert.deepEqual((await k.counts(p)).map((c) => [c.stock, c.difference]), [[28, 0], [27, -1], [26, 1]]);
});

test('a count from before another count changes that one, not the stock', async () => {
  const p = await old({ L1: [20, GOOD] });
  assert.equal(k.short(await k.count([[p, 18]], later(ago(10)))), 'corrected 18 of 20');
  const r = await k.count([[p, 19]], { by: 'a2', ...later(ago(20)) });
  assert.equal(k.short(r), 'corrected 19 of 20');
  await k.right(p, 18);
  assert.deepEqual((await k.counts(p)).map((c) => [c.counted, c.difference]), [[19, -1], [18, -1]]);
});

test('a record that needs the pieces a count took off finds them', async () => {
  const p = await old({ L1: [5, GOOD] });
  await k.count([[p, 0]], { by: 'admin', ...later(ago(10)) });
  const r = await k.move('stock_out', [[p, 5]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  assert.deepEqual([r.record.items[0].short, r.reviews], [0, ['count_changed']]);
  await k.right(p, 0);
  assert.deepEqual((await k.counts(p)).map((c) => [c.expected, c.status]), [[0, 'matched']]);
  // More than there was: the difference is asked about, and the count answers that.
  const q = await old({ L1: [5, GOOD] });
  await k.count([[q, 4]], { by: 'admin', ...later(ago(10)) });
  const more = await k.move('stock_out', [[q, 7]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  assert.equal(more.record.items[0].short, 2);
  await k.right(q, 4);
  assert.deepEqual(await k.waiting(q, 'short'), []);
});

test('a count that waits hears of them too', async () => {
  const p = await old({ L1: [40, GOOD] });
  await k.count([[p, 30]], later(ago(10)));
  await k.move('stock_out', [[p, 3]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  const [review] = await k.waiting(p, 'count_difference');
  assert.deepEqual([review.quantity, review.details.expected, review.details.difference], [7, 37, -7]);
  await k.right(p, 37);
  await k.move('stock_out', [[p, 7]], { reason: 'used', by: 'a2', ...later(ago(21)) });
  assert.deepEqual(await k.waiting(p, 'count_difference'), []);
  const [{ status, decision_note }] = await k.rows('SELECT status, decision_note FROM invex.stock_reviews WHERE id = $1', [review.id]);
  assert.deepEqual([status, decision_note, (await k.counts(p))[0].status], ['checked', 'Records from before this count explain the difference.', 'matched']);
  await k.right(p, 30);
  // Approved: from then on it is a count like any other.
  const q = await old({ L1: [40, GOOD] });
  await k.count([[q, 30]], later(ago(10)));
  k.saved(await k.move('stock_out', [[q, 4]], { reason: 'used' }));
  assert.equal((await k.decide((await k.waiting(q))[0].id, { action: 'approve' })).status, 200);
  await k.right(q, 26);
  await k.move('stock_out', [[q, 6]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  await k.right(q, 26);
  assert.deepEqual((await k.counts(q)).map((c) => [c.status, c.difference]), [['approved', -4]]);
});

test('approving an older count leaves what was counted after it', async () => {
  const p = await old({ L1: [40, GOOD] });
  await k.count([[p, 39]], later(ago(10)));
  await k.count([[p, 20]], { by: 'a2', ...later(ago(20)) }); // arrives second, was first
  const [review] = await k.waiting(p, 'count_difference');
  assert.equal((await k.decide(review.id, { action: 'approve' })).status, 200);
  await k.right(p, 39);
  assert.deepEqual((await k.counts(p)).map((c) => [c.difference, c.status]), [[-20, 'approved'], [19, 'corrected']]);
});

test('pieces reported damaged before the count, sent after it', async () => {
  const p = await old({ L1: [20, GOOD] });
  await k.count([[p, 18]], later(ago(10)));
  await k.move('stock_out', [[p, 2]], { reason: 'damaged', by: 'a2', ...later(ago(20)) });
  await k.right(p, 20); // the two are the reported ones, and still in stock until an admin approves
  assert.deepEqual((await k.counts(p)).map((c) => [c.expected, c.reported, c.difference]), [[18, 2, 0]]);
  assert.equal((await k.decide((await k.waiting(p, 'write_off'))[0].id, { action: 'approve' })).status, 200);
  await k.right(p, 18);
  // A count made before an approval, arriving after it.
  const q = await old({ L1: [20, GOOD] });
  await k.move('stock_out', [[q, 2]], { reason: 'damaged', ...later(ago(20)) });
  await k.decide((await k.waiting(q, 'write_off'))[0].id, { action: 'approve' });
  assert.equal(k.short(await k.count([[q, 18]], later(ago(10)))), 'matched 18 of 18');
  await k.right(q, 18);
});

test('undoing a record from before a count keeps the count, and undoing the count gives the rest back', async () => {
  const p = await old({ L1: [20, GOOD] });
  const used = k.saved(await k.move('stock_out', [[p, 5]], { reason: 'used', ...later(ago(20)) }));
  assert.equal(k.short(await k.count([[p, 15]], later(ago(10)))), 'matched 15 of 15');
  assert.equal((await k.undo('admin', used.undo, 'wrong')).status, 200);
  await k.right(p, 15);
  assert.deepEqual((await k.counts(p)).map((c) => [c.expected, c.status]), [[20, 'corrected']]);
  assert.equal((await changed(p)).length, 1);
  const [{ adjustment_id: id }] = await k.counts(p);
  assert.equal((await k.undo('admin', { kind: 'correction', id }, 'wrong')).status, 200);
  await k.right(p, 20);
  // A delivery that was a mistake: its pieces were found missing already.
  const q = await old({ L1: [20, GOOD] });
  const came = k.saved(await k.move('stock_in', [[q, 5, { lot: 'L2', expiry: LATER }]], later(ago(20))));
  await k.count([[q, 20]], { by: 'admin', ...later(ago(10)) });
  assert.equal((await k.undo('admin', came.undo, 'wrong')).status, 200);
  await k.right(q, 20);
  assert.deepEqual(await k.lots(q), [`20 L1 ${GOOD}`]);
});

test('labels: a box that a count emptied can still be used up by an earlier record', async () => {
  const p = await old({ L1: [10, GOOD] });
  const [box] = await k.boxes(p, 10, 'L1');
  await k.count([[p, 6]], { by: 'admin', ...later(ago(10)) });
  assert.equal(await k.left(box), 'in_stock 6');
  await k.move('stock_out', [[p, 4, { label_code: box.code }]], { reason: 'used', by: 'a2', ...later(ago(20)) });
  await k.right(p, 6);
  assert.equal(await k.left(box), 'in_stock 6');
  assert.deepEqual((await k.counts(p)).map((c) => c.status), ['matched']);
});

test('a held record that an admin applies later is from its own moment too', async () => {
  const p = await old({ L1: [20, GOOD] });
  await k.rows('UPDATE invex.products SET track_expiry = TRUE WHERE id = $1', [p]);
  const held = await k.move('stock_in', [[p, 3]], { by: 'a2', ...later(ago(20)) }); // no date: waits
  assert.equal(held.status, 'held');
  assert.equal(k.short(await k.count([[p, 23]], { by: 'admin', ...later(ago(10)) })), 'corrected 23 of 20');
  const [review] = await k.reviews(held);
  const applied = await k.decide(review.id, { action: 'apply', items: [{ item: 0, expiry: LATER }] });
  assert.equal(applied.status, 200, applied.text);
  assert.deepEqual(applied.body.result.reviews, ['count_changed']);
  await k.right(p, 23);
  assert.deepEqual((await k.counts(p)).map((c) => c.status), ['matched']);
});

test('transfers that arrive late: sent before the count, received before it', async () => {
  const { storeA, storeB } = k.ids;
  const p = await old({ L1: [20, GOOD] });
  await k.count([[p, 15]], { by: 'admin', ...later(ago(10)) });
  const sent = (await k.send([[p, 5]], { by: 'a2', ...later(ago(20)) })).record;
  await k.right(p, 15);
  assert.deepEqual((await k.counts(p)).map((c) => c.status), ['matched']);
  // At the other site the box was opened and counted before the receipt reached Invex.
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 0) ON CONFLICT DO NOTHING', [p, storeB]);
  assert.equal(k.short(await k.count([[p, 5]], { by: 'admin', site: storeB, ...later(ago(5)) })), 'corrected 5 of 0');
  const got = await k.receive(sent.id, [[p, 5]], later(ago(8)));
  assert.ok(['saved', 'review'].includes(got.status), JSON.stringify(got));
  await k.right(p, 5, storeB);
  await k.right(p, 15, storeA);
  assert.deepEqual((await k.counts(p, storeB)).map((c) => c.status), ['matched']);
});

test('a count of a product that was deleted since is kept, and an admin can still save it', async () => {
  const p = await k.product(0);
  await k.rows('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [p]);
  const r = await k.count([[p, 4]], { live: false });
  assert.deepEqual([r.status, r.code], ['held', 'PRODUCT_NOT_FOUND']);
  const [held] = await k.reviews(r);
  const applied = await k.decide(held.id, { action: 'apply' });
  assert.equal(applied.status, 200, applied.text);
  const [waits] = await k.waiting(p, 'count_difference');
  assert.equal((await k.decide(waits.id, { action: 'approve' })).status, 200);
  await k.right(p, 4);
  assert.deepEqual(await k.rows('SELECT is_deleted FROM invex.products WHERE id = $1', [p]), [{ is_deleted: false }]);
});

test('a correction over several lots becomes smaller by just as much, and one that turned round can still be taken back', async () => {
  const p = await k.product({ L1: [3, SOON], L2: [4, GOOD], L3: [20, LATER] });
  await k.count([[p, 15]], { by: 'admin', ...later(ago(10)) }); // 12 off: L1, L2 and a part of L3
  k.saved(await k.move('stock_out', [[p, 2]], { reason: 'other', note: 'x', by: 'admin' }));
  assert.deepEqual((await k.move('stock_out', [[p, 7]], { reason: 'used', ...later(ago(20)) })).reviews, ['count_changed']);
  await k.right(p, 13);
  assert.deepEqual((await k.counts(p)).map((c) => c.difference), [-5]);

  // Found pieces first, of which some were used; then a late delivery says that pieces are missing.
  const q = await k.product({ L1: [0, GOOD] });
  await k.count([[q, 4]], { by: 'admin', ...later(ago(10)) });
  await k.move('stock_out', [[q, 3]], { reason: 'used' });
  await k.move('stock_in', [[q, 7, { lot: 'L1', expiry: GOOD }]], later(ago(20)));
  await k.right(q, 1);
  assert.deepEqual((await k.counts(q)).map((c) => c.difference), [-3]);
  assert.equal((await k.count([[q, 6]], { by: 'admin', ...later(ago(15)) })).status, 'review');
  await k.right(q, 1);
  assert.deepEqual((await k.counts(q)).map((c) => c.difference), [-1, -2]);
});

test('what an admin wrote off before a count, sent after it, was gone when it was counted', async () => {
  const p = await k.product(8);
  await k.count([[p, 2]], { by: 'admin', ...later(ago(10)) });
  await k.count([[p, 4]], { by: 'admin', ...later(ago(5)) });
  k.saved(await k.move('stock_out', [[p, 2]], { reason: 'used' }));
  const r = await k.move('stock_out', [[p, 8]], { reason: 'damaged', note: 'x', by: 'admin', ...later(ago(20)) });
  assert.deepEqual(r.reviews, ['count_changed']);
  await k.right(p, 2);
  assert.deepEqual((await k.counts(p)).map((c) => [c.expected, c.reported, c.difference]), [[0, 0, 2], [2, 0, 2]]);
  // Nothing of it is left to write off for a count since.
  assert.equal(k.short(await k.count([[p, 2]])), 'matched 2 of 2');
});
