// A count that left out pieces that wait to be written off, when they are not written off after all. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, GOOD, LATER, ago } = require('./countKit');

let k;
before(async () => { k = await countKit(); });
after(() => k?.t.stop());

const later = (made_at) => ({ live: false, made_at });
/** Staff report `pieces` as damaged: the review. */
const report = async (p, pieces, more) => { const r = await k.move('stock_out', [[p, pieces]], { reason: 'damaged', ...more }); return (await k.reviews(r)).find((review) => review.kind === 'write_off'); };
const decide = async (review, action, who) => { const r = await k.decide(review.id, { action, note: 'x' }, who); assert.equal(r.status, 200, r.text); return r.body; };
const refuse = async (review) => (await decide(review, 'refuse')).result.counts;
const said = (counts) => counts.map((c) => `${c.status} ${c.counted} of ${c.expected}, ${c.difference}`);
const now = async (p) => (await k.counts(p)).map((c) => `${c.status} ${c.counted} of ${c.expected}, ${c.difference}`);
const kinds = async (p) => (await k.waiting(p)).map((r) => r.kind);

test('refused: far off waits for an admin, who can still correct it', async () => {
  for (const lots of [20, { L1: [12, GOOD], L2: [8, LATER] }]) {
    const p = await k.product(lots);
    const review = await report(p, 5);
    assert.equal(k.short(await k.count([[p, 15]], { by: 'a2' })), 'matched 15 of 15');
    const counts = await refuse(review);
    const [{ id }] = await k.counts(p);
    const [{ name }] = await k.rows('SELECT name FROM invex.products WHERE id = $1', [p]);
    assert.deepEqual(counts, [{ count_id: id, product_id: p, name, status: 'waiting', counted: 15, expected: 20, difference: -5, taken_back: 0 }]);
    await k.right(p, 20);
    const [waits, ...others] = await k.waiting(p);
    assert.deepEqual([waits.kind, waits.quantity, others], ['count_difference', 5, []]);
    assert.deepEqual(waits.details, { count_id: id, counted: 15, expected: 20, difference: -5, reported: 0, as_used: false, week: null, transfers: [], was: { expected: 15, difference: 0 } });
    assert.ok((await decide(waits, 'approve')).result.correction);
    await k.right(p, 15);
    assert.deepEqual(await now(p), ['approved 15 of 20, -5']);
  }
});

test('taken back by who reported it: the same', async () => {
  const p = await k.product(20);
  const r = await k.move('stock_out', [[p, 5]], { reason: 'damaged' });
  await k.count([[p, 15]], { by: 'a2' });
  const undone = await k.undo('a', r.record.undo);
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual(said(undone.body.data.counts), ['waiting 15 of 20, -5']);
  assert.deepEqual(await kinds(p), ['count_difference']);
  await k.right(p, 20);
  // Nothing to say: nothing was counted.
  const q = await k.product(20);
  const other = await k.move('stock_out', [[q, 5]], { reason: 'damaged' });
  assert.deepEqual((await k.undo('a', other.record.undo)).body.data.counts, []);
});

test('a small difference, and any of an admin, is corrected at once, and an admin is told', async () => {
  for (const [pieces, gone, by] of [[100, 5, 'a2'], [100, 30, 'admin']]) {
    const p = await k.product({ L1: [pieces, GOOD] });
    const review = await report(p, gone);
    assert.equal(k.short(await k.count([[p, pieces - gone]], { by })), `matched ${pieces - gone} of ${pieces - gone}`);
    assert.deepEqual(said(await refuse(review)), [`corrected ${pieces - gone} of ${pieces}, ${-gone}`]);
    await k.right(p, pieces - gone);
    const [told, ...others] = await k.waiting(p);
    assert.deepEqual([told.kind, told.details.was, others], ['count_changed', { expected: pieces - gone, difference: 0 }, []]);
  }
});

test('a correction that becomes too large for staff is taken back until an admin decides', async () => {
  const p = await k.product({ L1: [100, GOOD] });
  const review = await report(p, 5);
  assert.equal(k.short(await k.count([[p, 92]], { by: 'a2' })), 'corrected 92 of 95');
  await k.right(p, 97);
  assert.deepEqual(said(await refuse(review)), ['waiting 92 of 100, -8']);
  await k.right(p, 100);
  const [waits] = await k.waiting(p, 'count_difference');
  await decide(waits, 'approve');
  await k.right(p, 92);
});

test('a count that found the pieces, or did not stand, says nothing', async () => {
  const p = await k.product(20);
  const review = await report(p, 5);
  await k.count([[p, 20]], { by: 'a2' });
  assert.deepEqual(await refuse(review), []);
  assert.deepEqual([await kinds(p), await now(p)], [[], ['matched 20 of 20, 0']]);
  // One that was refused, one that was undone.
  const q = await k.product(100);
  const other = await report(q, 5);
  await k.count([[q, 60]], { by: 'a2' });
  await decide((await k.waiting(q, 'count_difference'))[0], 'refuse');
  const c = await k.count([[q, 91]], { by: 'a2' });
  assert.equal((await k.undo('a2', c.record.undo)).status, 200);
  assert.deepEqual(await refuse(other), []);
  assert.deepEqual([await kinds(q), await now(q)], [[], ['refused 60 of 95, -35', 'undone 91 of 95, -4']]);
  await k.right(q, 100);
});

test('several write-offs: each one that ends is looked at', async () => {
  const p = await k.product(20);
  const [five, three] = [await report(p, 5), await report(p, 3)];
  await k.count([[p, 12]], { by: 'a2' });
  assert.deepEqual(said(await refuse(five)), ['waiting 12 of 17, -5']);
  assert.deepEqual(said(await refuse(three)), ['waiting 12 of 20, -8']);
  assert.deepEqual((await k.waiting(p)).map((r) => [r.kind, r.quantity, r.details.expected]), [['count_difference', 8, 20]]);
  // One refused, one approved.
  const q = await k.product(20);
  const [first, second] = [await report(q, 5), await report(q, 3)];
  await k.count([[q, 12]], { by: 'a2' });
  await refuse(first);
  await decide(second, 'approve');
  await k.right(q, 17);
  await decide((await k.waiting(q, 'count_difference'))[0], 'approve');
  await k.right(q, 12);
  // Several lots in one record.
  const lots = await k.product({ L1: [4, GOOD], L2: [16, LATER] });
  const r = await k.move('stock_out', [[lots, 6]], { reason: 'damaged' });
  assert.equal((await k.reviews(r)).length, 2);
  await k.count([[lots, 14]], { by: 'a2' });
  assert.deepEqual(said((await k.undo('a', r.record.undo)).body.data.counts), ['waiting 14 of 20, -6']);
});

test('counted twice since: the last one is looked at, and the one before it when that one does not stand', async () => {
  const p = await k.product(20);
  const review = await report(p, 5);
  await k.count([[p, 15]], { by: 'a2' });
  await k.move('stock_out', [[p, 2]], { reason: 'used' });
  await k.count([[p, 13]], { by: 'a2' });
  assert.deepEqual(said(await refuse(review)), ['waiting 13 of 18, -5']);
  assert.deepEqual([await now(p), await kinds(p)], [['matched 15 of 15, 0', 'waiting 13 of 18, -5'], ['count_difference']]);
  const counts = await refuse((await k.waiting(p))[0]);
  assert.deepEqual(said(counts), ['waiting 15 of 20, -5']);
  assert.deepEqual([await now(p), await kinds(p)], [['waiting 15 of 20, -5', 'refused 13 of 18, -5'], ['count_difference']]);
  assert.deepEqual(await refuse((await k.waiting(p))[0]), []);
  assert.deepEqual([await kinds(p), await k.stock(p)], [[], 18]);
  // The same when an admin takes the correction of the last one back.
  const r = await k.product(100);
  const first = await report(r, 5);
  await k.count([[r, 95]], { by: 'a2' });
  await k.count([[r, 95]], { by: 'a2' });
  assert.deepEqual(said(await refuse(first)), ['corrected 95 of 100, -5']);
  const [, { adjustment_id: id }] = await k.counts(r);
  assert.deepEqual(said((await k.undo('admin', { kind: 'correction', id }, 'wrong')).body.data.counts), ['corrected 95 of 100, -5']);
  await k.right(r, 95);
  // The second one found them again.
  const q = await k.product(20);
  const other = await report(q, 5);
  await k.count([[q, 15]], { by: 'a2' });
  await k.count([[q, 20]], { by: 'a2' });
  assert.deepEqual(await refuse(other), []);
  await k.right(q, 20);
  // The second one waits.
  const s = await k.product(20);
  const third = await report(s, 5);
  await k.count([[s, 15]], { by: 'a2' });
  await k.count([[s, 10]], { by: 'a2' });
  assert.deepEqual(said(await refuse(third)), ['waiting 10 of 20, -10']);
  assert.deepEqual(said(await refuse((await k.waiting(s, 'count_difference'))[0])), ['waiting 15 of 20, -5']);
  await decide((await k.waiting(s, 'count_difference'))[0], 'approve');
  await k.right(s, 15);
  assert.deepEqual(await kinds(s), []);
});

/** The corrections of counts that stand: whose they are, and how many pieces. */
const booked = (p) => k.rows(`SELECT user_id, CASE adjustment_type WHEN 'INCREASE' THEN quantity_change ELSE -quantity_change END AS pieces FROM invex.stock_adjustments
  WHERE product_id = $1 AND NOT is_deleted ORDER BY id`, [p]).then((all) => all.map((a) => [a.user_id, a.pieces]));

test('an approval is for the difference that the admin saw: a larger one waits for a new decision', async () => {
  const { admin, admin2 } = k.people;
  const back = async (lots) => {
    const p = await k.product(lots);
    const r = await k.move('stock_out', [[p, 100]], { reason: 'damaged' });
    assert.equal(k.short(await k.count([[p, 15]], { by: 'a2' })), 'waiting 15 of 20');
    await decide((await k.waiting(p, 'count_difference'))[0], 'approve');
    await k.right(p, 115);
    assert.deepEqual(await booked(p), [[admin, -5]]);
    const { counts } = (await k.undo('a', r.record.undo)).body.data;
    assert.deepEqual([said(counts), counts[0].taken_back], [['waiting 15 of 120, -105'], -5]);
    await k.right(p, 120);
    assert.deepEqual(await booked(p), []);
    const [waits, ...others] = await k.waiting(p);
    assert.deepEqual([waits.kind, waits.quantity, waits.details.was, others], ['count_difference', 105, { expected: 20, difference: -5, approved: true }, []]);
    return [p, waits];
  };
  for (const lots of [120, { L1: [70, GOOD], L2: [50, LATER] }]) {
    const [p, waits] = await back(lots);
    const { correction } = (await decide(waits, 'approve', 'admin2')).result;
    await k.right(p, 15);
    assert.deepEqual([await booked(p), await now(p), await kinds(p)], [[[admin2, -105]], ['approved 15 of 120, -105'], []]);
    assert.equal((await k.undo('admin', correction, 'wrong')).status, 200);
    await k.right(p, 120);
    assert.deepEqual([await booked(p), await now(p), await kinds(p)], [[], ['undone 15 of 120, -105'], []]);
    const [q, again] = await back(lots);
    assert.deepEqual(await refuse(again), []);
    await k.right(q, 120);
    assert.deepEqual([await booked(q), await now(q), await kinds(q)], [[], ['refused 15 of 120, -105'], []]);
  }
});

test('a late record keeps the stock at what was counted, but not under the name of who approved less', async () => {
  const p = await k.product(40);
  await k.count([[p, 30]], { by: 'a2', ...later(ago(10)) });
  await decide((await k.waiting(p))[0], 'approve');
  await k.move('stock_in', [[p, 50]], later(ago(20)));
  await k.right(p, 30);
  assert.deepEqual([await booked(p), await now(p), await kinds(p)], [[[k.people.a2, -60]], ['corrected 30 of 90, -60'], ['count_changed']]);
  // Fewer than were approved: still theirs.
  const q = await k.product(40);
  await k.count([[q, 30]], { by: 'a2', ...later(ago(10)) });
  await decide((await k.waiting(q))[0], 'approve');
  await k.move('stock_out', [[q, 4]], { reason: 'used', ...later(ago(20)) });
  assert.deepEqual([await booked(q), await now(q)], [[[k.people.admin, -6]], ['approved 30 of 36, -6']]);
  // The other way.
  await k.move('stock_out', [[q, 12]], { reason: 'used', ...later(ago(21)) });
  await k.right(q, 30);
  assert.deepEqual([await booked(q), await now(q)], [[[k.people.a2, 6]], ['corrected 30 of 24, 6']]);
});

test('what an admin decided about a count is only undone by an admin, whoever has the correction in their name', async () => {
  const list = async (who, p) => (await k.t.call(k.token[who], 'GET', `/counts?product_id=${p}&location_id=${k.ids.storeA}`)).body.data;
  const recordOf = async (who, { kind, id }) => (await k.t.call(k.token[who], 'GET', `/records?kind=${kind}&location_id=${k.ids.storeA}&limit=100`)).body.data.find((r) => r.id === id);
  for (const as_used of [false, true]) {
    const p = await k.product(40);
    const sent = await k.count([[p, 30, { as_used }]], { by: 'a2', ...later(ago(1)) });
    assert.equal(sent.record.undo.kind, 'count');
    await decide((await k.waiting(p))[0], 'approve');
    await k.move('stock_in', [[p, 50]], later(ago(20)));
    assert.deepEqual(await now(p), ['corrected 30 of 90, -60']);
    const [{ order_id, adjustment_id }] = await k.counts(p);
    const ref = as_used ? { kind: 'stock_out', id: String(order_id) } : { kind: 'correction', id: String(adjustment_id) };
    const [offered] = await list('a2', p);
    const record = await recordOf('a2', ref);
    assert.deepEqual([offered.undo, 'decided' in offered, record.by, record.can_undo, 'decided' in record], [null, false, 'staff-a2', false, false]);
    const again = await k.t.call(k.token.a2, 'POST', '/sync/settle', { id: sent.id });
    assert.deepEqual([again.body.record.record.undo, again.body.record.record.items[0].undo], [null, null]);
    k.no(await k.undo('a2', ref), 409, 'ALREADY_DECIDED');
    await k.right(p, 30);
    assert.deepEqual([(await list('admin', p))[0].undo, (await recordOf('admin', ref)).can_undo], [ref, true]);
    assert.equal((await k.undo('admin', ref, 'wrong')).status, 200);
    await k.right(p, 90);
  }
});

test('a first answer that is given again offers no undo of what an admin decided since', async () => {
  const [p, q] = [await k.product(100), await k.product(100)];
  const review = await report(p, 5);
  const record = { id: crypto.randomUUID(), v: 1, kind: 'count', location_id: k.ids.storeA, made_at: ago(0), live: true, data: { items: [{ product_id: p, counted: 92 }] } };
  const send = async (r) => (await k.t.call(k.token.a2, 'POST', '/sync', { device_time: new Date().toISOString(), records: [r] })).body.results[0];
  const first = await send(record);
  assert.equal(first.record.undo.kind, 'correction');
  const other = await k.count([[q, 98]], { by: 'a2' });
  assert.deepEqual(said(await refuse(review)), ['waiting 92 of 100, -8']);
  await decide((await k.waiting(p, 'count_difference'))[0], 'approve');
  for (const answer of [await send(record), (await k.t.call(k.token.a2, 'POST', '/sync/settle', { id: record.id })).body.record]) {
    assert.deepEqual([answer.record.undo, answer.record.items[0].undo], [null, null]);
  }
  assert.equal((await k.undo('a2', first.record.undo)).status, 409);
  await k.right(p, 92);
  // One that nobody decided can still be undone.
  assert.deepEqual((await k.t.call(k.token.a2, 'POST', '/sync/settle', { id: other.id })).body.record.record.undo, other.record.undo);
  assert.equal((await k.undo('a2', other.record.undo)).status, 200);
});

test('the count of an admin decides at once only when that admin ends the write-off', async () => {
  for (const [end, status] of [[(r) => k.undo('a', r.record.undo), 'waiting'], [async (r, review) => k.decide(review.id, { action: 'refuse', note: 'x' }, 'admin2'), 'waiting'],
    [async (r, review) => k.decide(review.id, { action: 'refuse', note: 'x' }, 'admin'), 'corrected'], [(r) => k.undo('admin', r.record.undo, 'x'), 'corrected']]) {
    const p = await k.product(100);
    const r = await k.move('stock_out', [[p, 30]], { reason: 'damaged' });
    await k.count([[p, 70]], { by: 'admin' });
    const { status: code, text, body } = await end(r, (await k.waiting(p))[0]);
    assert.equal(code, 200, text);
    assert.deepEqual(said(body.data.counts ?? body.result.counts), [`${status} 70 of 100, -30`]);
    await k.right(p, status === 'waiting' ? 100 : 70);
    assert.deepEqual(await kinds(p), [status === 'waiting' ? 'count_difference' : 'count_changed']);
  }
});

test('a count that waits again waits once', async () => {
  const p = await k.product(100);
  const [first, second] = [await report(p, 5), await report(p, 5)];
  await k.count([[p, 90]], { by: 'a2' });
  assert.deepEqual(said(await refuse(first)), ['corrected 90 of 95, -5']);
  assert.deepEqual((await kinds(p)).sort(), ['count_changed', 'write_off']);
  assert.deepEqual(said(await refuse(second)), ['waiting 90 of 100, -10']);
  assert.deepEqual(await kinds(p), ['count_difference']);
  await k.right(p, 100);
});

test('more was used since than the count left: an admin looks, whoever counted', async () => {
  const p = await k.product(20);
  const review = await report(p, 7);
  await k.count([[p, 13]], { by: 'admin' });
  await k.move('stock_out', [[p, 13]], { reason: 'used' });
  k.saved(await k.send([[p, 4]]));
  assert.deepEqual(said(await refuse(review)), ['waiting 13 of 20, -7']);
  await k.right(p, 3);
  const [waits] = await k.waiting(p, 'count_difference');
  const r = await k.decide(waits.id, { action: 'approve' });
  assert.deepEqual([r.status, r.body.code, r.body.left], [409, 'NOT_ENOUGH', 3]);
  await refuse(waits);
  await k.right(p, 3);
});

test('a count that waits has the pieces in it from then on', async () => {
  const p = await k.product(20);
  const review = await report(p, 5);
  assert.equal(k.short(await k.count([[p, 12]], { by: 'a2' })), 'waiting 12 of 15');
  assert.deepEqual(said(await refuse(review)), ['waiting 12 of 20, -8']);
  assert.deepEqual((await k.waiting(p)).map((r) => [r.kind, r.quantity, r.details.expected, r.details.reported]), [['count_difference', 8, 20, 0]]);
  await k.right(p, 20);
});

test('approved after the count and then undone', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  const r = await k.move('stock_out', [[p, 5]], { reason: 'damaged' });
  await k.count([[p, 15]], { by: 'a2' });
  const body = await decide((await k.waiting(p))[0], 'approve');
  assert.deepEqual([body.data.status, await k.stock(p), await kinds(p)], ['approved', 15, []]);
  assert.deepEqual(said((await k.undo('admin', r.record.undo, 'wrong')).body.data.counts), ['waiting 15 of 20, -5']);
  await k.right(p, 20);
  // Approved before the count: the pieces come back, and the count found them gone.
  const q = await k.product({ L1: [20, GOOD] });
  const other = await k.move('stock_out', [[q, 5]], { reason: 'damaged' });
  await decide((await k.waiting(q))[0], 'approve');
  await k.count([[q, 15]], { by: 'a2' });
  assert.deepEqual(said((await k.undo('admin', other.record.undo, 'wrong')).body.data.counts), ['corrected 15 of 20, -5']);
  await k.right(q, 15);
  assert.deepEqual(await kinds(q), ['count_changed']);
});

test('a count from before the decision that arrives after it', async () => {
  const p = await k.product(20);
  const review = await report(p, 5, later(ago(20)));
  await refuse(review);
  assert.equal(k.short(await k.count([[p, 15]], { by: 'a2', ...later(ago(10)) })), 'waiting 15 of 20');
  // Taken back.
  const q = await k.product(20);
  const r = await k.move('stock_out', [[q, 5]], { reason: 'damaged' });
  await k.undo('a', r.record.undo);
  assert.equal(k.short(await k.count([[q, 15]], { by: 'a2' })), 'waiting 15 of 20');
});

test('other things that wait: held records and short stock outs change nothing, a refused delivery does', async () => {
  // Held: it was never in the stock, so the count did not leave it out.
  const p = await k.product({ L1: [20, GOOD] });
  await k.move('stock_in', [[p, 5]], later(ago(20))); // without a date
  assert.equal(k.short(await k.count([[p, 20]], { by: 'a2' })), 'matched 20 of 20');
  const [held] = await k.rows(`SELECT id, user_id FROM invex.stock_reviews WHERE kind = 'held' AND status = 'waiting' AND details @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('product_id', $1::int)))`, [p]);
  const all = await k.t.call(k.token.admin, 'POST', '/reviews/refuse-held', { user_id: held.user_id, up_to: held.id, note: 'x' });
  assert.equal(all.status, 200, all.text);
  assert.deepEqual([await now(p), await k.stock(p)], [['matched 20 of 20, 0'], 20]);
  // Short: everything there was is gone.
  const q = await k.product(5);
  await k.move('stock_out', [[q, 8]], { reason: 'used', ...later(ago(20)) });
  assert.equal(k.short(await k.count([[q, 0]], { by: 'a2' })), 'matched 0 of 0');
  await k.right(q, 0);
  // A delivery that was a transfer as well: it came in, and is taken back.
  const s = await k.product({ L1: [30, GOOD] });
  k.saved(await k.send([[s, 10]]));
  const { storeB } = k.ids;
  const came = await k.move('stock_in', [[s, 10, { lot: 'L1', expiry: GOOD }]], { by: 'b', site: storeB, ...later(ago(0)), made_at: new Date().toISOString() });
  assert.deepEqual(came.reviews, ['separate_delivery']);
  assert.equal(k.short(await k.count([[s, 10]], { by: 'b2', site: storeB })), 'matched 10 of 10');
  const [review] = (await k.reviews(came)).filter((r) => r.kind === 'separate_delivery');
  // Nobody received that transfer yet, and the count found its pieces: an admin says whose they are.
  assert.deepEqual(said(await refuse(review)), ['waiting 10 of 0, 10']);
  await k.right(s, 0, storeB);
});

test('a product with a write-off that waits is not deleted', async () => {
  const p = await k.product(20);
  await report(p, 5);
  await k.count([[p, 15]], { by: 'a2' });
  const r = await k.t.call(k.token.admin, 'DELETE', `/products/${p}`);
  assert.equal(r.status, 409, r.text);
});

test('a count between the stock with the reported pieces and without them is right only close to one of the two', async () => {
  // [stock, reported, counted, what it says]
  for (const [stock, pieces, counted, says] of [
    [100, 5, 98, 'matched 98 of 98, 0'], [100, 50, 55, 'matched 55 of 55, 0'], [100, 50, 95, 'matched 95 of 95, 0'],
    [100, 50, 50, 'matched 50 of 50, 0'], [100, 50, 100, 'matched 100 of 100, 0'],
    [100, 50, 60, 'waiting 60 of 50, 10'], [100, 50, 56, 'waiting 56 of 50, 6'], [100, 50, 75, 'waiting 75 of 50, 25'],
    [100, 50, 76, 'waiting 76 of 100, -24'], [100, 50, 94, 'waiting 94 of 100, -6'],
    [20, 5, 17, 'waiting 17 of 15, 2'], [20, 5, 18, 'matched 18 of 18, 0'], // 2 pieces are 10% of 20, and more than that of 15
    [100, 50, 47, 'corrected 47 of 50, -3'], [100, 50, 103, 'corrected 103 of 100, 3'],
  ]) {
    const p = await k.product(stock);
    await report(p, pieces);
    await k.count([[p, counted]], { by: 'a2' });
    assert.deepEqual(await now(p), [says], `${stock}, ${pieces} reported, ${counted} counted`);
  }
  // An admin's own is applied.
  const p = await k.product(100);
  await report(p, 50);
  await k.count([[p, 60]], { by: 'admin' });
  assert.deepEqual([await now(p), await k.stock(p)], [['corrected 60 of 50, 10'], 110]);
});

test('such a count, whatever is decided first: after it all Invex has what was on the shelf', async () => {
  for (const lots of [100, { L1: [70, GOOD], L2: [30, LATER] }]) {
    // The reported pieces were gone already, and ten more were there.
    for (const first of ['write_off', 'count_difference']) {
      const p = await k.product(lots);
      await report(p, 50);
      await k.count([[p, 60]], { by: 'a2' });
      const [waits] = await k.waiting(p, 'count_difference');
      assert.deepEqual([waits.quantity, waits.details.expected, waits.details.reported], [10, 50, 50]);
      await decide((await k.waiting(p, first))[0], 'approve');
      await decide((await k.waiting(p))[0], 'approve');
      await k.right(p, 60);
      // They were on the shelf: 60 is all there is.
      const q = await k.product(lots);
      const review = await report(q, 50);
      await k.count([[q, 60]], { by: 'a2' });
      if (first === 'count_difference') {
        await decide((await k.waiting(q, first))[0], 'approve');
        await k.right(q, 110);
        assert.deepEqual(said(await refuse(review)), ['waiting 60 of 100, -40'], 'the approval was for 10 more');
      } else assert.deepEqual(said(await refuse(review)), ['waiting 60 of 100, -40']);
      assert.deepEqual(await kinds(q), ['count_difference']);
      await k.right(q, 100);
      await decide((await k.waiting(q))[0], 'approve');
      await k.right(q, 60);
      // Ten were missing, and the reported ones are thrown away now.
      const r = await k.product(lots);
      await report(r, 50);
      await k.count([[r, 90, { as_used: true }]], { by: 'a2' });
      await decide((await k.waiting(r, first))[0], 'approve');
      await decide((await k.waiting(r))[0], 'approve');
      await k.right(r, 40);
    }
  }
});

test('such a count and several reports: each one that ends moves the two ends', async () => {
  const p = await k.product(100);
  const [thirty, twenty] = [await report(p, 30), await report(p, 20)];
  await k.count([[p, 70]], { by: 'a2' });
  assert.deepEqual(await now(p), ['waiting 70 of 50, 20']);
  assert.deepEqual(said(await refuse(twenty)), ['matched 70 of 70, 0']); // the thirty were gone
  assert.deepEqual(await kinds(p), ['write_off']);
  await decide(thirty, 'approve');
  await k.right(p, 70);
  // Taken back after the approval of the write-off: the count found them.
  const q = await k.product(100);
  const r = await k.move('stock_out', [[q, 50]], { reason: 'damaged' });
  await decide((await k.waiting(q))[0], 'approve');
  assert.equal((await k.undo('admin', r.record.undo, 'wrong')).status, 200);
  await report(q, 50);
  await k.count([[q, 90]], { by: 'a2' });
  await decide((await k.waiting(q, 'count_difference'))[0], 'approve');
  const [again] = await k.waiting(q, 'write_off');
  assert.deepEqual(await refuse(again), [], 'it was compared with all of them already');
  await k.right(q, 90);
});

test('such a count that arrives late, and a late record before it', async () => {
  const p = await k.product(100);
  await report(p, 50, later(ago(20)));
  assert.equal(k.short(await k.count([[p, 60]], { by: 'a2', ...later(ago(10)) })), 'waiting 60 of 50');
  await k.move('stock_in', [[p, 10]], later(ago(15)));
  assert.deepEqual([await now(p), await kinds(p), await k.stock(p)], [['matched 60 of 60, 0'], ['write_off'], 110]);
});

test('a small difference that shows after a refusal is added to those of the last 7 days', async () => {
  const p = await k.product(200);
  await k.count([[p, 196]], { by: 'a2' });
  const review = await report(p, 4);
  await k.count([[p, 192]], { by: 'a2' }); // without the four that were reported
  assert.deepEqual(said(await refuse(review)), ['waiting 192 of 196, -4']);
  const [waits] = await k.waiting(p, 'count_difference');
  assert.equal(waits.details.week, -8);
  await k.right(p, 196);
});

test('To review says beforehand that a count left the pieces out', async () => {
  const p = await k.product(20);
  const review = await report(p, 5);
  const flag = async () => (await k.t.call(k.token.admin, 'GET', '/reviews?kind=write_off&limit=100')).body.data.find((r) => r.id === review.id).count_assumed;
  assert.equal(await flag(), false);
  await k.count([[p, 20]], { by: 'a2' });
  assert.equal(await flag(), false, 'that one found them');
  await k.count([[p, 15]], { by: 'a2' });
  assert.equal(await flag(), true);
  await refuse(review);
  assert.equal(await flag(), false);
});

test('two admins at once: one refuses, the count is looked at once', async () => {
  const p = await k.product(20);
  const review = await report(p, 5);
  await k.count([[p, 15]], { by: 'a2' });
  const answers = await Promise.all(['admin', 'admin2'].map((who) => k.decide(review.id, { action: 'refuse', note: 'x' }, who)));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(await kinds(p), ['count_difference']);
});
