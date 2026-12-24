// Counting: what is corrected at once, what waits for an admin, and that pieces and lots always agree. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { countKit, PIN, TODAY, GOOD, LATER, OLD, SOON, ago } = require('./countKit');
const { shareDevice, setPin } = require('./pins');

let k; let device;
before(async () => {
  k = await countKit();
  for (const who of ['a', 'b', 'admin']) await setPin(k.t, k.people[who], PIN);
  device = await shareDevice(k.t);
});
after(() => k?.t.stop());

const LIMITS = [ // expected, counted, what happens
  [20, 20, 'matched'], [0, 0, 'matched'], [20, 18, 'corrected'], [20, 17, 'waiting'], [20, 22, 'corrected'], [20, 23, 'waiting'],
  [100, 95, 'corrected'], [100, 94, 'waiting'], [100, 105, 'corrected'], [100, 106, 'waiting'], [50, 45, 'corrected'], [50, 44, 'waiting'],
  [49, 45, 'corrected'], [40, 36, 'corrected'], [40, 35, 'waiting'], [9, 8, 'waiting'], [10, 9, 'corrected'], [0, 1, 'waiting'], [3, 0, 'waiting'], [1000, 995, 'corrected'], [1000, 994, 'waiting'],
];

test('five pieces and a tenth are still small; more of either waits, and the stock stays', async () => {
  for (const [expected, counted, status] of LIMITS) {
    const p = await k.product({ L1: [expected, GOOD] });
    const r = await k.count([[p, counted]]);
    assert.equal(k.short(r), `${status} ${counted} of ${expected}`);
    assert.deepEqual([r.status, r.reviews], status === 'waiting' ? ['review', ['count_difference']] : ['saved', []]);
    const [item] = r.record.items;
    assert.deepEqual([item.difference, item.reported, item.on_hand], [counted - expected, 0, status === 'waiting' ? expected : counted]);
    assert.equal(Boolean(item.undo), status !== 'matched');
    await k.right(p, status === 'waiting' ? expected : counted);
  }
});

test('missing pieces come off the lots that expire first, extra ones go to a lot without a date', async () => {
  const p = await k.product({ SOON: [1, SOON], L1: [30, GOOD], L2: [9, LATER] });
  assert.equal(k.short(await k.count([[p, 37]])), 'corrected 37 of 40');
  assert.deepEqual(await k.lots(p), [`28 L1 ${GOOD}`, `9 L2 ${LATER}`]);
  assert.equal(k.short(await k.count([[p, 39]])), 'corrected 39 of 37');
  assert.deepEqual(await k.lots(p), [`28 L1 ${GOOD}`, `9 L2 ${LATER}`, '2 No date null']);
  await k.right(p, 39);
  const q = await k.product(20); // keeps no lots
  await k.count([[q, 22]]);
  assert.deepEqual([await k.lots(q), await k.stock(q)], [[], 22]);
});

test('small differences of 7 days add up: past the limit the next one waits, and an admin hears why', async () => {
  const said = async (p) => (await k.waiting(p, 'count_difference')).map((r) => [r.details.difference, r.details.week]);
  const minutes = (n) => ({ live: false, made_at: ago(n) });
  const p = await k.product(500);
  assert.equal(k.short(await k.count([[p, 497]])), 'corrected 497 of 500');
  assert.equal(k.short(await k.count([[p, 495, { as_used: true }]])), 'corrected 495 of 497');
  const r = await k.count([[p, 494]], { by: 'a2' }); // whoever counts
  assert.equal(k.short(r), 'waiting 494 of 495');
  assert.ok(!r.text?.includes('week') && !JSON.stringify(r.record).includes('week'));
  assert.deepEqual(await said(p), [[-1, -6]]);
  await k.right(p, 495);
  // Only an admin hears about the others.
  const list = async (who) => (await k.t.call(k.token[who], 'GET', '/reviews?status=waiting&kind=count_difference')).body.data.find((review) => review.product_id === p).details;
  assert.equal((await list('admin')).week, -6);
  assert.ok(!('week' in await list('a2')));
  // Refused: nothing starts again. Approved: the sum does.
  const [first] = await k.waiting(p, 'count_difference');
  assert.equal((await k.decide(first.id, { action: 'refuse' })).status, 200);
  assert.equal(k.short(await k.count([[p, 493]])), 'waiting 493 of 495');
  const [second] = await k.waiting(p, 'count_difference');
  assert.equal((await k.decide(second.id, { action: 'approve' })).status, 200);
  assert.equal(k.short(await k.count([[p, 488]])), 'corrected 488 of 493');
  assert.equal(k.short(await k.count([[p, 489]])), 'corrected 489 of 488'); // the other way: 4 fewer in all
  assert.equal(k.short(await k.count([[p, 487]])), 'waiting 487 of 489');
  await k.right(p, 489);

  // An admin who counted, also when it was right, has seen the stock. An undone one never was.
  const q = await k.product(500);
  await k.count([[q, 495]]);
  await k.count([[q, 495]], { by: 'admin' });
  assert.equal(k.short(await k.count([[q, 490]])), 'corrected 490 of 495');
  const last = (await k.counts(q)).at(-1);
  assert.equal((await k.undo('admin', { kind: 'correction', id: last.adjustment_id })).status, 200);
  assert.equal(k.short(await k.count([[q, 491]])), 'corrected 491 of 495');

  // A tenth of what was expected, too; and not what is older than 7 days, by when it was counted.
  const small = await k.product(20);
  await k.count([[small, 19]]);
  assert.equal(k.short(await k.count([[small, 17]])), 'waiting 17 of 19');
  const old = await k.product(500);
  await k.count([[old, 495]], minutes(8 * 1440));
  await k.rows(`UPDATE invex.counts SET created_at = created_at - INTERVAL '8 days' WHERE product_id = $1`, [old]);
  await k.count([[old, 490]]);
  assert.equal(k.short(await k.count([[old, 485]])), 'waiting 485 of 490');
  assert.deepEqual(await said(old), [[-5, -10]]);
});

test('no date on a device takes a count out of the 7 days', async () => {
  const DAY = 1440;
  const made = (days, more) => ({ live: false, made_at: ago(days * DAY + 1), ...more });
  const week = async (p) => (await k.waiting(p, 'count_difference')).map((r) => r.details.week);
  // Each made more than 7 days after the one before, by the device; Invex got them all today.
  const p = await k.product(500);
  assert.equal(k.short(await k.count([[p, 495]], made(200))), 'corrected 495 of 500');
  for (const days of [190, 180, 0]) {
    assert.equal(k.short(await k.count([[p, 490]], made(days))), 'waiting 490 of 495', `${days} days ago`);
    assert.deepEqual(await week(p), [-10]);
    assert.equal((await k.decide((await k.waiting(p, 'count_difference'))[0].id, { action: 'refuse' })).status, 200);
  }
  await k.right(p, 495);
  // One from the future is from now, and one from before a count that Invex has already is added to it.
  const q = await k.product(500);
  assert.equal(k.short(await k.count([[q, 495]], { live: false, made_at: ago(-30 * DAY) })), 'corrected 495 of 500');
  assert.equal(k.short(await k.count([[q, 490]])), 'waiting 490 of 495');
  const z = await k.product(500);
  await k.count([[z, 495]]);
  assert.equal(k.short(await k.count([[z, 495]], made(30))), 'waiting 495 of 500');
  assert.deepEqual(await week(z), [-10]);
  // Received long ago, and made within 7 days of this one.
  const late = await k.product(500);
  await k.count([[late, 495]], made(30));
  await k.rows(`UPDATE invex.counts SET created_at = created_at - INTERVAL '29 days' WHERE product_id = $1`, [late]);
  assert.equal(k.short(await k.count([[late, 490]], made(25))), 'waiting 490 of 495');
  // What an admin saw is what Invex had then, whatever the dates say.
  const seen = await k.product(500);
  await k.count([[seen, 495]], made(1));
  await k.count([[seen, 495]], made(3, { by: 'admin' }));
  assert.equal(k.short(await k.count([[seen, 490]])), 'corrected 490 of 495');
  const after = await k.product(500);
  await k.count([[after, 500]], { by: 'admin' });
  await k.count([[after, 495]], made(3)); // older than the admin's, but Invex got it after that
  assert.equal(k.short(await k.count([[after, 495]])), 'waiting 495 of 500');
  assert.deepEqual(await week(after), [-10]);
});

test('several products in one record are each looked at by themselves', async () => {
  const [p, q, z] = [await k.product(20), await k.product(20), await k.product(20)];
  const r = await k.count([[p, 21], [q, 2], [z, 20]]);
  assert.deepEqual(r.record.items.map((i) => i.status), ['corrected', 'waiting', 'matched']);
  assert.deepEqual([r.record.undo, r.record.items.map((i) => i.undo?.kind)], [null, ['correction', 'count', undefined]]); // each by itself
  assert.deepEqual([await k.stock(p), await k.stock(q), await k.stock(z)], [21, 20, 20]);
  const both = await k.count([[p, 20], [z, 19]]);
  assert.equal(both.record.undo, null);
  assert.ok(both.record.items.every((i) => i.undo));
});

test('what cannot be read is refused', async () => {
  const p = await k.product(20);
  for (const counted of [undefined, null, '', '18', -1, 1.5, 2_147_483_648, true]) k.refused(await k.count([[p, counted]]), 'INVALID_RECORD', { item: 0 });
  k.refused(await k.count([]), 'INVALID_RECORD');
  k.refused(await k.count([[p, 1], [p, 2]]), 'INVALID_RECORD', { item: 1 });
  k.refused(await k.count([[p, 1, { as_used: 'yes' }]]), 'INVALID_RECORD', { item: 0 });
  k.refused(await k.count([['x', 1]]), 'INVALID_RECORD', { item: 0 });
  k.refused(await k.count(Array(101).fill([p, 1])), 'INVALID_RECORD');
  k.refused(await k.count([[99_999, 1]]), 'PRODUCT_NOT_FOUND', { item: 0 });
  assert.deepEqual([await k.stock(p), await k.counts(p)], [20, []]);
});

test("an admin's own count is right at once, however far off", async () => {
  const p = await k.product({ L1: [40, GOOD] });
  assert.equal(k.short(await k.count([[p, 3]], { by: 'admin' })), 'corrected 3 of 40');
  assert.equal(k.short(await k.count([[p, 90]], { by: 'admin' })), 'corrected 90 of 3');
  await k.right(p, 90);
  assert.deepEqual(await k.waiting(p), []);
});

test('approving applies the difference, so what moved since is kept', async () => {
  const p = await k.product({ L1: [40, GOOD] });
  const r = await k.count([[p, 30]]);
  const [review] = await k.waiting(p, 'count_difference');
  const [{ id }] = await k.counts(p);
  assert.deepEqual([review.quantity, review.details, review.submission_id], [10, { count_id: id, counted: 30, expected: 40, difference: -10, reported: 0, as_used: false, week: null, transfers: [] }, r.id]);
  k.saved(await k.move('stock_out', [[p, 4]], { reason: 'used' }));
  assert.equal((await k.decide(review.id, { action: 'approve' }, 'a')).status, 403);
  k.no(await k.decide(review.id, { action: 'checked' }), 400, 'INVALID_ACTION');
  const done = await k.decide(review.id, { action: 'approve' });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.body.data.status, 'approved');
  assert.equal(done.body.result.correction.kind, 'correction');
  await k.right(p, 26);
  assert.equal((await k.counts(p))[0].status, 'approved');
  k.no(await k.decide(review.id, { action: 'approve' }), 409, 'ALREADY_DECIDED');
  // It can be undone like any correction, by an admin.
  assert.equal((await k.undo('a', done.body.result.correction)).body.code, 'NOT_YOURS');
  assert.equal((await k.undo('admin', done.body.result.correction)).status, 200);
  await k.right(p, 36);
  assert.equal((await k.counts(p))[0].status, 'undone');
});

test('who made a count takes it back within 5 minutes while it waits, and counts again', async () => {
  const p = await k.product({ L1: [500, GOOD] });
  const r = await k.count([[p, 5]]);
  const [{ id }] = await k.counts(p);
  const undo = { kind: 'count', id: String(id) };
  assert.deepEqual([k.short(r), r.record.undo, r.record.items[0].undo], ['waiting 5 of 500', undo, undo]);
  const get = async (who, path) => (await k.t.call(k.token[who], 'GET', path)).body.data;
  const counted = async (who) => (await get(who, `/counts?product_id=${p}`))[0];
  const record = async (who) => (await get(who, '/records?kind=count')).find((one) => one.id === String(id));
  for (const who of ['a', 'admin']) assert.deepEqual([(await counted(who)).undo, (await record(who)).can_undo, (await record(who)).status], [undo, true, 'waiting'], who);
  assert.deepEqual((await record('a')).items.map((i) => [i.product_id, i.quantity]), [[p, -495]]);
  assert.deepEqual([(await counted('a2')).undo, (await record('a2')).can_undo], [null, false]);
  k.no(await k.undo('a2', undo), 403, 'NOT_YOURS');

  assert.equal((await k.undo('a', undo)).status, 200);
  await k.right(p, 500);
  assert.deepEqual([(await k.counts(p)).map((c) => c.status), await k.waiting(p)], [['undone'], []]);
  // The admin still sees it, and by whom.
  const review = (await get('admin', '/reviews?kind=count_difference')).find((one) => one.product_id === p);
  assert.deepEqual([review.status, review.decided_by, review.details.counted], ['undone', k.people.a, 5]);
  assert.deepEqual([(await record('admin')).status, (await record('a')).can_undo], ['undone', false]);
  k.no(await k.undo('a', undo), 409, 'ALREADY_UNDONE');
  k.no(await k.decide(review.id, { action: 'approve' }), 409, 'ALREADY_DECIDED');
  assert.equal(k.short(await k.count([[p, 498]])), 'corrected 498 of 500');
  assert.equal((await k.undo('a', { kind: 'count', id: '999999' })).status, 404);
});

test('a count that was taken back tells nobody how many there should be', async () => {
  const p = await k.product(500);
  await k.rows(`INSERT INTO invex.count_tasks (location_id, day, product_id) VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2)`, [k.ids.storeA, p]);
  const { record } = await k.count([[p, 0]]);
  const undone = await k.undo('a', record.undo);
  assert.equal(undone.status, 200, undone.text);
  const list = await k.t.call(k.token.a2, 'GET', '/records?kind=count');
  const [mine] = list.body.data.filter((one) => one.id === record.undo.id);
  for (const answer of [undone.body.data, mine]) assert.deepEqual([answer.status, answer.items[0].quantity], ['undone', null]);
});

test('a count is not taken back once an admin decided it, nor by staff after 5 minutes', async () => {
  const waits = async (more) => {
    const p = await k.product(100);
    const r = await k.count([[p, 50]], more);
    return [p, r.record.undo, (await k.waiting(p, 'count_difference'))[0]];
  };
  const [p, approved, first] = await waits();
  assert.equal((await k.decide(first.id, { action: 'approve' })).status, 200);
  k.no(await k.undo('a', approved), 409, 'ALREADY_DECIDED');
  await k.right(p, 50);
  const [q, refused, second] = await waits();
  assert.equal((await k.decide(second.id, { action: 'refuse' })).status, 200);
  k.no(await k.undo('a', refused), 409, 'ALREADY_DECIDED');
  assert.deepEqual((await k.counts(q)).map((c) => c.status), ['refused']);
  const [, old] = await waits({ live: false, made_at: ago(6) });
  k.no(await k.undo('a', old), 403, 'UNDO_TOO_LATE');
  assert.equal((await k.undo('admin', old)).status, 200);
  // Approved once, and waiting again because a write-off was taken back: that is for an admin.
  const z = await k.product(100);
  const out = await k.move('stock_out', [[z, 50]], { reason: 'damaged' });
  await k.count([[z, 30]]);
  assert.equal((await k.decide((await k.waiting(z, 'count_difference'))[0].id, { action: 'approve' })).status, 200);
  assert.equal((await k.undo('a', out.record.undo)).status, 200);
  const [{ id, status }] = await k.counts(z);
  assert.equal(status, 'waiting');
  k.no(await k.undo('a', { kind: 'count', id }), 409, 'ALREADY_DECIDED');
});

test('taking back a count that waits lets the one before it be looked at, and a decision at the same moment wins or loses, never both', async () => {
  const p = await k.product(100);
  const out = await k.move('stock_out', [[p, 20]], { reason: 'damaged' });
  await k.count([[p, 80]]); // without them
  const r = await k.count([[p, 40]]);
  const review = (await k.waiting(p, 'write_off'))[0];
  assert.equal((await k.decide(review.id, { action: 'refuse' })).status, 200);
  assert.ok(out.record.undo);
  const { counts } = (await k.undo('a', r.record.undo)).body.data;
  assert.deepEqual(counts.map((c) => [c.status, c.expected]), [['waiting', null]]); // the product is to be counted again
  assert.deepEqual((await k.waiting(p)).map((r) => [r.kind, r.details.counted, r.details.expected]), [['count_difference', 80, 100]]);
  for (let n = 0; n < 8; n += 1) {
    const q = await k.product(100);
    const { record } = await k.count([[q, 50]]);
    const [waits] = await k.waiting(q, 'count_difference');
    const [undone, decided] = await Promise.all([k.undo('a', record.undo), k.decide(waits.id, { action: 'approve' })]);
    assert.deepEqual([undone.status, decided.status].sort(), [200, 409], undone.text + decided.text);
    await k.right(q, decided.status === 200 ? 50 : 100);
  }
});

test('the undo of a count waits for the stock first, as everything else about that product does', async () => {
  const { Client } = require('pg');
  for (const [table, extra] of [['stock_adjustments', {}], ['orders', { as_used: true }]]) {
    const p = await k.product(100);
    const { record } = await k.count([[p, 97, extra]]);
    const other = new Client(require('./setup').DB);
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT 1 FROM invex.product_stock WHERE product_id = $1 FOR UPDATE', [p]);
      const undoing = k.undo('a', record.undo);
      const blocked = () => k.rows(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))`, [other.processID]);
      while (!(await blocked()).length) await new Promise((resolve) => setTimeout(resolve, 20));
      // The other one changes the correction too, as a comparison of the count does.
      await other.query('SET LOCAL lock_timeout = 500');
      await other.query(`UPDATE invex.${table} SET id = id WHERE id = $1`, [record.undo.id]);
      await other.query('COMMIT');
      const undone = await undoing;
      assert.equal(undone.status, 200, undone.text);
    } finally {
      await other.end();
    }
    await k.right(p, 100);
  }
});

test('an undo or a decision that the database stopped, because two waited for each other, is tried once more', async (ctx) => {
  const reviewModel = require('../../backend/models/reviewModel');
  const recordModel = require('../../backend/models/recordModel');
  ctx.mock.method(console, 'error', () => {});
  const stopped = (model, name, times) => {
    const real = model[name];
    let left = times;
    return ctx.mock.method(model, name, (...args) => { if ((left -= 1) >= 0) throw Object.assign(new Error('deadlock detected'), { code: '40P01' }); return real(...args); });
  };
  const p = await k.product(100);
  const { record } = await k.count([[p, 97]]);
  await k.count([[p, 50]]);
  const [{ id }] = await k.waiting(p, 'count_difference');
  const deciding = stopped(reviewModel, 'decide', 1);
  assert.equal((await k.decide(id, { action: 'refuse' })).status, 200);
  deciding.mock.restore();
  const undoing = stopped(recordModel, 'markUndone', 1);
  assert.equal((await k.undo('a', record.undo)).status, 200);
  undoing.mock.restore();
  await k.right(p, 100);
  const again = await k.count([[p, 97]]);
  const always = stopped(recordModel, 'markUndone', 2); // once more, not for ever
  assert.equal((await k.undo('a', again.record.undo)).status, 500);
  always.mock.restore();
  await k.right(p, 97);
});

test('more pieces than a stock can say are refused for good, in words, and nothing else of the record is lost', async () => {
  const [p, q] = [await k.product(0), await k.product(10)];
  assert.equal(k.short(await k.count([[p, 2147483640]], { by: 'admin' })), 'corrected 2147483640 of 0');
  const line = [p, 100, { lot: 'L1', expiry: GOOD }];
  const live = await k.move('stock_in', [line]);
  assert.deepEqual([live.status, live.code], ['refused', 'TOO_MANY_IN_STOCK'], JSON.stringify(live));
  assert.match(live.message, /2,147,483,647/);
  // Twice in one record, and from a device that was offline: the rest is saved, and this waits for an admin.
  const late = await k.move('stock_in', [[p, 5, { lot: 'L1', expiry: GOOD }], [q, 5, { lot: 'L1', expiry: GOOD }], [p, 5, { lot: 'L2', expiry: GOOD }]], { live: false, made_at: ago(1) });
  assert.deepEqual([late.status, late.left_out.map((l) => [l.item, l.code])], ['review', [[2, 'TOO_MANY_IN_STOCK']]], JSON.stringify(late));
  await k.right(p, 2147483640); // the count was made after it
  await k.right(q, 15);
  // Pieces that come back.
  const out = await k.move('stock_out', [[p, 100]], { reason: 'used' });
  assert.equal(k.short(await k.count([[p, 2147483640]], { by: 'admin' })), 'corrected 2147483640 of 2147483540');
  await k.rows(`UPDATE invex.counts SET made_at = made_at - INTERVAL '1 hour' WHERE product_id = $1`, [p]); // so that no count is compared again
  k.no(await k.undo('a', out.record.undo), 409, 'TOO_MANY_IN_STOCK');
});

test('refusing changes nothing, and the product can be counted again', async () => {
  const p = await k.product(40);
  await k.count([[p, 30]]);
  const [review] = await k.waiting(p);
  assert.equal((await k.decide(review.id, { action: 'refuse' })).body.data.status, 'refused');
  assert.deepEqual([await k.stock(p), (await k.counts(p))[0].status], [40, 'refused']);
  assert.equal(k.short(await k.count([[p, 39]])), 'corrected 39 of 40');
});

test('approving never takes more than there is', async () => {
  const p = await k.product({ L1: [40, GOOD] });
  await k.count([[p, 10]]);
  k.saved(await k.move('stock_out', [[p, 15]], { reason: 'used' }));
  const [review] = await k.waiting(p);
  const r = await k.decide(review.id, { action: 'approve' });
  assert.equal(k.no(r, 409, 'NOT_ENOUGH').left, 25);
  assert.match(r.body.message, /30.*25/);
  await k.right(p, 25);
  assert.equal((await k.waiting(p)).length, 1);
  assert.equal((await k.decide(review.id, { action: 'refuse' })).status, 200);
});

test('one count of a product at a site waits at a time', async () => {
  const p = await k.product(1040);
  await k.count([[p, 1030]]);
  k.refused(await k.count([[p, 1040]], { by: 'a2' }), 'COUNT_WAITING', { item: 0, product_id: p });
  k.refused(await k.count([[p, 1040]], { by: 'admin' }), 'COUNT_WAITING');
  const [q] = [await k.product(5)];
  const later = await k.count([[p, 1039], [q, 5]], { live: false, by: 'a2' }); // the other item is saved
  assert.deepEqual([later.status, later.left_out.map((l) => [l.item, l.code]), later.record.items.map((i) => i.product_id)], ['review', [[0, 'COUNT_WAITING']], [q]]);
  const [held] = (await k.reviews(later)).filter((r) => r.kind === 'held');
  assert.deepEqual(held.details.items.map((i) => [i.product_id, i.counted, i.code]), [[p, 1039, 'COUNT_WAITING']]);
  assert.doesNotMatch(JSON.stringify({ ...held.details, record: null }), /1040/);
  await k.decide((await k.waiting(p, 'count_difference'))[0].id, { action: 'refuse' });
  const applied = await k.decide(held.id, { action: 'apply' });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.body.result.record.items[0].status, 'corrected');
  assert.equal(await k.stock(p), 1039);
  // The other site is another count.
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 8)', [p, k.ids.storeB]);
  await k.count([[p, 20]]);
  assert.equal(k.short(await k.count([[p, 8]], { by: 'b', site: k.ids.storeB })), 'matched 8 of 8');
});

test('missing pieces can be recorded as used: they count for the restock suggestions', async () => {
  const p = await k.product({ OLD: [3, OLD], L1: [30, GOOD] });
  const r = await k.count([[p, 30, { as_used: true }]]);
  assert.equal(k.short(r), 'corrected 30 of 33');
  assert.equal(r.record.undo.kind, 'stock_out');
  assert.deepEqual(await k.lots(p), [`3 OLD ${OLD}`, `27 L1 ${GOOD}`]); // nobody uses what has expired
  const [order] = await k.rows('SELECT order_type, reason, user_id FROM invex.orders WHERE id = $1', [r.record.undo.id]);
  assert.deepEqual(order, { order_type: 'OUT', reason: 'used', user_id: k.people.a });
  await k.right(p, 30);
  // The same limits.
  assert.equal(k.short(await k.count([[p, 20, { as_used: true }]])), 'waiting 20 of 30');
  const [review] = await k.waiting(p);
  assert.equal(review.details.as_used, true);
  const done = await k.decide(review.id, { action: 'approve' });
  assert.equal(done.body.result.correction.kind, 'stock_out');
  await k.right(p, 20);
  // More than expected is no use of anything.
  assert.equal((await k.count([[p, 22, { as_used: true }]])).record.undo.kind, 'correction');
});

test('boxes never say more than their lot holds, and get it back when the count is undone', async () => {
  const p = await k.product({ L1: [40, GOOD] });
  const [big] = await k.boxes(p, 40, 'L1');
  const r = await k.count([[p, 36]]);
  assert.equal(await k.left(big), 'in_stock 36');
  await k.right(p, 36);
  assert.equal((await k.undo('a', r.record.undo)).status, 200);
  assert.equal(await k.left(big), 'in_stock 40');
  await k.right(p, 40);
  const zero = await k.count([[p, 0]], { by: 'admin' });
  assert.equal(await k.left(big), 'empty 0');
  assert.equal((await k.undo('admin', zero.record.undo)).status, 200);
  assert.equal(await k.left(big), 'in_stock 40');
  // In no lot.
  const q = await k.product(20);
  const [loose] = await k.boxes(q, 20);
  const s = await k.count([[q, 18]]);
  assert.equal(await k.left(loose), 'in_stock 18');
  await k.undo('a', s.record.undo);
  assert.equal(await k.left(loose), 'in_stock 20');
  await k.count([[q, 18, { as_used: true }]]);
  assert.equal(await k.left(loose), 'in_stock 18');
});

test('undo: staff their own for five minutes, admins always, and only what is still there', async () => {
  const p = await k.product({ L1: [20, GOOD], L2: [20, LATER] });
  const first = await k.count([[p, 38]]);
  assert.equal((await k.undo('a2', first.record.undo)).body.code, 'NOT_YOURS');
  const back = await k.undo('a', first.record.undo);
  assert.equal(back.body.data.status, 'undone');
  assert.deepEqual(await k.lots(p), [`20 L1 ${GOOD}`, `20 L2 ${LATER}`]);
  assert.equal((await k.undo('a', first.record.undo)).body.code, 'ALREADY_UNDONE');
  const more = await k.count([[p, 42]]);
  await k.move('stock_out', [[p, 42]], { reason: 'other', note: 'x' });
  k.no(await k.undo('a', more.record.undo), 409, 'ALREADY_USED');
  await k.right(p, 0);
  const q = await k.product(20);
  const old = await k.count([[q, 19]]);
  await k.rows(`UPDATE invex.stock_adjustments SET adjustment_date = adjustment_date - INTERVAL '6 minutes' WHERE id = $1`, [old.record.undo.id]);
  await k.rows(`UPDATE invex.counts SET made_at = made_at - INTERVAL '6 minutes' WHERE product_id = $1`, [q]);
  assert.equal((await k.undo('a', old.record.undo)).body.code, 'UNDO_TOO_LATE');
  assert.equal((await k.undo('admin', old.record.undo)).status, 200);
  assert.equal(await k.stock(q), 20);
});

test('pieces that wait to be written off are not taken off twice', async () => {
  for (const counted of [18, 19, 20]) {
    const p = await k.product({ L1: [20, GOOD] });
    await k.move('stock_out', [[p, 2]], { reason: 'damaged' });
    const r = await k.count([[p, counted]]);
    assert.equal(k.short(r), `matched ${counted} of ${counted}`);
    assert.equal(r.record.items[0].reported, 20 - counted);
    assert.equal((await k.decide((await k.waiting(p, 'write_off'))[0].id, { action: 'approve' })).status, 200);
    await k.right(p, 18);
  }
  const p = await k.product({ L1: [20, GOOD] });
  await k.move('stock_out', [[p, 2]], { reason: 'damaged' });
  assert.equal(k.short(await k.count([[p, 17]])), 'corrected 17 of 18');
  await k.right(p, 19);
  // The reported ones are still there to be approved.
  assert.equal((await k.decide((await k.waiting(p, 'write_off'))[0].id, { action: 'approve' })).status, 200);
  await k.right(p, 17);
});

test('the same record twice is one count, and two people at the same moment are not corrected twice', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  const id = randomUUID();
  const made_at = new Date().toISOString();
  const twice = await Promise.all([k.count([[p, 18]], { id, made_at }), k.count([[p, 18]], { id, made_at })]);
  assert.deepEqual(twice.map((r) => k.short(r)), ['corrected 18 of 20', 'corrected 18 of 20']);
  assert.equal(twice.filter((r) => r.duplicate).length, 1);
  assert.equal((await k.counts(p)).length, 1);
  const q = await k.product({ L1: [20, GOOD] });
  const both = await Promise.all(['a', 'a2'].map((by) => k.count([[q, 18]], { by })));
  assert.deepEqual(both.map((r) => k.short(r)).sort(), ['corrected 18 of 20', 'matched 18 of 18']);
  await k.right(q, 18);
  const z = await k.product({ L1: [40, GOOD] });
  const wait = await Promise.all(['a', 'a2'].map((by) => k.count([[z, 20]], { by })));
  assert.deepEqual(wait.map((r) => k.short(r)).sort(), ['refused COUNT_WAITING', 'waiting 20 of 40']);
});

test('a controlled product needs its barcode or the label of a box', async () => {
  const p = await k.product({ L1: [20, GOOD] }, { controlled: true });
  await k.rows(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, '04006381333931')`, [p]);
  k.refused(await k.count([[p, 20]]), 'BARCODE_REQUIRED', { item: 0 });
  assert.equal(k.short(await k.count([[p, 20, { code: '4006381333931' }]])), 'matched 20 of 20');
  const [box] = await k.boxes(p, 5, 'L1');
  assert.equal(k.short(await k.count([[p, 20, { label_code: box.code }]])), 'matched 20 of 20');
  k.refused(await k.count([[p, 20, { label_code: 'IVX-AAAABBBBCCCCDDDD' }]]), 'LABEL_UNKNOWN');
  k.refused(await k.count([[await k.product(1), 1, { label_code: box.code }]]), 'LABEL_PRODUCT');
  const later = await k.count([[p, 0]], { live: false });
  assert.deepEqual(later.reviews.sort(), ['count_difference', 'no_barcode']);
});

test('who may count: staff at their own site and admins, nobody else', async () => {
  const p = await k.product(20);
  k.refused(await k.count([[p, 20]], { by: 'b' }), 'LOCATION_FORBIDDEN');
  k.refused(await k.count([[p, 20]], { by: 'boss' }), 'NOT_ALLOWED');
  assert.equal(k.short(await k.count([[p, 20]], { by: 'admin' })), 'matched 20 of 20');
  assert.equal((await k.t.call(null, 'POST', '/sync', { records: [] })).status, 401);
  assert.deepEqual((await k.counts(p)).length, 1);
});

test('on a shared iPad the PIN says who counted', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  k.refused(await k.count([[p, 19]], { by: null, on: device }), 'WHO_REQUIRED');
  const r = await k.count([[p, 19]], { by: 'a', on: device });
  assert.equal(k.short(r), 'corrected 19 of 20');
  const [row] = await k.rows('SELECT counted_by, device_id FROM invex.counts WHERE product_id = $1', [p]);
  assert.deepEqual(row, { counted_by: k.people.a, device_id: device.id });
  // An admin's PIN is an admin.
  assert.equal(k.short(await k.count([[p, 4]], { by: 'admin', on: device })), 'corrected 4 of 19');
  // Made earlier with no name: saved, and an admin is told that nobody is known.
  const later = await k.count([[p, 5]], { by: null, on: device, live: false });
  assert.deepEqual([later.status, later.reviews.sort()], ['review', ['count_difference', 'person']]);
  await k.decide((await k.waiting(p, 'count_difference'))[0].id, { action: 'refuse' });
  const small = await k.product(20);
  await k.count([[small, 19]], { by: null, on: device, live: false });
  assert.equal(await k.stock(small), 19);

  // The review says which record it is; not on the iPad while the product is to be counted again.
  const itemsFor = async (token) => {
    const r = await k.t.call(token, 'GET', '/reviews?kind=person&limit=1');
    assert.equal(r.status, 200, r.text);
    return [r.body.data[0].details.kind, r.body.data[0].details.items.map((i) => [i.product_id, i.quantity])];
  };
  assert.deepEqual(await itemsFor(device.token), ['count', [[small, 19]]]);
  await k.rows(`INSERT INTO invex.count_tasks (location_id, day, product_id) VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2)
     ON CONFLICT (location_id, day, product_id) DO UPDATE SET count_id = NULL`, [k.ids.storeA, small]);
  assert.deepEqual([await itemsFor(device.token), await itemsFor(k.token.admin)], [['count', [[small, null]]], ['count', [[small, 19]]]]);
});

test('a correction nobody is known for is in every list that shows corrections', async () => {
  const p = await k.product(40);
  const [{ sku }] = await k.rows('SELECT sku FROM invex.products WHERE id = $1', [p]);
  await k.count([[p, 37]], { by: null, on: device, live: false });
  const [{ id }] = await k.rows('SELECT id FROM invex.stock_adjustments WHERE product_id = $1 AND user_id IS NULL', [p]);
  for (const who of ['a', 'admin']) {
    const get = async (url) => { const r = await k.t.call(k.token[who], 'GET', url); assert.equal(r.status, 200, r.text); return r.body.data; };
    assert.deepEqual((await get(`/adjustments?product_id=${p}`)).map((x) => [x.id, x.adjusted_by, x.quantity_change]), [[id, 'Front desk', 3]]);
    assert.equal((await get(`/adjustments/${id}`)).adjusted_by, 'Front desk');
    const record = (await get('/records?kind=correction')).find((x) => x.id === String(id));
    assert.deepEqual([record.by, record.device, record.items[0].quantity], [null, 'Front desk', -3]);
    assert.deepEqual((await get(`/products/${p}/history`)).map((x) => [x.source_id, x.quantity_change, x.performed_by]), [[id, -3, null]]);
    assert.deepEqual((await get(`/counts?product_id=${p}`)).map((x) => [x.counted_by, x.device]), [[null, 'Front desk']]);
    if (who === 'a') continue; // the reports are for admins
    assert.ok((await get('/reports/movement-log?limit=500')).some((x) => x.sku === sku && x.quantity_change === -3 && x.reason_code === 'COUNT'));
    assert.ok((await get('/reports/dashboard')).recentActivity.some((x) => x.sku === sku && x.reason_code === 'COUNT'));
    assert.match((await k.t.call(k.token[who], 'GET', '/export/movement-log')).text, new RegExp(`${sku}.*-3`));
  }
  assert.deepEqual(await k.rows('SELECT quantity, reason_code FROM invex.ask_v_adjustments WHERE product = $1', [sku]), [{ quantity: 3, reason_code: 'COUNT' }]);
});

test('no other address changes how many there are', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  const [{ id: batch }] = await k.rows('SELECT id FROM invex.product_batches WHERE product_id = $1', [p]);
  const [{ id: reason_code_id }] = await k.rows(`SELECT id FROM invex.reason_codes WHERE code = 'COUNT'`);
  const site = k.ids.storeA;
  for (const [method, url, body] of [
    ['POST', '/adjustments', { product_id: p, location_id: site, adjustment_type: 'DECREASE', quantity_change: 1, reason_code_id }],
    ['PUT', '/adjustments/1', {}], ['DELETE', '/adjustments/1'],
    ['POST', '/batches', { product_id: p, location_id: site, batch_no: 'L2', quantity: 5, expiry_date: GOOD }], ['PUT', `/batches/${batch}`, { quantity: 5 }], ['DELETE', `/batches/${batch}`],
    ['POST', '/reason-codes', { code: 'X', description: 'X', adjustment_type: 'BOTH' }], ['PUT', `/reason-codes/${reason_code_id}`, { description: 'X' }], ['DELETE', `/reason-codes/${reason_code_id}`],
  ]) {
    assert.equal((await k.t.call(k.token.boss, method, url, body)).status, 404, `${method} ${url}`);
  }
  // What still takes a product or a lot leaves its numbers alone.
  const [{ name, sku, category_id }] = await k.rows('SELECT name, sku, category_id FROM invex.products WHERE id = $1', [p]);
  const saved = await k.t.call(k.token.admin, 'PUT', `/products/${p}`, { name, sku, category_id, track_expiry: true, quantity: 5, initial_quantity: 5, stock: 5, total_stock: 5, location_id: site });
  assert.ok([200, 400].includes(saved.status), saved.text);
  assert.equal((await k.t.call(k.token.admin, 'PUT', `/batches/${batch}/expiry`, { expiry_date: LATER, quantity: 20, pieces: 3 })).status < 500, true);
  await k.right(p, 20);
  assert.equal((await k.t.call(k.token.a, 'GET', '/reason-codes')).status, 200, 'the old ones are still read');
});

test('a count answers what was asked for with "Count this item"', async () => {
  const p = await k.product(3);
  await k.move('stock_out', [[p, 5]], { reason: 'used', live: false });
  assert.equal((await k.waiting(p, 'short')).length, 1);
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 1)', [p, k.ids.storeB]);
  await k.move('stock_out', [[p, 5]], { reason: 'used', live: false, by: 'b', site: k.ids.storeB });
  await k.count([[p, 0]]);
  const now = await k.rows(`SELECT location_id, status, decided_by, decision_note FROM invex.stock_reviews WHERE product_id = $1 AND kind = 'short' ORDER BY id`, [p]);
  assert.deepEqual(now, [{ location_id: k.ids.storeA, status: 'checked', decided_by: k.people.a, decision_note: 'Counted.' }, { location_id: k.ids.storeB, status: 'waiting', decided_by: null, decision_note: null }]);
});

test('the history: everybody their own site, with what was expected', async () => {
  const p = await k.product(20);
  const r = await k.count([[p, 19]]);
  const list = async (who, query = '') => (await k.t.call(k.token[who] ?? who, 'GET', `/counts?product_id=${p}${query}`)).body;
  const seen = await list('a');
  assert.deepEqual([seen.total, seen.page, seen.limit], [1, 1, 50]);
  const { id, sku, product_name, made_at, ...rest } = seen.data[0];
  assert.deepEqual(rest, { product_id: p, unit_of_measure: rest.unit_of_measure, location_id: k.ids.storeA, location_name: 'Store A', counted: 19, expected: 20, difference: -1, reported: 0,
    as_used: false, status: 'corrected', counted_by: 'staff-a', device: null, review_id: null, undo: r.record.undo });
  assert.equal((await list('a2')).data[0].undo, null);
  assert.deepEqual((await list('admin')).data[0].undo, r.record.undo);
  assert.equal((await list('b')).total, 0);
  k.no(await k.t.call(k.token.b, 'GET', `/counts?location_id=${k.ids.storeA}`), 403, 'LOCATION_FORBIDDEN');
  assert.equal((await list(device.token)).total, 1);
  assert.equal((await list('boss')).total, 1);
  assert.equal((await list('a', '&status=waiting')).total, 0);
  assert.equal((await list('a', `&status=corrected&from=${TODAY}&to=${TODAY}`)).total, 1);
  assert.equal((await list('a', `&to=${OLD}`)).total, 0);
  assert.equal((await k.t.call(k.token.a, 'GET', '/counts?status=x')).status, 400);
  assert.equal((await k.t.call(k.token.a, 'GET', '/counts?from=x')).status, 400);
  assert.equal((await k.t.call(null, 'GET', '/counts')).status, 401);
  await k.undo('a', r.record.undo);
  assert.deepEqual([(await list('a')).data[0].status, (await list('a')).data[0].undo], ['undone', null]);
});

test('what is in stock can be counted, however many there are', async () => {
  const p = await k.product(105_000);
  assert.equal(k.short(await k.count([[p, 104_998]])), 'corrected 104998 of 105000');
  assert.equal(k.short(await k.count([[p, 2_147_483_647]])), 'waiting 2147483647 of 104998');
  await k.right(p, 104_998);
  const r = await k.count([[p, 2_147_483_648]]);
  assert.deepEqual([r.status, r.message], ['refused', 'Enter how many you counted: a whole number from 0 to 2,147,483,647.']);
});

test('counts are in Records and in the movements of the product', async () => {
  const p = await k.product(20);
  await k.count([[p, 19]]);
  const { body } = await k.t.call(k.token.a, 'GET', '/records?kind=correction&limit=200');
  const [record] = body.data.filter((r) => r.items[0]?.product_id === p);
  assert.deepEqual([record.reason, record.items[0].quantity, record.can_undo, record.by], ['Count', -1, true, 'staff-a']);
  const { body: history } = await k.t.call(k.token.admin, 'GET', `/products/${p}/history?location_id=${k.ids.storeA}`);
  assert.deepEqual(history.data.map((m) => [m.quantity_change, m.reason_code]), [[-1, 'COUNT']]);
  const log = await k.rows(`SELECT action, user_id FROM invex.activity_logs WHERE entity_type = 'counts' AND entity_id = (SELECT id FROM invex.counts WHERE product_id = $1)`, [p]);
  assert.deepEqual(log, [{ action: 'COUNT', user_id: k.people.a }]);
});

test('a count handed over by somebody else waits whole, and its number can be asked for', async () => {
  const p = await k.product(20);
  const record = { id: randomUUID(), v: 1, kind: 'count', location_id: k.ids.storeA, made_at: ago(5), live: false, data: { items: [{ product_id: p, counted: 19 }] } };
  const hand = () => k.t.call(k.token.a2, 'POST', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: k.people.a, records: [record] });
  assert.deepEqual((await hand()).body.results.map((r) => r.status), ['held']);
  assert.deepEqual((await hand()).body.results.map((r) => [r.status, r.duplicate]), [['held', true]]);
  assert.equal(await k.stock(p), 20);
  const [held] = await k.rows(`SELECT id, details FROM invex.stock_reviews WHERE submission_id = $1`, [record.id]);
  assert.deepEqual([held.details.kind, held.details.items[0].counted], ['count', 19]);
  const applied = await k.decide(held.id, { action: 'apply' });
  assert.equal(applied.body.result.record.items[0].status, 'corrected');
  const [count] = await k.rows('SELECT counted_by, submission_id FROM invex.counts WHERE product_id = $1', [p]);
  assert.deepEqual(count, { counted_by: k.people.a, submission_id: record.id });
  // An admin who applies the count of somebody else has not counted: the limits hold.
  const q = await k.product(20);
  const far = { ...record, id: randomUUID(), data: { items: [{ product_id: q, counted: 2 }] } };
  await k.t.call(k.token.a2, 'POST', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: k.people.a, records: [far] });
  const [{ id }] = await k.rows(`SELECT id FROM invex.stock_reviews WHERE submission_id = $1`, [far.id]);
  const waits = await k.decide(id, { action: 'apply' });
  assert.deepEqual([waits.body.result.reviews, await k.stock(q)], [['count_difference'], 20]);
  const settled = await k.count([[p, 19]]);
  const asked = await k.t.call(k.token.a, 'POST', '/sync/settle', { id: settled.id });
  assert.equal(asked.body.result?.record?.items[0].status ?? JSON.stringify(asked.body).includes('matched'), asked.body.result?.record ? 'matched' : true);
});

test('counts that are handed over are held up to the limit, once each', async (ctx) => {
  const { HANDOVER } = require('../../backend/models/sessionModel');
  const p = await k.product(20);
  const all = HANDOVER.records;
  HANDOVER.records = 1;
  ctx.after(() => { HANDOVER.records = all; });
  const count = () => ({ id: randomUUID(), v: 1, kind: 'count', location_id: k.ids.storeB, made_at: ago(5), live: false, data: { items: [{ product_id: p, counted: 0 }] } });
  const hand = (record) => k.t.call(k.token.a2, 'POST', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: k.people.b, records: [record] });
  const first = count();
  assert.equal((await hand(first)).body.results?.[0].status, 'held');
  const more = await hand(count());
  assert.deepEqual([more.status, more.body.code], [429, 'TOO_MANY_HELD']);
  assert.equal((await hand(first)).body.results?.[0].duplicate, true);
});

test("a count that an admin only hands in, for an account Invex does not know, is not that admin's own", async () => {
  /** The admin hands it in and applies it: how it was saved. */
  const handIn = async (p, counted) => {
    const record = { id: randomUUID(), v: 1, kind: 'count', location_id: k.ids.storeA, made_at: ago(1), live: false, made_as: 'Dan', data: { items: [{ product_id: p, counted }] } };
    const r = await k.t.call(k.token.admin, 'POST', '/sync/handover', { device_time: ago(0), from_user_id: 900_000, records: [record] });
    assert.equal(r.status, 200, r.text);
    const [held] = await k.rows(`SELECT id FROM invex.stock_reviews WHERE submission_id = $1 AND kind = 'held'`, [record.id]);
    const put = await k.decide(held.id, { action: 'apply' });
    assert.equal(put.status, 200, put.text);
    return k.short(put.body.result);
  };
  // No admin saw the small differences before it, nor its own.
  const p = await k.product(500);
  await k.count([[p, 498]], { live: false, made_at: ago(2) });
  assert.equal(await handIn(p, 496), 'corrected 496 of 498');
  assert.equal(k.short(await k.count([[p, 494]])), 'waiting 494 of 496');
  assert.equal((await k.waiting(p, 'count_difference'))[0].details.week, -6);
  // Pieces it left out are not written off after all: what is missing now waits, also when the same admin decides that.
  const q = await k.product(100);
  await k.move('stock_out', [[q, 50]], { reason: 'damaged', live: false, made_at: ago(2) });
  assert.equal(await handIn(q, 50), 'matched 50 of 50');
  const [report] = await k.waiting(q, 'write_off');
  assert.equal((await k.decide(report.id, { action: 'refuse', note: 'x' })).status, 200);
  assert.deepEqual((await k.waiting(q, 'count_difference')).map((r) => r.details.difference), [-50]);
  assert.equal(await k.stock(q), 100);
});
