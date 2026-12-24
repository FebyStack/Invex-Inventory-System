// Transfers and the rules that every record has: which lot pieces belong to, what comes late, who made it, what was scanned,
// and what is left in a box. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { kit, PIN, TODAY, GOOD, LATER, addDays } = require('./transferKit');
const { shareDevice, setPin } = require('./pins');

let k; let front; let back; // a shared device at each site
before(async () => {
  k = await kit();
  for (const who of ['a', 'b', 'admin']) await setPin(k.t, k.people[who], PIN);
  [front, back] = [await shareDevice(k.t, { name: 'Front' }), await shareDevice(k.t, { name: 'Back', site: k.ids.storeB })];
});
after(() => k?.t.stop());
const later = { live: false };
const post = (who, url, body) => k.t.call(k.token[who], 'POST', url, body);
const heldOf = async (r) => (await k.reviews(r)).find((x) => x.kind === 'held');
const nameOf = async (id) => (await k.rows('SELECT invex.fn_product_label(name, strength) AS name FROM invex.products WHERE id = $1', [id]))[0].name;
const statusOf = async (id) => (await k.details('admin', id)).status;

// ---------------------------------------------------------------- lots

test('pieces without a date travel as such, and join what has no date there', async () => {
  const p = await k.product({ 'No date': [6, null], L1: [4, GOOD] });
  const { id } = k.saved(await k.send([[p, 7]])); // what has a date goes first
  assert.deepEqual([await k.lots(p, k.ids.storeA), await k.lots(p)], [['3 No date null'], []]);
  k.saved(await k.receive(id, [[p, 5]]));
  assert.deepEqual(await k.lots(p), [`4 L1 ${GOOD}`, '1 No date null']);
  assert.equal((await k.step('admin', id, 'resolve', { items: [{ product_id: p, outcome: 'returned' }] })).status, 200);
  assert.deepEqual(await k.lots(p, k.ids.storeA), ['5 No date null']);
  k.saved(await k.receive(k.saved(await k.send([[p, 5]])).id, [[p, 5]]));
  assert.deepEqual(await k.lots(p), [`4 L1 ${GOOD}`, '6 No date null']);
  await k.whole(p);
});

test('a lot keeps its date: one that made room for another date is there again when its pieces come back', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product({ L1: [9, GOOD] });
  const lot = async (site) => (await k.rows(`SELECT id, batch_no, quantity, expiry_date::text AS expiry, is_deleted AS hidden FROM invex.product_batches
     WHERE product_id = $1 AND location_id = $2 ORDER BY id LIMIT 1`, [p, site]))[0];
  const { id: first } = await lot(storeA);
  const ids = [];
  for (const pieces of [4, 3, 2]) ids.push(k.saved(await k.send([[p, pieces]])).id);
  k.saved(await k.sync('stock_in', { items: [{ product_id: p, quantity: 2, lot: 'L1', expiry: LATER }] }, { by: 'a', site: storeA }));
  const there = (quantity, hidden) => ({ id: first, batch_no: `L1 (${GOOD})`, quantity, expiry: GOOD, hidden });
  assert.deepEqual(await lot(storeA), there(0, true));
  // Its old name is free again: the pieces go to their own lot all the same.
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 2 }] }, { by: 'a', site: storeA }));

  await k.step('admin', ids[0], 'cancel', { reason: 'x' });
  assert.equal((await k.step('a', ids[0], 'confirm-back')).status, 200);
  assert.deepEqual(await lot(storeA), there(4, false));
  k.saved(await k.receive(ids[1], [[p, 1]]));
  assert.equal((await k.step('admin', ids[1], 'resolve', { items: [{ product_id: p, outcome: 'returned' }] })).status, 200);
  assert.deepEqual([await lot(storeA), await k.lots(p, storeA)], [there(6, false), [`6 L1 (${GOOD}) ${GOOD}`]]);

  // The same at the receiving site: what is found later joins what arrived, also when that was used up and made room.
  k.saved(await k.receive(ids[2], [[p, 1]]));
  const { id: arrived } = await lot(storeB);
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity: 2 }] }, { by: 'b', site: storeB }));
  k.saved(await k.sync('stock_in', { items: [{ product_id: p, quantity: 5, lot: 'L1', expiry: LATER }] }, { by: 'b', site: storeB }));
  assert.equal((await k.step('admin', ids[2], 'resolve', { items: [{ product_id: p, outcome: 'found' }] })).status, 200);
  assert.deepEqual(await lot(storeB), { ...there(1, false), id: arrived });
  assert.deepEqual(await k.lots(p, storeB), [`1 L1 (${GOOD}) ${GOOD}`, `5 L1 ${LATER}`]);
  await k.whole(p, 2 - 2 - 2 + 5);
});

test('a chosen lot gives all of it or the sending is refused: nothing comes from another lot', async () => {
  const p = await k.product({ SOON: [2, GOOD], L1: [9, LATER] });
  const [{ id: batch_id }] = await k.rows(`SELECT id FROM invex.product_batches WHERE product_id = $1 AND batch_no = 'SOON'`, [p]);
  k.refused(await k.send([[p, 3, { batch_id }]]), 'NOT_ENOUGH', { left: 2, lot: 'SOON' });
  assert.deepEqual(await k.lots(p, k.ids.storeA), [`2 SOON ${GOOD}`, `9 L1 ${LATER}`]);
  await k.whole(p);
});

test('pieces of a deleted product that arrive or come back bring it back', async () => {
  const { storeA, storeB } = k.ids;
  const isGone = async (id) => (await k.rows('SELECT is_deleted FROM invex.products WHERE id = $1', [id]))[0].is_deleted;
  const remove = (id) => k.rows('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [id]);
  /** Sent, and deleted while it is on its way: only data from before that was refused looks like this. */
  const away = async (pieces) => {
    const p = await k.product({ L1: [pieces, GOOD] });
    const { id } = k.saved(await k.send([[p, pieces]]));
    await remove(p);
    return { p, id, name: await nameOf(p) };
  };

  const came = await away(5);
  const r = await k.receive(came.id, [[came.p, 3]]);
  k.saved(r);
  assert.deepEqual([r.back, await isGone(came.p), await k.stock(came.p, storeB)], [[came.name], false, 3]);
  await remove(came.p);
  const found = await k.step('admin', came.id, 'resolve', { items: [{ product_id: came.p, outcome: 'found' }] });
  assert.deepEqual([found.status, found.body.data.back, await isGone(came.p)], [200, [came.name], false], found.text);
  await k.whole(came.p);

  const stopped = await away(4);
  await k.step('admin', stopped.id, 'cancel', { reason: 'x' });
  const home = await k.step('a', stopped.id, 'confirm-back');
  assert.deepEqual([home.status, home.body.data.back, await isGone(stopped.p), await k.stock(stopped.p, storeA)], [200, [stopped.name], false, 4], home.text);
  assert.equal((await k.details('a', stopped.id)).back, undefined);
  await k.whole(stopped.p);

  // Another product has its name now: nothing arrives until an admin changes that. A late count waits, and says what it will do.
  const taken = await away(2);
  const twin = await k.product();
  const own = await nameOf(twin);
  await k.rows('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, taken.name.toLowerCase()]);
  k.refused(await k.receive(taken.id, [[taken.p, 2]]), 'PRODUCT_NAME_TAKEN');
  const late = await k.receive(taken.id, [[taken.p, 2]], later);
  assert.deepEqual([late.status, late.code, await statusOf(taken.id)], ['held', 'PRODUCT_NAME_TAKEN', 'in_transit']);
  const { id: review } = await heldOf(late);
  assert.deepEqual((await k.t.call(k.token.admin, 'GET', '/reviews?kind=held&limit=100')).body.data.find((x) => x.id === review).comes_back, [taken.name]);
  await k.rows('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, own]);
  const done = await k.decide(review, { action: 'apply' });
  assert.deepEqual([done.status, done.body.result.back, done.body.data.details.back, await isGone(taken.p)], [200, [taken.name], [taken.name], false], done.text);
  await k.whole(taken.p);
});

test('sent late when its product was deleted already: it is back in Products, so that it can be found and counted', async () => {
  const isGone = async (id) => (await k.rows('SELECT is_deleted FROM invex.products WHERE id = $1', [id]))[0].is_deleted;
  const p = await k.product({ L1: [0, GOOD] });
  assert.equal((await k.t.call(k.token.admin, 'DELETE', `/products/${p}`)).status, 200);
  const sent = await k.send([[p, 3]], later);
  assert.deepEqual([sent.status, sent.code], ['held', 'PRODUCT_NOT_FOUND']);
  const { id: review } = await heldOf(sent);
  const card = async () => (await k.t.call(k.token.admin, 'GET', '/reviews?kind=held&limit=100')).body.data.find((x) => x.id === review);
  assert.deepEqual((await card()).comes_back, [await nameOf(p)]);

  // Another product has its name now: the same refusal as when pieces come back, and nothing was sent.
  const twin = await k.product();
  const own = await nameOf(twin);
  await k.rows('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, (await nameOf(p)).toLowerCase()]);
  assert.match(k.no(await k.decide(review, { action: 'apply' }), 409, 'PRODUCT_NAME_TAKEN').message, /another product has this name now/);
  assert.deepEqual([await isGone(p), (await card()).status], [true, 'waiting']);
  await k.rows('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, own]);

  const done = await k.decide(review, { action: 'apply' });
  assert.deepEqual([done.status, done.body.result.record.items[0].short, done.body.result.back, (await card()).details.back, await isGone(p)],
    [200, 3, [await nameOf(p)], [await nameOf(p)], false], done.text);
  assert.ok((await k.t.call(k.token.b, 'GET', '/sync/snapshot')).body.products.some((x) => x.id === p), 'the other site can look it up');
  const got = await k.receive(done.body.result.record.id, [[p, 3]]);
  assert.deepEqual([got.status, got.reviews, got.back], ['review', ['transfer_difference'], undefined]);
  assert.deepEqual([await k.stock(p, k.ids.storeB), await statusOf(done.body.result.record.id)], [0, 'received']);
  await k.whole(p);
});

test('expired: not sent live, asked about when it left already, and received when it expired on the way', async () => {
  const p = await k.product({ OLD: [3, addDays(TODAY, -2)], NEW: [3, GOOD] });
  k.refused(await k.send([[p, 1, { lot: 'OLD' }]]), 'EXPIRED_LOT');
  k.refused(await k.send([[p, 4]]), 'NOT_ENOUGH', { left: 3 });
  const gone = await k.send([[p, 2, { lot: 'OLD' }]], later);
  assert.deepEqual([gone.status, gone.reviews], ['review', ['expired_lot']]);
  assert.equal((await k.reviews(gone))[0].transfer_id, gone.record.id);
  k.saved(await k.receive(gone.record.id, [[p, 2]]));
  assert.deepEqual(await k.lots(p), [`2 OLD ${addDays(TODAY, -2)}`]);
  await k.whole(p);
});

// ---------------------------------------------------------------- what comes late

test('a late count with one bad item: the rest is saved, that one is missing until the admin says it was found', async () => {
  const [p, q] = [await k.product(5), await k.product(5)];
  const { id } = k.saved(await k.send([[p, 5], [q, 5]]));
  const r = await k.receive(id, [[p, 5], [q, 4, { label_code: 'IVX-AAAABBBBCCCCDDDD' }]], later);
  assert.deepEqual([r.status, r.reviews, r.left_out.map((x) => [x.item, x.product_id, x.code])], ['review', ['held'], [[1, q, 'LABEL_UNKNOWN']]], JSON.stringify(r));
  assert.deepEqual(r.record.items.map((i) => [i.product_id, i.received, i.missing]), [[p, 5, 0], [q, 0, 5]]);
  const review = await heldOf(r);
  assert.deepEqual([review.transfer_id, review.details.partly, review.details.items.map((i) => [i.product_id, i.quantity, i.code])], [id, true, [[q, 4, 'LABEL_UNKNOWN']]]);
  k.no(await k.decide(review.id, { action: 'apply' }), 409, 'ALREADY_RECEIVED');
  assert.equal((await k.step('admin', id, 'resolve', { items: [{ product_id: q, outcome: 'found' }] })).status, 200);
  assert.equal((await k.decide(review.id, { action: 'refuse', note: 'Found' })).status, 200);
  assert.deepEqual([await statusOf(id), await k.stock(q, k.ids.storeB)], ['received', 5]);
  await k.whole(p);
  await k.whole(q);
  // Live nothing of it is saved.
  const two = k.saved(await k.send([[await k.product(2), 2]]));
  k.refused(await k.receive(two.id, [[q, 1, { label_code: 'IVX-AAAABBBBCCCCDDDD' }]]), 'LABEL_UNKNOWN');
  assert.equal(await statusOf(two.id), 'in_transit');
});

test('a late sending with one bad item: the rest is on its way, and what the admin adds is a transfer of its own', async () => {
  const [p, q] = [await k.product(5), await k.product(5)];
  const asked = await k.request([[p, 2], [q, 2]]);
  const id = randomUUID();
  const r = await k.send([[p, 2], [q, 2, { label_code: 'IVX-AAAABBBBCCCCDDDD' }]], { request_id: asked.id, id, ...later });
  assert.deepEqual([r.status, r.record.id, r.left_out.map((x) => x.product_id)], ['review', asked.id, [q]], JSON.stringify(r));
  assert.deepEqual([await k.stock(p), await k.stock(q)], [3, 5]);
  const review = await heldOf(r);
  // Its record names what is missing, but not to who still has to count.
  const missing = async (who) => (await k.t.call(k.token[who], 'GET', '/records?kind=transfer&limit=100')).body.data.find((x) => x.transfer_id === asked.id).not_saved;
  assert.deepEqual([await missing('a'), await missing('b')], [[{ name: await nameOf(q), quantity: 2, lot: null, label_code: 'IVX-AAAABBBBCCCCDDDD' }], []]);
  k.no(await k.decide(review.id, { action: 'apply' }), 409, 'LABEL_UNKNOWN');
  await k.rows(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, created_by) VALUES ('IVX-AAAABBBBCCCCDDDD', $1, 9, 9, $2)`, [q, k.people.admin]);
  const added = (await k.decide(review.id, { action: 'apply' })).body.result.record.id;
  assert.notEqual(added, asked.id);
  assert.deepEqual(await missing('a'), []);
  // A count that names the record of the sending is of the first one.
  assert.equal(k.saved(await k.receive(undefined, [[p, 2]], { send_id: id, ...later })).id, asked.id);
  assert.equal(await statusOf(added), 'in_transit');
});

test('records left on a device when somebody signed out wait for an admin, who can still apply them', async () => {
  const p = await k.product({ L1: [9, GOOD] });
  const { id } = k.saved(await k.send([[p, 4]]));
  const record = (kind, location_id, data) => ({ id: randomUUID(), v: 1, kind, location_id, made_at: new Date().toISOString(), data });
  const records = [record('transfer_send', k.ids.storeA, { to_location_id: k.ids.storeB, items: [{ product_id: p, quantity: 2 }] }),
    record('transfer_receive', k.ids.storeB, { transfer_id: id, items: [{ product_id: p, quantity: 4 }] })];
  const from = ['a', 'b'];
  for (const [i, one] of records.entries()) {
    const r = await post('admin', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: k.people[from[i]], records: [one] });
    assert.deepEqual(r.body.results, [{ id: one.id, status: 'held' }], r.text);
  }
  assert.deepEqual([await k.stock(p), await k.stock(p, k.ids.storeB)], [5, 0]);
  const reviews = await Promise.all(records.map(heldOf));
  assert.deepEqual(reviews.map((x) => [x.details.kind, x.transfer_id]), [['transfer_send', null], ['transfer_receive', id]]);
  // The list says how each transfer is by now: one that somebody else counted cannot be counted again.
  const states = async () => {
    const { data } = (await k.t.call(k.token.admin, 'GET', '/reviews?limit=200')).body;
    return reviews.map((x) => data.find((r) => r.id === x.id).transfer_status);
  };
  assert.deepEqual(await states(), [null, 'in_transit']);
  const applied = [];
  for (const review of reviews) applied.push((await k.decide(review.id, { action: 'apply' })).body.result.record);
  assert.deepEqual(applied.map((x) => x.status), ['in_transit', 'received']);
  assert.deepEqual(await states(), ['in_transit', 'received']);
  const names = await k.details('admin', id);
  assert.deepEqual([names.sent_by, names.received_by, (await k.details('admin', applied[0].id)).sent_by], ['staff-a', 'staff-b', 'staff-a']);
  // The list of records says who handed the sending over.
  const listed = (await k.t.call(k.token.admin, 'GET', `/records?kind=transfer&location_id=${k.ids.storeA}`)).body.data.find((x) => x.transfer_id === applied[0].id);
  assert.deepEqual([listed.by, Boolean(listed.sent_by)], ['staff-a', true]);
  await k.whole(p);
});

/** Hands a record over for somebody else; answers its review. */
const handOver = async (by, forWhom, kind, location_id, data) => {
  const record = { id: randomUUID(), v: 1, kind, location_id, made_at: new Date().toISOString(), data };
  const r = await post(by, '/sync/handover', { device_time: new Date().toISOString(), from_user_id: k.people[forWhom], records: [record] });
  assert.deepEqual(r.body.results, [{ id: record.id, status: 'held' }], r.text);
  return heldOf(record);
};
const overrideOf = async (id) => (await k.rows('SELECT status, override_by, override_reason FROM invex.transfers WHERE id = $1', [id]))[0];

test('the check for two people looks at everybody involved: who made, handed over and applied both records', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product({ L1: [90, GOOD] });
  const items = (quantity) => [{ product_id: p, quantity }];
  const arrival = (by, id, quantity) => handOver(by, 'b', 'transfer_receive', storeB, { transfer_id: id, items: items(quantity) });
  /** Applying it asks for a reason, and that is kept. */
  const needsReason = async (review, id, who) => {
    k.no(await k.decide(review.id, { action: 'apply' }, who), 403, 'SAME_PERSON');
    assert.equal(await statusOf(id), 'in_transit');
    assert.equal((await k.decide(review.id, { action: 'apply', override_reason: 'Seen by me' }, who)).status, 200);
    assert.deepEqual(await overrideOf(id), { status: 'received', override_by: k.people[who], override_reason: 'Seen by me' });
  };

  // Handed over by who sent it, whoever applies it.
  const one = k.saved(await k.send([[p, 2]])).id;
  await needsReason(await arrival('a', one, 2), one, 'admin');
  const two = k.saved(await k.send([[p, 2]], { by: 'admin' })).id;
  await needsReason(await arrival('admin', two, 2), two, 'admin2');
  // Applied by who sent it.
  const three = k.saved(await k.send([[p, 2]], { by: 'admin' })).id;
  await needsReason(await arrival('a2', three, 2), three, 'admin');

  // The transfer and its file say who handed it over.
  const shown = await k.details('b', one);
  assert.deepEqual([shown.received_by, shown.receipt_handed_by, shown.sending_handed_by], ['staff-b', 'staff-a', null]);
  assert.deepEqual(shown.timeline.map((s) => [s.what, s.by, s.handed_by]), [['sent', 'staff-a', null], ['received', 'staff-b', 'staff-a']]);

  // The sending was handed over by one, applied by another: neither receives it alone.
  const sent = await handOver('a2', 'a', 'transfer_send', storeA, { to_location_id: storeB, items: items(3) });
  const { id } = (await k.decide(sent.id, { action: 'apply' })).body.result.record;
  assert.deepEqual([(await k.details('admin', id)).actions[0], (await k.details('admin2', id)).actions[0]], ['override', 'receive']);
  const kept = (await k.t.call(k.token.b, 'GET', '/sync/snapshot')).body;
  const { sent_by_id, also_sent } = (kept.data ?? kept).transfers.find((t) => t.id === id);
  assert.deepEqual([sent_by_id, also_sent.sort()], [k.people.a, [k.people.a2, k.people.admin].sort()]);
  k.refused(await k.receive(id, [[p, 3]], { by: 'admin' }), 'SAME_PERSON');
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a2, storeB]);
  assert.deepEqual((await k.details('a2', id)).actions, []);
  k.refused(await k.receive(id, [[p, 3]], { by: 'a2' }), 'SAME_PERSON');
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a2, storeA]);
  k.saved(await k.receive(id, [[p, 3]]));
  assert.equal((await k.details('b', id)).sending_handed_by, 'staff-a2');
  const file = (await k.t.call(k.token.admin, 'GET', '/export/transfers')).text;
  const row = (n) => file.split('\r\n').find((line) => line.startsWith(`${n},`));
  assert.match(file, /Sending handed over by.*Receipt handed over by/);
  assert.match(row(one), /staff-b,staff-a,/);

  // Others altogether: no reason is needed.
  const four = k.saved(await k.send([[p, 2]])).id;
  assert.equal((await k.decide((await arrival('a2', four, 2)).id, { action: 'apply' })).status, 200);
  assert.deepEqual(await overrideOf(four), { status: 'received', override_by: null, override_reason: null });
  // Handed over on a shared device: nobody knows by whom.
  const five = k.saved(await k.send([[p, 2]])).id;
  const record = { id: randomUUID(), v: 1, kind: 'transfer_receive', location_id: storeB, made_at: new Date().toISOString(), data: { transfer_id: five, items: items(2) } };
  const r = await k.t.call(back.token, 'POST', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: k.people.b, records: [record] });
  assert.equal(r.status, 200, r.text);
  await needsReason(await heldOf(record), five, 'admin');

  // Invex does not know who made it (after a restore): anybody could be both.
  const strange = async (kind, location_id, data) => {
    const made = { id: randomUUID(), v: 1, kind, location_id, made_at: new Date().toISOString(), data, made_as: 'Cora' };
    const given = await post('admin2', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: 999999, records: [made] });
    assert.deepEqual(given.body.results, [{ id: made.id, status: 'held' }], given.text);
    return heldOf(made);
  };
  const six = k.saved(await k.send([[p, 2]])).id;
  await needsReason(await strange('transfer_receive', storeB, { transfer_id: six, items: items(2) }), six, 'admin');
  const seven = (await k.decide((await strange('transfer_send', storeA, { to_location_id: storeB, items: items(2) })).id, { action: 'apply' })).body.result.record.id;
  k.refused(await k.receive(seven, [[p, 2]]), 'SAME_PERSON');
  k.saved(await k.receive(seven, [[p, 2]], { by: 'admin', override_reason: 'Seen by me' }));
  // It can be the person who asked, so it does not answer the request.
  const asked = (await k.request([[p, 2]])).id;
  const alone = await k.decide((await strange('transfer_send', storeA, { to_location_id: storeB, request_id: asked, items: items(2) })).id, { action: 'apply' });
  assert.equal(alone.status, 200, alone.text);
  assert.notEqual(alone.body.result.record.id, asked);
  assert.equal((await k.details('b', asked)).status, 'cancelled');
  assert.equal((await k.details('b', five)).receipt_handed_by, 'Back');
  await k.whole(p);
});

test('what an admin applied or accepted is undone by an admin only', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product({ L1: [50, GOOD] });
  const items = [{ product_id: p, quantity: 5 }];
  const undo = (who, { kind, id }) => post(who, `/records/${kind}/${id}/undo`, { reason: 'Wrong' });
  const shown = async (who, { kind, id }) => (await k.t.call(k.token[who], 'GET', `/records?kind=${kind}&limit=100`)).body.data.find((r) => r.id === id).can_undo;
  const onlyAdmins = async (who, record, site, left, after) => {
    assert.equal(await k.stock(p, site), left);
    assert.deepEqual([await shown(who, record), await shown('admin', record)], [false, true]);
    k.no(await undo(who, record), 409, 'ALREADY_DECIDED');
    assert.equal(await k.stock(p, site), left);
    assert.equal((await undo('admin', record)).status, 200);
    assert.equal(await k.stock(p, site), after);
  };

  const out = await handOver('a2', 'a', 'stock_out', storeA, { reason: 'used', items });
  await onlyAdmins('a', (await k.decide(out.id, { action: 'apply' })).body.result.record.undo, storeA, 45, 50);
  const count = await handOver('a2', 'a', 'count', storeA, { items: [{ product_id: p, counted: 49 }] });
  const counted = (await k.decide(count.id, { action: 'apply' })).body.result.record;
  const [{ adjustment_id }] = await k.rows('SELECT adjustment_id FROM invex.counts WHERE id = $1', [counted.items[0].count_id]);
  await onlyAdmins('a', { kind: 'correction', id: String(adjustment_id) }, storeA, 49, 50);

  k.saved(await k.send([[p, 4]]));
  const came = await k.sync('stock_in', { items: [{ ...items[0], lot: 'NEW', expiry: LATER }], separate_delivery: { reason: 'From the supplier' } }, { by: 'b', site: storeB });
  assert.equal(await shown('b', came.record.undo), true, 'not decided yet');
  assert.equal((await k.decide((await k.reviews(came))[0].id, { action: 'accept' })).status, 200);
  await onlyAdmins('b', came.record.undo, storeB, 5, 0);
  // One that nobody decided is still theirs.
  assert.equal((await undo('a', k.saved(await k.sync('stock_out', { reason: 'used', items }, { by: 'a', site: storeA })).undo)).status, 200);
});

// ---------------------------------------------------------------- the PIN of a shared device

test('a PIN counts for the transfer as the person saw it: another number, reason or outcome is refused', async () => {
  const p = await k.product({ L1: [9, GOOD] });
  /** A record sealed by `by`, then changed. */
  const forged = async (on, by, kind, location_id, data, change) => {
    const record = { id: randomUUID(), v: 1, kind, location_id, made_at: new Date().toISOString(), live: true, data };
    record.who = await on.sign(record, k.people[by], PIN);
    record.data = { ...data, ...change };
    return (await k.t.call(on.token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [record] })).body.results[0];
  };
  const items = (quantity) => [{ product_id: p, quantity }];
  k.refused(await forged(front, 'a', 'transfer_send', k.ids.storeA, { to_location_id: k.ids.storeB, items: items(2) }, { items: items(9) }), 'PIN_UNREADABLE');
  const { id } = k.saved(await k.send([[p, 5]], { by: 'a', on: front }));
  k.refused(await forged(back, 'b', 'transfer_receive', k.ids.storeB, { transfer_id: id, items: items(4) }, { items: items(5) }), 'PIN_UNREADABLE');
  assert.equal(k.saved(await k.receive(id, [[p, 4]], { by: 'b', on: back })).status, 'short');

  const step = async (on, action, seen, sent) => k.t.call(on.token, 'POST', `/transfers/${id}/${action}`,
    { ...sent, who: await on.who(k.people.admin, `transfer:${id}:${action}`, PIN, [seen.reason, seen.items]) });
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.admin, k.ids.storeA]);
  const [lost, found] = ['lost', 'found'].map((outcome) => ({ items: [{ product_id: p, outcome }] }));
  k.no(await step(front, 'resolve', lost, found), 400, 'PIN_UNREADABLE');
  assert.equal((await step(front, 'resolve', found, found)).status, 200);
  k.no(await step(front, 'reverse', { reason: 'Broken' }, { reason: 'Other' }), 400, 'PIN_UNREADABLE');
  assert.equal((await step(front, 'reverse', { reason: 'Broken' }, { reason: 'Broken' })).status, 200);

  // The same for why one person may send and receive.
  const { id: own } = k.saved(await k.send([[p, 1]]));
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.a, k.ids.storeB]);
  const { id: review } = await heldOf(await k.receive(own, [[p, 1]], { by: 'a', ...later }));
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = ANY($1)', [[k.people.a, k.people.admin], k.ids.storeA]);
  await k.rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [k.people.admin, k.ids.storeB]);
  const decide = async (...seen) => k.t.call(back.token, 'POST', `/reviews/${review}/decide`,
    { action: 'apply', override_reason: 'Alone', who: await back.who(k.people.admin, `decide:${review}`, PIN, ['apply', null, null, null, ...seen]) });
  k.no(await decide(), 400, 'PIN_UNREADABLE');
  k.no(await decide('Sick'), 400, 'PIN_UNREADABLE');
  assert.equal((await decide('Alone')).status, 200);
  await k.whole(p);
});

// ---------------------------------------------------------------- one barcode on two products

test('a barcode that two products have: sending and counting a controlled one ask which it is', async () => {
  const [mild, strong] = [await k.product({ L1: [9, GOOD] }), await k.product({ L1: [9, GOOD] }, { controlled: true })];
  const code = '04800000000057';
  for (const p of [mild, strong]) await k.rows('INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, $2)', [p, code]);
  const scan = await post('b', '/scan/code', { code, location_id: k.ids.storeB, for: 'receive' });
  assert.deepEqual([scan.status, scan.body.products.map((x) => [x.id, 'on_hand' in x])], [200, [[mild, false], [strong, false]]], scan.text);
  const ways = [[strong, { code }, 'BARCODE_REQUIRED'], [strong, { code, chosen: true }], [mild, { code }]];
  for (const [p, more, no] of ways) {
    const sent = await k.send([[p, 2, more]]);
    if (no) assert.match(k.refused(sent, no, { item: 0, product_id: p }).message, /choose which one/);
    const { id } = no ? k.saved(await k.send([[p, 2, { code, chosen: true }]])) : sent.record;
    const got = await k.receive(id, [[p, 2, more]]);
    if (no) k.refused(got, no, { item: 0, product_id: p });
    else k.saved(got);
  }
  // Scanned as something else: saved, and an admin looks at which box it was.
  const { id } = k.saved(await k.send([[mild, 1]]));
  await k.rows('DELETE FROM invex.product_barcodes WHERE product_id = $1', [mild]);
  const odd = await k.receive(id, [[mild, 1, { code }]]);
  assert.deepEqual([odd.status, odd.reviews, (await k.reviews(odd))[0].transfer_id], ['review', ['other_product'], id]);
  await k.whole(mild);
  await k.whole(strong);
});

// ---------------------------------------------------------------- box labels

const print = async (p, pieces, more) => {
  const [label] = (await post('admin', '/labels', { product_id: p, count: 1, pieces, lot: 'L1', expiry: GOOD, ...more })).body.data;
  k.saved(await k.sync('stock_in', { items: [{ product_id: p, label_code: label.code }] }, { by: 'a', site: k.ids.storeA }));
  return label;
};
const now = async ({ id }) => Object.values((await k.rows('SELECT status, pieces_left, location_id FROM invex.box_labels WHERE id = $1', [id]))[0]);
const use = (p, quantity, more, by = 'a', site = k.ids.storeA) => k.sync('stock_out', { reason: 'used', items: [{ product_id: p, quantity, ...more }] }, { by, site });
const undo = (kind, r) => post('admin', `/records/${kind}/${r.record.id}/undo`, { reason: 'x' });

test('undoing what was taken from a box that travelled since: the pieces come back, the box keeps its own', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product({ L1: [0, GOOD] });
  const label = await print(p, 30);
  const inBox = { label_code: label.code };
  const taken = [await use(p, 5, inBox), await use(p, 3, inBox), await use(p, 2, inBox)];
  taken.forEach(k.saved);
  const { id } = k.saved(await k.send([[p, 20, inBox]]));
  assert.equal((await undo('stock_out', taken[0])).status, 200); // on its way
  assert.deepEqual([await now(label), await k.stock(p)], [['in_transit', 20, storeA], 5]);
  k.saved(await k.receive(id, [[p, 20, inBox]]));
  assert.equal((await undo('stock_out', taken[1])).status, 200); // at the other site
  assert.deepEqual([await now(label), await k.stock(p), await k.stock(p, storeB)], [['in_stock', 20, storeB], 8, 20]);
  await k.whole(p, 30 - 2);

  // Back here, in the lot it was in, which made room for another date meanwhile: the pieces that are undone are in the box again.
  k.saved(await use(p, 8));
  k.saved(await k.sync('stock_in', { items: [{ product_id: p, quantity: 1, lot: 'L1', expiry: LATER }] }, { by: 'a', site: storeA }));
  const home = k.saved(await k.send([[p, 20, inBox]], { by: 'b', site: storeB, to: storeA }));
  k.saved(await k.receive(home.id, [[p, 20, inBox]], { by: 'a', site: storeA }));
  assert.equal((await undo('stock_out', taken[2])).status, 200);
  assert.deepEqual(await now(label), ['in_stock', 22, storeA]);
  await k.whole(p, 30 - 8 + 1);
});

test('undoing what was taken from a box in no lot: the pieces wait for their date where they were taken, or are in the lot of the box that came home', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product(0);
  const label = await print(p, 30, { lot: undefined, expiry: undefined });
  const inBox = { label_code: label.code };
  const taken = [await use(p, 5, inBox), await use(p, 4, inBox), await use(p, 3, inBox)];
  taken.forEach(k.saved);
  const back = async (r) => { const done = await undo('stock_out', r); assert.equal(done.status, 200, done.text); };
  const { id } = k.saved(await k.send([[p, 18, inBox]]));
  const r = await k.t.call(k.token.admin, 'PUT', `/products/${p}`, { track_expiry: true });
  assert.equal(r.status, 200, r.text);
  await back(taken[0]); // on its way
  assert.deepEqual([await now(label), await k.lots(p, storeA)], [['in_transit', 18, storeA], ['5 No date null']]);
  k.saved(await k.receive(id, [[p, 18, inBox]]));
  await back(taken[1]); // at the other site
  assert.deepEqual([await now(label), await k.lots(p, storeA), await k.lots(p)], [['in_stock', 18, storeB], ['9 No date null'], ['18 No date null']]);
  await k.whole(p, 30 - 3);

  const [{ batch_id: lot }] = await k.rows('SELECT batch_id FROM invex.box_labels WHERE id = $1', [label.id]);
  assert.equal((await k.t.call(k.token.admin, 'PUT', `/batches/${lot}/expiry`, { expiry_date: GOOD, reason: 'Read on the box' })).status, 200);
  const home = k.saved(await k.send([[p, 18, inBox]], { by: 'b', site: storeB, to: storeA }));
  k.saved(await k.receive(home.id, [[p, 18, inBox]], { by: 'a', site: storeA }));
  await back(taken[2]);
  assert.deepEqual([await now(label), await k.lots(p, storeA)], [['in_stock', 21, storeA], [`21 EXP ${GOOD} ${GOOD}`, '9 No date null']]);
  await k.whole(p, 30);
});

test('taking a transfer back when some of its lot got a date since: nothing changes, and the answer says why', async () => {
  const p = await k.product({ 'No date': [6, null] });
  const { id } = k.saved(await k.send([[p, 4]]));
  k.saved(await k.receive(id, [[p, 4]]));
  const [{ id: lot }] = await k.rows('SELECT id FROM invex.product_batches WHERE product_id = $1 AND location_id = $2', [p, k.ids.storeB]);
  assert.equal((await k.t.call(k.token.admin, 'PUT', `/batches/${lot}/expiry`, { expiry_date: GOOD, reason: 'Read on the box', quantity: 3 })).status, 200);
  k.no(await k.step('admin', id, 'reverse', { reason: 'Not needed' }), 409, 'LOT_MOVED');
  assert.deepEqual([await k.stock(p), await k.lots(p)], [2, [`3 EXP ${GOOD} ${GOOD}`, '1 No date null']]);
  await k.whole(p);
});

test('refusing a separate delivery takes its labelled box out again, and the box can come in later', async () => {
  const p = await k.product({ L1: [9, GOOD] });
  k.saved(await k.send([[p, 4]]));
  const [label] = (await post('admin', '/labels', { product_id: p, count: 1, pieces: 6, lot: 'BOX', expiry: GOOD })).body.data;
  const bring = (more) => k.sync('stock_in', { items: [{ product_id: p, label_code: label.code }], ...more }, { by: 'b', site: k.ids.storeB });
  k.refused(await bring(), 'TRANSFER_ON_WAY');
  const r = await bring({ separate_delivery: { reason: 'From the supplier' } });
  assert.deepEqual([r.reviews, await now(label)], [['separate_delivery'], ['in_stock', 6, k.ids.storeB]]);
  assert.equal((await k.decide((await k.reviews(r))[0].id, { action: 'refuse', note: 'Not here' })).status, 200);
  assert.deepEqual([await now(label), await k.stock(p, k.ids.storeB)], [['printed', 6, null], 0]);
  await k.whole(p);
  assert.equal((await bring({ separate_delivery: { reason: 'Here now' } })).status, 'review');
  await k.whole(p, 6);
});

test('loose pieces taken from the lot of a box: the box never says more than the lot has, and travels with what is left', async () => {
  const p = await k.product({ L1: [2, GOOD] });
  const label = await print(p, 10);
  k.saved(await use(p, 5));
  assert.deepEqual(await now(label), ['in_stock', 7, k.ids.storeA]);
  k.saved(await k.receive(k.saved(await k.send([[p, 3]])).id, [[p, 3]]));
  assert.deepEqual(await now(label), ['in_stock', 4, k.ids.storeA]);
  await k.whole(p, 5);
  k.refused(await k.send([[p, 5, { label_code: label.code }]]), 'NOT_ENOUGH', { left: 4 });
  k.saved(await k.receive(k.saved(await k.send([[p, 4, { label_code: label.code }]])).id, [[p, 4, { label_code: label.code }]]));
  assert.deepEqual(await now(label), ['in_stock', 4, k.ids.storeB]);
  await k.whole(p, 5);
});

test('the instant transfer is gone', async () => {
  const p = await k.product(5);
  assert.equal((await post('admin', '/transfers', { product_id: p, from_location_id: k.ids.storeA, to_location_id: k.ids.storeB, quantity: 2 })).status, 404);
  assert.deepEqual([await k.stock(p), await k.stock(p, k.ids.storeB)], [5, 0]);
});
