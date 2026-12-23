// Transfers: request, send, receive, what is missing, cancel, reverse. Whatever happens, no piece appears or disappears.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { kit, PIN, TODAY, GOOD, LATER, addDays } = require('./transferKit');
const { shareDevice, setPin } = require('./pins');

let k;
before(async () => { k = await kit(); });
after(() => k?.t.stop());
const later = { live: false };
const statusOf = async (id) => (await k.details('admin', id)).status;

test('request, send, receive: every piece is at one of the two sites or between them', async () => {
  const p = await k.product({ OLD: [4, GOOD], NEW: [6, LATER] });
  const asked = await k.request([[p, 5]], { note: 'For Monday' });
  assert.deepEqual([asked.status, asked.note, asked.from.name, asked.to.name, asked.requested_by, asked.items[0].requested, asked.items[0].sent, asked.on_the_way],
    ['requested', 'For Monday', 'Store A', 'Store B', 'staff-b', 5, null, 0]);
  assert.equal(await k.stock(p), 10, 'asking moves nothing');

  const sent = k.saved(await k.send([[p, 7]], { request_id: asked.id })); // not what was asked for
  assert.deepEqual([sent.id, sent.status, sent.undo], [asked.id, 'in_transit', null]);
  assert.deepEqual(sent.items, [{ product_id: p, name: sent.items[0].name, quantity: 7, short: 0, on_hand: 3,
    lots: [{ lot: 'OLD', expiry: GOOD, quantity: 4 }, { lot: 'NEW', expiry: LATER, quantity: 3 }] }]);
  assert.deepEqual([await k.stock(p), await k.stock(p, k.ids.storeB)], [3, 0]);
  await k.whole(p);

  const got = k.saved(await k.receive(asked.id, [[p, 7]]));
  assert.deepEqual([got.id, got.status], [asked.id, 'received']);
  const { quantity, sent: was, received, missing, extra, on_hand } = got.items[0];
  assert.deepEqual({ quantity, was, received, missing, extra, on_hand }, { quantity: 7, was: 7, received: 7, missing: 0, extra: 0, on_hand: 7 });
  assert.deepEqual(await k.lots(p), [`4 OLD ${GOOD}`, `3 NEW ${LATER}`]);
  await k.whole(p);

  const done = await k.details('b', asked.id);
  assert.deepEqual([done.status, done.sent_by, done.received_by, done.items[0].sent, done.on_the_way, done.actions], ['received', 'staff-a', 'staff-b', 7, 0, []]);
  assert.deepEqual(done.timeline.map((e) => [e.what, e.by]), [['requested', 'staff-b'], ['sent', 'staff-a'], ['received', 'staff-b']]);
});

test('a request is not needed to send, and staff ask and send only for their own site', async () => {
  const p = await k.product(8);
  k.saved(await k.send([[p, 3]]));
  await k.whole(p);
  const { storeA, storeB } = k.ids;
  const ask = (who, body) => k.t.call(k.token[who], 'POST', '/transfers/request', { items: [{ product_id: p, quantity: 1 }], ...body });
  assert.equal((await ask('b', { from_location_id: storeA })).body.data.to.id, storeB, 'into their own site');
  k.no(await ask('b', { from_location_id: storeB, to_location_id: storeA }), 403, 'LOCATION_FORBIDDEN');
  k.no(await ask('admin', { from_location_id: storeA }), 400, 'INVALID_SITE');
  k.no(await ask('admin', { from_location_id: storeA, to_location_id: storeA }), 400, 'INVALID_SITE');
  k.no(await ask('admin', { from_location_id: 9999, to_location_id: storeA }), 400, 'INVALID_SITE');
  for (const items of [[], undefined, [{ product_id: p, quantity: 0 }], [{ product_id: p, quantity: 1.5 }], [{ product_id: 'x', quantity: 1 }]]) {
    assert.equal((await ask('admin', { from_location_id: storeA, to_location_id: storeB, items })).status, 400, JSON.stringify(items));
  }
  assert.equal((await ask('boss', { from_location_id: storeA, to_location_id: storeB })).status, 403);
  k.refused(await k.send([[p, 1]], { by: 'b' }), 'LOCATION_FORBIDDEN');
  k.refused(await k.send([[p, 1]], { to: storeA }), 'INVALID_SITE');
  k.refused(await k.send([[p, 1]], { to: 9999 }), 'INVALID_SITE');
  k.refused(await k.send([[p, 1]], { by: 'boss' }), 'NOT_ALLOWED');
  const twice = (await ask('admin', { from_location_id: storeA, to_location_id: storeB, items: [{ product_id: p, quantity: 1 }, { product_id: p, quantity: 2 }] })).body.data;
  assert.deepEqual(twice.items.map((i) => i.requested), [3]);
});

test('sending asks what a stock out asks: enough, not expired, the barcode of a controlled product', async () => {
  const p = await k.product({ OLD: [4, addDays(TODAY, -3)], NEW: [6, GOOD] });
  k.refused(await k.send([[p, 7]]), 'NOT_ENOUGH', { left: 6, product_id: p });
  k.refused(await k.send([[p, 1, { lot: 'OLD' }]]), 'EXPIRED_LOT');
  assert.deepEqual(k.saved(await k.send([[p, 6]])).items[0].lots, [{ lot: 'NEW', expiry: GOOD, quantity: 6 }]);
  await k.whole(p);

  const c = await k.product({ L1: [9, GOOD] }, { controlled: true });
  await k.rows(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, '04006381333931')`, [c]);
  k.refused(await k.send([[c, 2]]), 'BARCODE_REQUIRED');
  const { id } = k.saved(await k.send([[c, 2, { code: '4006381333931' }]]));
  k.refused(await k.receive(id, [[c, 2]]), 'BARCODE_REQUIRED');
  k.saved(await k.receive(id, [[c, 2, { code: '4006381333931' }]]));
  const off = await k.send([[c, 2]], later);
  assert.deepEqual([off.status, off.reviews], ['review', ['no_barcode']]);
  assert.deepEqual((await k.receive(off.record.id, [[c, 2]], later)).reviews, ['no_barcode']);
  const [review] = await k.reviews(off);
  assert.equal(review.transfer_id, off.record.id);
  await k.whole(c);
});

test('one person cannot send and receive, nor send what they asked for, unless an admin says why', async () => {
  const p = await k.product(20);
  const { id } = k.saved(await k.send([[p, 5]], { by: 'admin' }));
  assert.deepEqual([(await k.details('admin', id)).actions, (await k.details('admin2', id)).actions], [['override', 'cancel'], ['receive', 'cancel']]);
  k.refused(await k.receive(id, [[p, 5]], { by: 'admin' }), 'SAME_PERSON');
  k.refused(await k.receive(id, [[p, 5]], { by: 'admin', override_reason: '  ' }), 'SAME_PERSON');
  assert.equal(await statusOf(id), 'in_transit');
  k.saved(await k.receive(id, [[p, 5]], { by: 'admin', override_reason: 'Alone today' }));
  assert.deepEqual((await k.rows('SELECT override_by, override_reason FROM invex.transfers WHERE id = $1', [id]))[0], { override_by: k.people.admin, override_reason: 'Alone today' });
  assert.equal((await k.details('admin', id)).timeline.at(-1).reason, 'Alone today');
  await k.whole(p);

  // Staff who moved to the other site meanwhile: no reason of their own helps.
  const own = k.saved(await k.send([[p, 2]], { by: 'a2' }));
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a2, k.ids.storeB]);
  assert.deepEqual((await k.details('a2', own.id)).actions, []);
  k.refused(await k.receive(own.id, [[p, 2]], { by: 'a2' }), 'SAME_PERSON');
  k.refused(await k.receive(own.id, [[p, 2]], { by: 'a2', override_reason: 'Please' }), 'SAME_PERSON');
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a2, k.ids.storeA]);

  const asked = await k.request([[p, 1]], { by: 'admin' });
  assert.deepEqual(asked.actions, ['decline', 'withdraw']);
  k.refused(await k.send([[p, 1]], { by: 'admin', request_id: asked.id }), 'OWN_REQUEST');
  k.saved(await k.send([[p, 1]], { by: 'a', request_id: asked.id }));
  await k.whole(p);
});

test('the database itself says no to it', async () => {
  const { storeA, storeB } = k.ids;
  const { a, b, admin, boss } = k.people;
  const insert = (row) => { const cols = { from_location_id: storeA, to_location_id: storeB, ...row };
    return k.db.query(`INSERT INTO invex.transfers (${Object.keys(cols)}) VALUES (${Object.keys(cols).map((_, i) => `$${i + 1}`)}) RETURNING id`, Object.values(cols)); };
  const now = new Date();
  const got = { status: 'received', sent_by: a, sent_at: now, received_by: a, received_at: now };
  await assert.rejects(insert(got), /transfers_same_person_check/);
  await assert.rejects(insert({ ...got, override_by: admin }), /transfers_same_person_check/);
  await assert.rejects(insert({ ...got, override_by: admin, override_reason: ' ' }), /transfers_same_person_check/);
  await assert.rejects(insert({ ...got, override_reason: 'No admin' }), /transfers_same_person_check/);
  for (const nobody of [a, b, boss]) await assert.rejects(insert({ ...got, override_by: nobody, override_reason: 'x' }), /Only an admin/);
  await assert.rejects(insert({ status: 'in_transit', requested_by: a, requested_at: now, sent_by: a, sent_at: now }), /transfers_own_request_check/);
  // Somebody unknown can be the same person.
  for (const one of [{ sent_by: null }, { received_by: null }, { sent_by: null, received_by: null }]) await assert.rejects(insert({ ...got, received_by: b, ...one }), /transfers_same_person_check/);
  for (const one of [{ sent_by: null }, { requested_by: null }]) {
    await assert.rejects(insert({ status: 'in_transit', requested_by: a, requested_at: now, sent_by: b, sent_at: now, ...one }), /transfers_own_request_check/);
  }
  await assert.rejects(insert({ status: 'requested', requested_by: a, requested_at: now, to_location_id: storeA }), /transfers_sites_check/);
  await assert.rejects(insert({ status: 'in_transit' }), /transfers_sent_check/);
  await assert.rejects(insert({ status: 'received', sent_by: a, sent_at: now }), /transfers_received_check/);
  const { rows: [{ id }] } = await insert({ status: 'in_transit', sent_by: a, sent_at: now });
  await assert.rejects(k.db.query(`UPDATE invex.transfers SET status = 'received', received_by = sent_by, received_at = now() WHERE id = $1`, [id]), /transfers_same_person_check/);
  await assert.rejects(k.db.query(`INSERT INTO invex.transfer_items (transfer_id, product_id, sent, received) VALUES ($1, $2, 3, 4)`, [id, k.ids.widget]), /transfer_items_check/);
  await k.db.query('DELETE FROM invex.transfers WHERE id = $1', [id]);
});

test('less arrived: what did is in stock, the rest stays open until an admin decides each one', async () => {
  const [found, returned, lost, fine] = [await k.product({ L1: [10, GOOD] }), await k.product({ L1: [10, GOOD], L2: [5, LATER] }), await k.product(10), await k.product(10)];
  const all = [found, returned, lost, fine];
  const { id } = k.saved(await k.send([[found, 6], [returned, 12], [lost, 5], [fine, 1]]));
  const got = k.saved(await k.receive(id, [[found, 4], [returned, 9], [fine, 1]])); // `lost` is not on the list: none of it came
  assert.equal(got.status, 'short');
  assert.deepEqual(got.items.map((i) => [i.product_id, i.quantity, i.sent, i.received, i.missing]), [[found, 4, 6, 4, 2], [returned, 9, 12, 9, 3], [fine, 1, 1, 1, 0], [lost, 0, 5, 0, 5]]);
  for (const p of all) await k.whole(p);
  assert.deepEqual([(await k.details('b', id)).on_the_way, (await k.details('admin', id)).actions, (await k.details('b', id)).actions], [10, ['resolve'], []]);

  const say = (items, who = 'admin') => k.step(who, id, 'resolve', { items: items.map(([product_id, outcome]) => ({ product_id, outcome })) });
  assert.equal((await say([[found, 'found']], 'a')).status, 403);
  for (const wrong of [[[found, 'eaten']], [], [[found, 'found'], [found, 'lost']]]) assert.equal((await say(wrong)).status, 400, JSON.stringify(wrong));
  k.no(await say([[fine, 'lost']]), 409, 'ALREADY_RESOLVED');
  const first = (await say([[found, 'found'], [returned, 'returned']])).body.data;
  assert.deepEqual([first.status, first.on_the_way], ['short', 5]);
  assert.deepEqual([await k.stock(found, k.ids.storeB), await k.stock(found)], [6, 4]);
  assert.deepEqual([await k.stock(returned, k.ids.storeB), await k.stock(returned)], [9, 6]);
  assert.deepEqual([await k.lots(found), await k.lots(returned, k.ids.storeA)], [[`6 L1 ${GOOD}`], [`1 L1 ${GOOD}`, `5 L2 ${LATER}`]]);
  k.no(await say([[found, 'lost'], [lost, 'lost']]), 409, 'ALREADY_RESOLVED');
  const last = (await say([[lost, 'lost']])).body.data;
  assert.deepEqual([last.status, last.on_the_way], ['received', 0]);
  assert.deepEqual(last.items.map((i) => [i.product_id, i.missing, i.outcome]).sort(([x], [y]) => x - y), [[found, 2, 'found'], [returned, 3, 'returned'], [lost, 5, 'lost'], [fine, 0, null]].sort(([x], [y]) => x - y));
  assert.deepEqual(last.timeline.slice(-3).map((e) => [e.what, e.by]).sort(), [['found', 'manager'], ['lost', 'manager'], ['returned', 'manager']]);
  k.no(await say([[lost, 'found']]), 409, 'ALREADY_RESOLVED');
  for (const p of all) await k.whole(p);
});

test('nothing arrived at all, and more arrived than was sent', async () => {
  const p = await k.product({ L1: [10, GOOD] });
  const none = k.saved(await k.send([[p, 3]]));
  assert.equal(k.saved(await k.receive(none.id, [])).status, 'short');
  await k.whole(p);
  for (const live of [true, false]) {
    const { id } = k.saved(await k.send([[p, 2]]));
    const r = await k.receive(id, [[p, 5]], { live });
    assert.deepEqual([r.status, r.reviews, r.record.status], ['review', ['transfer_difference'], 'received']);
    const { sent, received, extra, quantity } = r.record.items[0];
    assert.deepEqual({ sent, received, extra, quantity }, { sent: 2, received: 2, extra: 3, quantity: 5 });
    const [review] = await k.reviews(r);
    assert.deepEqual([review.quantity, review.details.counted, review.details.sent, review.transfer_id], [3, 5, 2, id]);
    assert.equal((await k.decide(review.id, { action: 'checked' })).status, 200);
    await k.whole(p);
  }
});

test('a product that is not in it is refused by name, and later kept for an admin', async () => {
  const [p, other] = [await k.product(5), await k.product(5)];
  const { id } = k.saved(await k.send([[p, 2]]));
  const no = k.refused(await k.receive(id, [[p, 2], [other, 1]]), 'NOT_IN_TRANSFER', { item: 1, product_id: other });
  const [{ name }] = await k.rows('SELECT name FROM invex.products WHERE id = $1', [other]);
  assert.match(no.message, new RegExp(name));
  const r = await k.receive(id, [[p, 2], [other, 1]], later);
  assert.deepEqual([r.status, r.reviews, r.record.status], ['review', ['transfer_difference'], 'received']);
  const [review] = await k.reviews(r);
  assert.deepEqual([review.product_id, review.quantity, review.details.sent, review.details.product_name], [other, 1, 0, name]);
  await k.whole(p);
  await k.whole(other);
});

test('lots at the other side: the same one, a new one, and one with another date', async () => {
  const p = await k.product({ SAME: [5, GOOD], OTHER: [5, LATER] });
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 2)', [p, k.ids.storeB]);
  await k.rows(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date, is_deleted) VALUES ($1, $2, 'same', 1, $3, FALSE), ($1, $2, 'OTHER', 1, $3, FALSE)`, [p, k.ids.storeB, GOOD]);
  const { id } = k.saved(await k.send([[p, 10]]));
  k.saved(await k.receive(id, [[p, 10]]));
  assert.deepEqual((await k.lots(p)).sort(), [`1 OTHER ${GOOD}`, `5 OTHER (${LATER}) ${LATER}`, `6 same ${GOOD}`].sort());
  assert.equal(await k.stock(p, k.ids.storeB), 12);
  assert.deepEqual(await k.rows('SELECT * FROM invex.vw_batch_drift WHERE product_id = $1', [p]), []);
  // The missing pieces are from the lot that was not counted.
  const q = await k.product({ ONE: [3, GOOD], TWO: [3, LATER] });
  const two = k.saved(await k.send([[q, 6]]));
  k.saved(await k.receive(two.id, [[q, 1, { lot: 'one' }], [q, 3, { lot: 'TWO' }]]));
  assert.deepEqual(await k.lots(q), [`1 ONE ${GOOD}`, `3 TWO ${LATER}`]);
  await k.whole(q);
});

test('cancel: an admin asks, the sender says it is back, and the same lots have it again', async () => {
  const p = await k.product({ L1: [3, GOOD], L2: [5, LATER] });
  const { id } = k.saved(await k.send([[p, 5]]));
  assert.equal((await k.step('a', id, 'cancel', { reason: 'x' })).status, 403);
  k.no(await k.step('admin', id, 'cancel', {}), 400, 'REASON_REQUIRED');
  k.no(await k.step('a', id, 'confirm-back'), 409, 'NOT_CANCELLING');
  assert.equal((await k.step('admin', id, 'cancel', { reason: 'Wrong site' })).body.data.status, 'cancelling');
  assert.equal(await k.stock(p), 3, 'not back before somebody has seen it');
  await k.whole(p);
  k.refused(await k.receive(id, [[p, 5]]), 'TRANSFER_CANCELLED');
  assert.equal((await k.step('b', id, 'confirm-back')).status, 403, 'only at the sending site');
  assert.deepEqual((await k.details('a', id)).actions, ['confirm_back']);
  const back = (await k.step('a', id, 'confirm-back')).body.data;
  assert.deepEqual([back.status, back.on_the_way, back.timeline.map((e) => [e.what, e.reason])], ['cancelled', 0, [['sent', null], ['cancelled', 'Wrong site'], ['confirmed_back', null]]]);
  assert.deepEqual(await k.lots(p, k.ids.storeA), [`3 L1 ${GOOD}`, `5 L2 ${LATER}`]);
  k.no(await k.step('a', id, 'confirm-back'), 409, 'TRANSFER_CANCELLED');
  k.no(await k.step('admin', id, 'cancel', { reason: 'x' }), 409, 'TRANSFER_CANCELLED');
  await k.whole(p);
});

test('a request can be declined where it was asked, and taken back by who asked', async () => {
  const p = await k.product(5);
  const one = await k.request([[p, 2]]);
  assert.equal((await k.step('b', one.id, 'decline')).status, 403);
  const no = (await k.step('a', one.id, 'decline', { reason: 'We need it' })).body.data;
  assert.deepEqual([no.status, no.timeline.at(-1).what, no.timeline.at(-1).reason], ['declined', 'declined', 'We need it']);
  k.refused(await k.send([[p, 2]], { request_id: one.id }), 'TRANSFER_DECLINED');
  k.no(await k.step('b', one.id, 'withdraw'), 409, 'TRANSFER_DECLINED');

  const two = await k.request([[p, 2]]);
  k.no(await k.step('b2', two.id, 'withdraw'), 403, 'NOT_YOURS');
  k.no(await k.step('admin', two.id, 'cancel', { reason: 'x' }), 409, 'NOT_SENT');
  k.refused(await k.receive(two.id, [[p, 2]]), 'NOT_SENT');
  assert.equal((await k.step('b', two.id, 'withdraw')).body.data.status, 'cancelled');
  assert.equal((await k.step('admin', (await k.request([[p, 1]])).id, 'withdraw')).body.data.status, 'cancelled');
  k.refused(await k.send([[p, 2]], { request_id: two.id }), 'TRANSFER_CANCELLED');
  k.no(await k.step('a', 999999, 'decline'), 404, 'TRANSFER_NOT_FOUND');
  assert.equal((await k.step('a', 'x', 'decline')).status, 400);
  await k.whole(p);
});

test('reverse: the pieces go back to the same lots, both transfers stay, and only once', async () => {
  const p = await k.product({ L1: [3, GOOD], L2: [5, LATER] });
  const q = await k.product(6);
  const { id } = k.saved(await k.send([[p, 5], [q, 4]]));
  k.no(await k.step('admin', id, 'reverse', { reason: 'x' }), 409, 'ALREADY_SENT');
  k.saved(await k.receive(id, [[p, 4], [q, 3]]));
  k.no(await k.step('admin', id, 'reverse', { reason: 'x' }), 409, 'ALREADY_RECEIVED');
  await k.step('admin', id, 'resolve', { items: [{ product_id: p, outcome: 'found' }, { product_id: q, outcome: 'lost' }] });
  assert.equal((await k.step('b', id, 'reverse', { reason: 'x' })).status, 403);
  k.no(await k.step('admin', id, 'reverse', { reason: ' ' }), 400, 'REASON_REQUIRED');
  const back = (await k.step('admin', id, 'reverse', { reason: 'Not needed' })).body.data;
  assert.deepEqual([back.reversal_of, back.status, back.from.name, back.to.name, back.items.map((i) => i.received)], [id, 'received', 'Store B', 'Store A', [5, 3]]);
  assert.deepEqual([await k.lots(p, k.ids.storeA), await k.stock(p, k.ids.storeB), await k.stock(q), await k.stock(q, k.ids.storeB)], [[`3 L1 ${GOOD}`, `5 L2 ${LATER}`], 0, 5, 0]);
  const old = await k.details('admin', id);
  assert.deepEqual([old.status, old.reversed_by, old.timeline.at(-1).what, old.timeline.at(-1).reason], ['reversed', back.id, 'reversed', 'Not needed']);
  k.no(await k.step('admin', id, 'reverse', { reason: 'x' }), 409, 'ALREADY_REVERSED');
  k.no(await k.step('admin', back.id, 'reverse', { reason: 'x' }), 409, 'CANNOT_REVERSE');
  await k.whole(p);
  await k.whole(q);

  // Something was used since.
  const used = k.saved(await k.send([[p, 4]]));
  k.saved(await k.receive(used.id, [[p, 4]]));
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 1 }] }, { by: 'b', site: k.ids.storeB }));
  k.no(await k.step('admin', used.id, 'reverse', { reason: 'x' }), 409, 'ALREADY_USED');
  assert.equal(await statusOf(used.id), 'received');
  await k.whole(p, -1);
});

test('Undo is not for transfers', async () => {
  const p = await k.product(5);
  const { id } = k.saved(await k.send([[p, 2]]));
  for (const who of ['a', 'admin']) k.no(await k.t.call(k.token[who], 'POST', `/records/transfer/transfer-${id}/undo`, {}), 409, 'CANNOT_UNDO');
  const row = (await k.t.call(k.token.a, 'GET', '/records?kind=transfer')).body.data.find((r) => r.transfer_id === id);
  assert.deepEqual([row.id, row.can_undo, row.status, row.items[0].quantity, row.location_name, row.to_location_name], [`transfer-${id}`, false, 'saved', 2, 'Store A', 'Store B']);
  await k.step('admin', id, 'cancel', { reason: 'Wrong one' });
  await k.step('a', id, 'confirm-back');
  const gone = (await k.t.call(k.token.a, 'GET', '/records?kind=transfer')).body.data.find((r) => r.transfer_id === id);
  assert.deepEqual([gone.status, gone.undone_by, gone.undo_reason], ['undone', 'manager', 'Wrong one']);
});

test('two at once: one wins, the other is told, and no piece is counted twice', async () => {
  const p = await k.product({ L1: [60, GOOD] });
  const race = async (jobs, codes) => {
    const results = await Promise.all(jobs.map((job) => job()));
    const won = results.filter((r) => r.status === 'saved' || r.status === 200);
    assert.equal(won.length, 1, JSON.stringify(results.map((r) => r.code ?? r.body?.code ?? r.status)));
    for (const r of results) if (!won.includes(r)) assert.ok(codes.includes(r.code ?? r.body?.code), JSON.stringify(r.body ?? r));
    await k.whole(p);
  };
  for (let round = 0; round < 5; round += 1) {
    const { id: request_id } = await k.request([[p, 4]]);
    await race([() => k.send([[p, 4]], { request_id }), () => k.send([[p, 4]], { request_id, by: 'a2' }), () => k.send([[p, 4]], { request_id, by: 'admin' })], ['ALREADY_SENT']);
    await race([() => k.receive(request_id, [[p, 3]]), () => k.receive(request_id, [[p, 2]], { by: 'b2' })], ['ALREADY_RECEIVED']);
    const say = (outcome) => () => k.step('admin', request_id, 'resolve', { items: [{ product_id: p, outcome }] });
    await race([say('found'), say('returned'), say('lost')], ['ALREADY_RESOLVED']);
    await race([1, 2, 3].map(() => () => k.step('admin', request_id, 'reverse', { reason: 'x' })), ['ALREADY_REVERSED']);

    const { id } = k.saved(await k.send([[p, 4]]));
    await race([() => k.receive(id, [[p, 4]]), () => k.step('admin', id, 'cancel', { reason: 'x' })], ['ALREADY_RECEIVED', 'TRANSFER_CANCELLED']);
    if (await statusOf(id) === 'cancelling') await race([1, 2].map(() => () => k.step('a', id, 'confirm-back')), ['TRANSFER_CANCELLED']);
    const asked = await k.request([[p, 1]]);
    await race([() => k.send([[p, 1]], { request_id: asked.id }), () => k.step('b', asked.id, 'withdraw'), () => k.step('a2', asked.id, 'decline')], ['ALREADY_SENT', 'TRANSFER_CANCELLED', 'TRANSFER_DECLINED']);
  }
  // Both sites work with the same products at the same moment: nothing hangs.
  const more = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? k.send([[p, 1]], { by: 'a' }) : k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 1 }] }, { by: 'a2', site: k.ids.storeA }))));
  assert.ok(more.every((r) => ['saved', 'refused'].includes(r.status)));
  await k.whole(p, -more.filter((r) => r.status === 'saved' && r.record.kind === 'stock_out').length);
});

test('a repeat of the same submission changes nothing', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  const key = () => ({ id: randomUUID(), made_at: new Date().toISOString() });
  const one = key();
  const first = await k.send([[p, 5]], one);
  const again = await k.send([[p, 5]], one);
  assert.deepEqual([again.duplicate, again.record], [true, first.record]);
  const two = key();
  const count = await k.receive(first.record.id, [[p, 3]], two);
  assert.deepEqual((await k.receive(first.record.id, [[p, 3]], two)).record, count.record);
  const headers = { 'Idempotency-Key': randomUUID() };
  const body = { items: [{ product_id: p, outcome: 'found' }] };
  assert.equal((await k.step('admin', first.record.id, 'resolve', body, headers)).status, 200);
  const repeat = await k.step('admin', first.record.id, 'resolve', body, headers);
  assert.deepEqual([repeat.status, repeat.body.duplicate], [200, true], repeat.text);
  assert.deepEqual([await k.stock(p), await k.stock(p, k.ids.storeB)], [15, 5]);
  const h2 = { 'Idempotency-Key': randomUUID() };
  await k.step('admin', first.record.id, 'reverse', { reason: 'x' }, h2);
  assert.equal((await k.step('admin', first.record.id, 'reverse', { reason: 'x' }, h2)).body.duplicate, true);
  assert.equal((await k.rows('SELECT count(*)::int AS n FROM invex.transfers WHERE reversal_of = $1', [first.record.id]))[0].n, 1);
  await k.whole(p);
});

test('without an answer: the device asks what became of it, and one that was not saved never is', async () => {
  const p = await k.product();
  const settle = async (who, id) => { const r = await k.t.call(k.token[who], 'POST', '/sync/settle', { id }); assert.equal(r.status, 200, r.text); return r.body; };
  const ids = () => ({ id: randomUUID() });
  const never = ids();
  assert.deepEqual(await settle('a', never.id), { success: true, saved: false, record: null });
  k.refused(await k.send([[p, 4]], never), 'ID_TAKEN');
  assert.equal(await k.stock(p), 10);
  const sending = await k.send([[p, 4]]);
  assert.deepEqual((await settle('a', sending.id)).record, sending);
  assert.deepEqual(await settle('b', sending.id), { success: true, saved: false, record: null }, 'not theirs');

  const { id } = k.saved(sending);
  const lost = ids();
  assert.equal((await settle('b', lost.id)).saved, false);
  k.refused(await k.receive(id, [[p, 4]], lost), 'ID_TAKEN');
  assert.deepEqual([await statusOf(id), await k.stock(p, k.ids.storeB)], ['in_transit', 0]);
  // Asked while the count is being saved: one of the two is first, and both answers agree.
  const count = ids();
  const [first, asked] = await Promise.all([k.receive(id, [[p, 3]], count), settle('b', count.id)]);
  assert.equal(asked.saved, first.status === 'saved', JSON.stringify([first, asked]));
  if (!asked.saved) { k.refused(first, 'ID_TAKEN'); k.saved(await k.receive(id, [[p, 3]])); }
  k.refused(await k.receive(id, [[p, 3]]), 'ALREADY_RECEIVED');
  assert.equal(await k.stock(p, k.ids.storeB), 3);
  await k.whole(p);
});

test('left on a device by somebody else: sendings and counts are held up to the limit, once each', async (ctx) => {
  const { HANDOVER } = require('../../backend/models/sessionModel');
  const p = await k.product();
  const { id } = k.saved(await k.send([[p, 4]]));
  const { storeA, storeB } = k.ids;
  const record = (kind, location_id, data) => ({ id: randomUUID(), v: 1, kind, location_id, made_at: new Date().toISOString(), live: false, data });
  const handOver = (from, records) => k.t.call(k.token.b2, 'POST', '/sync/handover', { device_time: new Date().toISOString(), records, from_user_id: k.people[from] });
  const all = HANDOVER.records;
  HANDOVER.records = 2;
  ctx.after(() => { HANDOVER.records = all; });
  const sending = record('transfer_send', storeA, { to_location_id: storeB, items: [{ product_id: p, quantity: 2 }] });
  const count = record('transfer_receive', storeB, { transfer_id: id, items: [{ product_id: p, quantity: 4 }] });
  assert.equal((await handOver('a', [sending])).status, 200);
  assert.equal((await handOver('b', [count])).status, 200);
  k.no(await handOver('b', [record('transfer_receive', storeB, count.data)]), 429, 'TOO_MANY_HELD');
  assert.deepEqual((await handOver('b', [count])).body.results, [{ id: count.id, status: 'held', duplicate: true }]);
  assert.deepEqual([await statusOf(id), await k.stock(p), await k.stock(p, storeB)], ['in_transit', 6, 0]);
  for (const one of [sending, count]) assert.equal((await k.decide((await k.reviews(one))[0].id, { action: 'apply' })).status, 200);
  assert.deepEqual([await statusOf(id), await k.stock(p), await k.stock(p, storeB)], ['received', 4, 4]);
  await k.whole(p);
});

test('made without a connection: more sent than Invex has', async () => {
  const p = await k.product({ L1: [4, GOOD], OLD: [2, addDays(TODAY, -5)] });
  const r = await k.send([[p, 9]], later);
  assert.deepEqual([r.status, r.reviews.sort(), r.record.items[0].short], ['review', ['expired_lot', 'short'], 3]);
  await k.whole(p);
  // Everything that was really in the box is counted; what Invex did not know about is for an admin.
  const got = await k.receive(r.record.id, [[p, 9]], later);
  assert.deepEqual([got.record.status, got.record.items[0].received, got.record.items[0].extra], ['received', 6, 3]);
  await k.whole(p);
  // Also when Invex thought there was nothing at all.
  const empty = await k.product(0);
  const none = await k.send([[empty, 2]], later);
  assert.equal(none.record.status, 'in_transit');
  assert.deepEqual((await k.details('a', none.record.id)).items.map((i) => i.sent), [0]);
  assert.deepEqual((await k.receive(none.record.id, [[empty, 2]], later)).reviews, ['transfer_difference']);
  await k.whole(empty);
});

test('made without a connection: what cannot be saved waits for an admin, and is never thrown away', async () => {
  const p = await k.product({ L1: [30, GOOD] });
  const held = (r, code) => { assert.deepEqual([r.status, r.code], ['held', code], JSON.stringify(r)); return r; };
  const reviewOf = async (r) => (await k.reviews(r)).find((x) => x.kind === 'held');

  // The same request sent from two devices: two parcels, or one written down twice. The admin says which.
  const asked = await k.request([[p, 3]]);
  k.saved(await k.send([[p, 3]], { request_id: asked.id, ...later }));
  const second = held(await k.send([[p, 2]], { by: 'a2', request_id: asked.id, ...later }), 'ALREADY_SENT');
  assert.equal(await k.stock(p), 27);
  const applied = (await k.decide((await reviewOf(second)).id, { action: 'apply' })).body.result;
  assert.notEqual(applied.record.id, asked.id);
  assert.equal(await k.stock(p), 25);
  const mine = held(await k.send([[p, 1]], { by: 'admin', request_id: (await k.request([[p, 1]], { by: 'admin' })).id, ...later }), 'OWN_REQUEST');
  const own = (await k.decide((await reviewOf(mine)).id, { action: 'apply' }, 'admin2')).body.result;
  assert.equal((await k.details('admin', own.record.id)).requested_by, null);
  await k.whole(p);

  // Counted by two people.
  const { id } = applied.record;
  k.saved(await k.receive(id, [[p, 2]], later));
  const twice = held(await k.receive(id, [[p, 1]], { by: 'b2', ...later }), 'ALREADY_RECEIVED');
  k.no(await k.decide((await reviewOf(twice)).id, { action: 'apply' }), 409, 'ALREADY_RECEIVED');
  assert.equal((await k.decide((await reviewOf(twice)).id, { action: 'refuse', note: 'Counted already' })).status, 200);

  // The same person: only with an admin's reason, and it is that admin who answers for it.
  const alone = k.saved(await k.send([[p, 4]], { by: 'admin' }));
  const same = held(await k.receive(alone.id, [[p, 4]], { by: 'admin', ...later }), 'SAME_PERSON');
  const review = await reviewOf(same);
  assert.deepEqual([review.reason, review.transfer_id], ['same_person', alone.id]);
  k.no(await k.decide(review.id, { action: 'apply' }, 'admin2'), 403, 'SAME_PERSON');
  assert.equal((await k.decide(review.id, { action: 'apply', override_reason: 'Known' }, 'admin2')).status, 200);
  const [row] = await k.rows('SELECT status, received_by, override_by, override_reason FROM invex.transfers WHERE id = $1', [alone.id]);
  assert.deepEqual(row, { status: 'received', received_by: k.people.admin, override_by: k.people.admin2, override_reason: 'Known' });
  // A reason that came with the record of somebody who is no admin counts for nothing.
  const sly = k.saved(await k.send([[p, 1]], { by: 'a2' }));
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a2, k.ids.storeB]);
  const trick = held(await k.receive(sly.id, [[p, 1]], { by: 'a2', override_reason: 'Trust me', ...later }), 'SAME_PERSON');
  k.no(await k.decide((await reviewOf(trick)).id, { action: 'apply' }), 403, 'SAME_PERSON');
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a2, k.ids.storeA]);

  // Counted while an admin cancelled it: the admin can still take the count.
  const late = k.saved(await k.send([[p, 2]]));
  await k.step('admin', late.id, 'cancel', { reason: 'Lost?' });
  const arrived = held(await k.receive(late.id, [[p, 2]], later), 'TRANSFER_CANCELLED');
  assert.equal((await k.decide((await reviewOf(arrived)).id, { action: 'apply' })).status, 200);
  assert.equal(await statusOf(late.id), 'received');
  await k.whole(p);
});

test('made without a connection: a count that names the record of the sending', async () => {
  const p = await k.product(9);
  const send_id = randomUUID();
  const early = await k.receive(undefined, [[p, 3]], { by: 'b', send_id, ...later });
  assert.deepEqual([early.status, early.code], ['held', 'TRANSFER_NOT_FOUND']);
  k.saved(await k.send([[p, 3]], { id: send_id, ...later }));
  assert.equal((await k.decide((await k.reviews(early))[0].id, { action: 'apply' })).status, 200);
  await k.whole(p);
  // From one device, in order: nothing waits.
  const next = randomUUID();
  k.saved(await k.send([[p, 2]], { id: next, ...later }));
  assert.equal(k.saved(await k.receive(undefined, [[p, 2]], { send_id: next, ...later })).status, 'received');
  assert.equal(await k.stock(p, k.ids.storeB), 5);
  await k.whole(p);
});

test('a transfer of other sites is not there, whoever forges its number', async () => {
  const p = await k.product(5);
  const [{ id: third }] = await k.rows(`INSERT INTO invex.locations (name, code, type) VALUES ('Store C', 'C', 'store') RETURNING id`);
  const { id } = k.saved(await k.send([[p, 2]], { to: third }));
  k.no(await k.t.call(k.token.b, 'GET', `/transfers/${id}`), 404, 'TRANSFER_NOT_FOUND');
  k.refused(await k.receive(id, [[p, 2]]), 'TRANSFER_NOT_FOUND');
  k.refused(await k.receive(id, [[p, 2]], { by: 'admin' }), 'TRANSFER_NOT_FOUND');
  for (const action of ['decline', 'withdraw', 'confirm-back']) k.no(await k.step('b', id, action), 404, 'TRANSFER_NOT_FOUND');
  assert.equal((await k.t.call(k.token.b, 'GET', '/transfers')).body.data.some((x) => x.id === id), false);
  k.saved(await k.receive(id, [[p, 2]], { by: 'admin', site: third }));
  await k.whole(p);
  await k.rows('UPDATE invex.locations SET is_deleted = TRUE WHERE id = $1', [third]);
});

test('the list: by state, by site, with a number for the badge', async () => {
  const p = await k.product(9);
  const list = async (who, q = '') => (await k.t.call(k.token[who], 'GET', `/transfers?limit=200${q}`)).body;
  const toDo = async (who) => (await k.t.call(k.token[who], 'GET', '/transfers/count')).body.data.to_do;
  const [a, b, admin] = [await toDo('a'), await toDo('b'), await toDo('admin')];
  const asked = await k.request([[p, 1]]);
  assert.deepEqual([await toDo('a'), await toDo('b')], [a + 1, b]);
  const { id } = k.saved(await k.send([[p, 2]]));
  assert.deepEqual([await toDo('a'), await toDo('b')], [a + 1, b + 1]);
  const two = await list('b', '&status=requested,in_transit');
  assert.ok(two.data.every((x) => ['requested', 'in_transit'].includes(x.status)));
  assert.deepEqual(two.data.slice(0, 2).map((x) => [x.id, x.actions]), [[id, ['receive']], [asked.id, ['withdraw']]]);
  assert.equal(two.total, two.data.length);
  assert.equal((await k.t.call(k.token.b, 'GET', '/transfers?status=nonsense')).status, 400);
  assert.equal((await k.t.call(k.token.b, 'GET', `/transfers?location_id=${k.ids.storeA}`)).status, 403);
  assert.equal((await list('admin', `&location_id=${k.ids.storeB}`)).total, (await list('b')).total);
  assert.deepEqual((await k.details('boss', id)).actions, []);
  k.saved(await k.receive(id, [[p, 1]]));
  assert.deepEqual([await toDo('b'), await toDo('admin')], [b, admin + 1]);
  await k.step('b', asked.id, 'withdraw');
});

test('a box travels with its label when all of it goes, and part of a box without', async () => {
  const p = await k.product({ L1: [100, GOOD] });
  const box = async (pieces) => {
    const [label] = (await k.t.call(k.token.admin, 'POST', '/labels', { product_id: p, count: 1, pieces, lot: 'L1', expiry: GOOD })).body.data;
    assert.equal((await k.sync('stock_in', { items: [{ product_id: p, label_code: label.code }] }, { by: 'a', site: k.ids.storeA })).status, 'saved');
    return label;
  };
  const now = async ({ id }) => { const [l] = await k.rows('SELECT status, pieces_left, location_id FROM invex.box_labels WHERE id = $1', [id]); return [l.status, l.pieces_left, l.location_id]; };
  const { storeA, storeB } = k.ids;
  const [whole, part, back, gone] = [await box(30), await box(30), await box(10), await box(10)];
  const { id } = k.saved(await k.send([[p, 30, { label_code: whole.code }], [p, 12, { label_code: part.code }], [p, 10, { label_code: back.code }], [p, 10, { label_code: gone.code }]]));
  assert.deepEqual([await now(whole), await now(part)], [['in_transit', 30, storeA], ['in_stock', 18, storeA]]);
  await k.whole(p, 80);
  const scan = (who, site, more) => k.t.call(k.token[who], 'POST', '/scan/code', { code: whole.code, location_id: site, ...more });
  k.no(await scan('a', storeA), 409, 'LABEL_IN_TRANSIT');
  k.no(await scan('b', storeB), 409, 'LABEL_IN_TRANSIT');
  assert.equal((await scan('b', storeB, { for: 'receive' })).body.label.id, whole.id);
  k.refused(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 1, label_code: whole.code }] }, { by: 'a', site: storeA }), 'LABEL_IN_TRANSIT');

  // 28 of the first box, all of the part, the other two boxes did not come.
  const got = k.saved(await k.receive(id, [[p, 28, { label_code: whole.code }], [p, 12]]));
  assert.deepEqual([got.status, got.items[0].missing], ['short', 22]);
  assert.deepEqual([await now(whole), await now(back)], [['in_stock', 28, storeB], ['in_transit', 10, storeA]]);
  await k.whole(p, 80);
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 28, label_code: whole.code }] }, { by: 'b', site: storeB }));
  assert.deepEqual(await now(whole), ['empty', 0, storeB]);
  await k.step('admin', id, 'resolve', { items: [{ product_id: p, outcome: 'returned' }] });
  assert.deepEqual([await now(back), await now(gone), await now(whole)], [['in_stock', 10, storeA], ['in_stock', 10, storeA], ['empty', 0, storeB]]);
  await k.whole(p, 52);

  // Cancelled, found, lost, reversed: the box is where its pieces are.
  const two = k.saved(await k.send([[p, 10, { label_code: back.code }]]));
  await k.step('admin', two.id, 'cancel', { reason: 'x' });
  await k.step('a', two.id, 'confirm-back');
  assert.deepEqual(await now(back), ['in_stock', 10, storeA]);
  const three = k.saved(await k.send([[p, 10, { label_code: back.code }]]));
  k.saved(await k.receive(three.id, []));
  await k.step('admin', three.id, 'resolve', { items: [{ product_id: p, outcome: 'found' }] });
  assert.deepEqual(await now(back), ['in_stock', 10, storeB]);
  await k.whole(p, 52);
  await k.step('admin', three.id, 'reverse', { reason: 'x' });
  assert.deepEqual(await now(back), ['in_stock', 10, storeA]);
  await k.whole(p, 52);
  const four = k.saved(await k.send([[p, 10, { label_code: gone.code }]]));
  k.saved(await k.receive(four.id, []));
  await k.step('admin', four.id, 'resolve', { items: [{ product_id: p, outcome: 'lost' }] });
  assert.deepEqual(await now(gone), ['empty', 0, storeA]);
  await k.whole(p, 52);
  // A box that was opened since stays where it is.
  const five = k.saved(await k.send([[p, 10, { label_code: back.code }], [p, 20]]));
  k.saved(await k.receive(five.id, [[p, 30]]));
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 1, label_code: back.code }] }, { by: 'b', site: storeB }));
  k.no(await k.step('admin', five.id, 'reverse', { reason: 'x' }), 409, 'ALREADY_USED');
  await k.whole(p, 51);
});

test('stock in of a product that is on its way is stopped once, and a separate delivery goes to the admin', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  const { id } = k.saved(await k.send([[p, 8]]));
  const { storeA, storeB } = k.ids;
  const bring = (more, options) => k.sync('stock_in', { items: [{ product_id: p, quantity: 4, lot: 'NEW', expiry: GOOD }], ...more }, { by: 'b', site: storeB, ...options });
  const stop = k.refused(await bring(), 'TRANSFER_ON_WAY', { item: 0, product_id: p });
  assert.deepEqual(stop.transfers.map((x) => [x.id, x.from]), [[id, { id: storeA, name: 'Store A' }]]);
  k.refused(await bring({ separate_delivery: { reason: ' ' } }), 'REASON_REQUIRED');
  k.saved(await k.sync('stock_in', { items: [{ product_id: p, quantity: 1, lot: 'L1', expiry: GOOD }] }, { by: 'a', site: storeA })); // not on its way to them

  const yes = await bring({ separate_delivery: { reason: 'From the supplier' } });
  assert.deepEqual([yes.status, yes.reviews], ['review', ['separate_delivery']]);
  const [one] = await k.reviews(yes);
  assert.deepEqual([one.details.transfers.map((x) => x.id), one.details.items.map((x) => x.quantity)], [[id], [4]]);
  assert.equal((await k.decide(one.id, { action: 'checked' })).body.code, 'INVALID_ACTION');
  assert.equal((await k.decide(one.id, { action: 'accept' })).body.data.status, 'approved');
  assert.match(k.no(await k.decide(one.id, { action: 'refuse' }), 409, 'ALREADY_DECIDED').message, / already accepted this delivery\.$/);
  await k.whole(p, 5);

  const no = await bring({}, later);
  assert.deepEqual([no.status, no.reviews], ['review', ['separate_delivery']]);
  assert.equal(await k.stock(p, storeB), 8);
  const refusal = await k.decide((await k.reviews(no))[0].id, { action: 'refuse', note: 'It was the transfer' });
  assert.deepEqual([refusal.status, refusal.body.data.status], [200, 'refused'], refusal.text);
  assert.equal(await k.stock(p, storeB), 4);
  assert.match(k.no(await k.decide((await k.reviews(no))[0].id, { action: 'accept' }), 409, 'ALREADY_DECIDED').message, / already refused this delivery\. Reason: It was the transfer$/);
  k.no(await k.t.call(k.token.admin, 'POST', `/records/stock_in/${no.record.id}/undo`, {}), 409, 'ALREADY_UNDONE');
  await k.whole(p, 5);

  // Used since: nothing changes, and the review still waits.
  const gone = await bring({ separate_delivery: { reason: 'x' } });
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 7 }] }, { by: 'b', site: storeB }));
  const [late] = await k.reviews(gone);
  k.no(await k.decide(late.id, { action: 'refuse' }), 409, 'ALREADY_USED');
  assert.equal((await k.reviews(gone))[0].status, 'waiting');
  // Undone by hand: nobody has to look any more.
  const third = await bring({ separate_delivery: { reason: 'x' } });
  assert.equal((await k.t.call(k.token.admin, 'POST', `/records/stock_in/${third.record.id}/undo`, {})).status, 200);
  assert.equal((await k.reviews(third))[0].status, 'undone');
  await k.whole(p, 5 + 4 - 7);

  k.saved(await k.receive(id, [[p, 8]]));
  k.saved(await bring());
});

test('what is on its way is not on hand: restock list, low stock and forecast', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 0)', [p, k.ids.storeB]);
  await k.rows('UPDATE invex.product_stock SET low_level = 5, fill_level = 12 WHERE product_id = $1', [p]);
  const row = async (site) => (await k.t.call(k.token.admin, 'GET', `/restock?location_id=${site}`)).body.data.find((r) => r.product.id === p);
  const { id } = k.saved(await k.send([[p, 16]]));
  const at = await row(k.ids.storeB);
  assert.deepEqual([at.on_hand, at.amount, at.state, at.transfers.map((x) => [x.id, x.from.name])], [0, 12, 'to_order', [[id, 'Store A']]]);
  assert.deepEqual([(await row(k.ids.storeA)).on_hand, (await row(k.ids.storeA)).transfers], [4, []]);
  const usage = await k.rows('SELECT location_id, on_hand, avg_daily_usage::float AS used FROM invex.vw_stock_forecast WHERE product_id = $1 ORDER BY 1', [p]);
  assert.deepEqual(usage, [{ location_id: k.ids.storeA, on_hand: 4, used: null }, { location_id: k.ids.storeB, on_hand: 0, used: null }], 'a transfer is not use');
  k.saved(await k.receive(id, [[p, 16]]));
  assert.equal(await row(k.ids.storeB), undefined);
  assert.deepEqual((await k.rows('SELECT avg_daily_usage::float AS used FROM invex.vw_stock_forecast WHERE product_id = $1', [p])).map((x) => x.used), [null, null]);
});

test('nobody knows who sent or who counted: it can be one person, so an admin allows it, with a reason', async () => {
  const p = await k.product({ L1: [20, GOOD] });
  const [front, back] = [await shareDevice(k.t, { name: 'Sends' }), await shareDevice(k.t, { name: 'Counts', site: k.ids.storeB })];
  const reviewOf = async (r) => (await k.reviews(r))[0];
  const waits = async (r, code) => { assert.deepEqual([r.status, r.code], ['held', code], JSON.stringify(r)); return (await reviewOf(r)).id; };
  // Who counted.
  const known = k.saved(await k.send([[p, 4]]));
  const counted = await waits(await k.receive(known.id, [[p, 4]], { by: null, on: back, override_reason: 'Trust me', ...later }), 'SAME_PERSON');
  assert.equal(await statusOf(known.id), 'in_transit');
  k.no(await k.decide(counted, { action: 'apply' }), 403, 'SAME_PERSON');
  assert.equal((await k.decide(counted, { action: 'apply', override_reason: 'It was B' })).status, 200);
  const saved = async (id) => (await k.rows('SELECT status, sent_by, received_by, override_by, override_reason FROM invex.transfers WHERE id = $1', [id]))[0];
  assert.deepEqual(await saved(known.id), { status: 'received', sent_by: k.people.a, received_by: null, override_by: k.people.admin, override_reason: 'It was B' });
  // Who sent.
  const parcel = await k.send([[p, 3]], { by: null, on: front, ...later });
  assert.deepEqual([parcel.status, parcel.reviews], ['review', ['person']]);
  const { id } = parcel.record;
  assert.deepEqual([(await k.details('b', id)).actions, (await k.details('admin', id)).actions, (await k.details(back.token, id)).actions], [[], ['override', 'cancel'], ['override', 'cancel']]);
  k.refused(await k.receive(id, [[p, 3]]), 'SAME_PERSON');
  k.refused(await k.receive(id, [[p, 3]], { by: 'admin' }), 'SAME_PERSON');
  k.saved(await k.receive(id, [[p, 3]], { by: 'admin', override_reason: 'Staff A sent it' }));
  assert.deepEqual(await saved(id), { status: 'received', sent_by: null, received_by: k.people.admin, override_by: k.people.admin, override_reason: 'Staff A sent it' });
  // Who sent what somebody asked for: the parcel did leave, but it is not the answer to that request.
  const asked = await k.request([[p, 2]]);
  const answer = await waits(await k.send([[p, 2]], { by: null, on: front, request_id: asked.id, ...later }), 'OWN_REQUEST');
  assert.deepEqual([await statusOf(asked.id), await k.stock(p)], ['requested', 13]);
  assert.equal((await k.decide(answer, { action: 'apply' })).status, 200);
  assert.deepEqual([await statusOf(asked.id), await k.stock(p)], ['cancelled', 11]);
  await k.whole(p);
});

test('a product or a site cannot be deleted while a transfer with it is open', async () => {
  const p = await k.product(4);
  const [{ id: site }] = await k.rows(`INSERT INTO invex.locations (name, code, type) VALUES ('Store D', 'D', 'store') RETURNING id`);
  const deleted = (what, who, id) => k.t.call(k.token[who], 'DELETE', `/${what}/${id}`);
  const stays = async (status) => {
    const product = k.no(await deleted('products', 'admin', p), 409, 'PRODUCT_IN_USE');
    assert.match(product.message, /a transfer from Store A to Store D: finish or cancel it on the Transfers page\.$/, status);
    const place = k.no(await deleted('locations', 'boss', site), 409, 'SITE_IN_USE');
    assert.deepEqual([place.transfers, place.message], [1, 'This site is still in use: 1 transfer that is not finished. Ask an admin to finish or cancel the transfers on the Transfers page.'], status);
  };
  const [{ id: asked }] = [await k.request([[p, 4]], { by: 'admin', to: site })];
  await stays('requested');
  const { id } = k.saved(await k.send([[p, 4]], { to: site, request_id: asked }));
  await stays('on its way');
  await k.step('admin', id, 'cancel', { reason: 'x' });
  await stays('coming back');
  await k.step('a', id, 'confirm-back');
  assert.equal((await k.t.call(k.token.boss, 'DELETE', `/locations/${site}`)).status, 200);
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 4 }] }, { by: 'a', site: k.ids.storeA }));
  assert.equal((await deleted('products', 'admin', p)).status, 200);
  // Asked for at the moment it is deleted.
  const q = await k.product(1);
  const r = await k.t.during('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [q],
    () => k.t.call(k.token.b, 'POST', '/transfers/request', { from_location_id: k.ids.storeA, to_location_id: k.ids.storeB, items: [{ product_id: q, quantity: 1 }] }));
  k.no(r, 409, 'PRODUCT_NOT_FOUND');
});

test('a shared device: the person whose PIN comes with it sends, receives and decides', async () => {
  const p = await k.product({ L1: [10, GOOD] });
  for (const who of ['a', 'b', 'admin']) await setPin(k.t, k.people[who], PIN);
  const [front, back] = [await shareDevice(k.t, { name: 'Front' }), await shareDevice(k.t, { name: 'Back', site: k.ids.storeB })];
  const sent = k.saved(await k.send([[p, 5]], { by: 'a', on: front }));
  k.refused(await k.receive(sent.id, [[p, 5]], { by: null, on: back }), 'WHO_REQUIRED');
  assert.deepEqual((await k.details(back.token, sent.id)).actions, ['receive', 'cancel']);
  k.saved(await k.receive(sent.id, [[p, 5]], { by: 'b', on: back }));
  const row = await k.details('admin', sent.id);
  assert.deepEqual(row.timeline.map((e) => [e.what, e.by, e.device]), [['sent', 'staff-a', 'Front'], ['received', 'staff-b', 'Back']]);

  // The PIN for a request counts for that one: its key is part of what it was given for.
  const items = [{ product_id: p, quantity: 1 }];
  const ask = async (key, about = key, headers = { 'Idempotency-Key': key }) => k.t.call(back.token, 'POST', '/transfers/request',
    { from_location_id: k.ids.storeA, items, who: await back.who(k.people.b, `transfer:request:${about}`, PIN, [back.id, k.ids.storeA, items, undefined]) }, headers);
  const [key, other] = [randomUUID(), randomUUID()];
  const first = await ask(key);
  assert.deepEqual([first.status, first.body.data?.requested_by, first.body.data?.to.id], [201, 'staff-b', k.ids.storeB], first.text);
  k.no(await ask(other, key), 400, 'PIN_UNREADABLE');
  for (const about of [key, 'undefined']) k.no(await ask(null, about, {}), 400, 'INVALID_REQUEST');
  assert.deepEqual([(await ask(key)).body.duplicate, (await k.rows('SELECT count(*)::int AS n FROM invex.transfers WHERE requested_device_id = $1', [back.id]))[0].n], [true, 1]);
  const { id } = first.body.data;
  k.no(await k.stepOn(front, 'a', id, 'decline', {}, 'transfer:1:decline'), 400, 'PIN_UNREADABLE');
  assert.equal((await k.stepOn(front, 'a', id, 'decline')).body.data.status, 'declined');
  assert.equal((await k.stepOn(front, 'a', id, 'cancel', { reason: 'x' })).status, 403);
  // An admin at the device works at its site only.
  k.refused(await k.send([[p, 1]], { by: 'admin', on: front, site: k.ids.storeB, to: k.ids.storeA }), 'LOCATION_FORBIDDEN');
  await k.whole(p);
});
