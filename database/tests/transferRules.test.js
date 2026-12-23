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

test('a lot that was emptied and took another date meanwhile does not get the old pieces back', async () => {
  const p = await k.product({ L1: [5, GOOD] });
  const { id } = k.saved(await k.send([[p, 5]]));
  k.saved(await k.sync('stock_in', { items: [{ product_id: p, quantity: 2, lot: 'L1', expiry: LATER }] }, { by: 'a', site: k.ids.storeA }));
  assert.deepEqual(await k.lots(p, k.ids.storeA), [`2 L1 ${LATER}`]);
  await k.step('admin', id, 'cancel', { reason: 'x' });
  assert.equal((await k.step('a', id, 'confirm-back')).status, 200);
  assert.deepEqual(await k.lots(p, k.ids.storeA), [`5 L1 (${GOOD}) ${GOOD}`, `2 L1 ${LATER}`]);
  await k.whole(p, 2);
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
  k.no(await k.decide(review.id, { action: 'apply' }), 409, 'LABEL_UNKNOWN');
  await k.rows(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, created_by) VALUES ('IVX-AAAABBBBCCCCDDDD', $1, 9, 9, $2)`, [q, k.people.admin]);
  const added = (await k.decide(review.id, { action: 'apply' })).body.result.record.id;
  assert.notEqual(added, asked.id);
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
  const applied = [];
  for (const review of reviews) applied.push((await k.decide(review.id, { action: 'apply' })).body.result.record);
  assert.deepEqual(applied.map((x) => x.status), ['in_transit', 'received']);
  const names = await k.details('admin', id);
  assert.deepEqual([names.sent_by, names.received_by, (await k.details('admin', applied[0].id)).sent_by], ['staff-a', 'staff-b', 'staff-a']);
  // The list of records says who handed the sending over.
  const listed = (await k.t.call(k.token.admin, 'GET', `/records?kind=transfer&location_id=${k.ids.storeA}`)).body.data.find((x) => x.transfer_id === applied[0].id);
  assert.deepEqual([listed.by, Boolean(listed.sent_by)], ['staff-a', true]);
  await k.whole(p);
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

test('the instant transfer is gone, also as an adjustment', async () => {
  const p = await k.product(5);
  const [{ id: reason_code_id }] = await k.rows(`SELECT id FROM invex.reason_codes WHERE code = 'TRANSFER'`);
  const r = await post('admin', '/adjustments', { product_id: p, location_id: k.ids.storeA, to_location_id: k.ids.storeB, adjustment_type: 'TRANSFER', quantity_change: 2, reason_code_id });
  assert.deepEqual([r.status, r.body.message], [400, 'adjustment_type must be INCREASE or DECREASE.']);
  assert.equal((await post('admin', '/transfers', { product_id: p, from_location_id: k.ids.storeA, to_location_id: k.ids.storeB, quantity: 2 })).status, 404);
  assert.deepEqual([await k.stock(p), await k.stock(p, k.ids.storeB)], [5, 0]);
});
