// Box labels: made once, received once, taken from until empty; two devices, undo, write-offs, and what was made offline.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, setStock, signIn } = require('./setup');
const { start } = require('./api');
const { shareDevice } = require('./pins');
const { manilaToday, addDays } = require('../../backend/services/askTime');

const TODAY = manilaToday();
const GOOD = addDays(TODAY, 400);
let t; let db; let ids; let n = 0; const token = {};

before(async () => {
  t = await start();
  ({ db, ids } = t);
  Object.assign(token, { admin: await signIn(db, ids.admin), boss: await signIn(db, ids.user), a: await signIn(db, await addUser(db, 'staff-a', 'staff', ids.storeA)),
    b: await signIn(db, await addUser(db, 'staff-b', 'staff', ids.storeB)) });
});
after(() => t.stop());

const rows = async (sql, params) => (await db.query(sql, params)).rows;
const product = async ({ tracked = true, controlled = false } = {}) => (await rows(
  `INSERT INTO invex.products (name, strength, sku, category_id, track_expiry, is_controlled) VALUES ($1::varchar, '5 mg', $1, (SELECT min(id) FROM invex.categories), $2, $3) RETURNING id`,
  [`BOX${n += 1}`, tracked, controlled]))[0].id;
const make = async (product_id, more = {}) => {
  const r = await t.call(token.admin, 'POST', '/labels', { product_id, count: 1, pieces: 30, lot: 'L1', expiry: GOOD, ...more });
  assert.equal(r.status, 201, r.text);
  return r.body.data;
};
const one = async (label) => (await t.call(token.admin, 'GET', `/labels?product_id=${label.product_id}`)).body.data.find((l) => l.id === label.id);
const left = async (label) => { const l = await one(label); return [l.status, l.pieces_left]; };
const stock = async (id, site = ids.storeA) => (await rows('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, site]))[0]?.quantity ?? 0;
const lots = async (id) => (await rows('SELECT batch_no, quantity FROM invex.product_batches WHERE product_id = $1 AND quantity > 0 ORDER BY id', [id])).map((l) => `${l.quantity} ${l.batch_no}`);

const send = async (kind, data, { by = token.a, site = ids.storeA, ...more } = {}) => (await t.call(by, 'POST', '/sync', { device_time: new Date().toISOString(),
  records: [{ id: randomUUID(), kind, location_id: site, made_at: new Date().toISOString(), live: true, data, ...more }] })).body.results[0];
const later = { live: false };
const receive = (label, more, item) => send('stock_in', { items: [{ product_id: label.product_id, label_code: label.code, ...item }] }, more);
const take = (label, quantity, { reason = 'used', ...more } = {}) => send('stock_out', { reason, items: [{ product_id: label.product_id, quantity, label_code: label.code }] }, more);
const saved = (r) => { assert.equal(r.status, 'saved', JSON.stringify(r)); return r; };
const refused = (r, code, extra = {}) => {
  assert.deepEqual([r.status, r.code], ['refused', code], JSON.stringify(r));
  for (const [key, value] of Object.entries(extra)) assert.deepEqual(r[key], value, key);
};
const undo = (r, by = token.admin) => t.call(by, 'POST', `/records/${r.record.undo.kind}/${r.record.undo.id}/undo`, {});
const review = async (r) => (await rows(`SELECT id, kind, quantity, details, label_id FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id`, [r.id]));

test('making labels: each box its own code, and nothing in stock yet', async () => {
  const id = await product();
  const labels = await make(id, { count: 100 });
  assert.equal(new Set(labels.map((l) => l.code)).size, 100);
  for (const { code } of labels) assert.match(code, /^IVX-[A-Z2-7]{16}$/);
  const { id: _, code, created_at, ...rest } = labels[0];
  assert.deepEqual(rest, { product_id: id, pieces: 30, pieces_left: 30, lot: 'L1', expiry: GOOD, status: 'printed', location_id: null, location_name: null, received_at: null, going_to: null, going_to_id: null });
  assert.equal(await stock(id), 0);
  assert.equal((await t.call(token.admin, 'GET', `/labels?product_id=${id}`)).body.data.length, 100);

  for (const wrong of [{ count: 0 }, { count: 101 }, { count: undefined }, { pieces: 0 }, { pieces: 100001 }, { pieces: 1.5 }, { lot: 'x'.repeat(51) }, { lot: 5 }, { expiry: '2027-02-30' }, { product_id: 'x' }]) {
    assert.equal((await t.call(token.admin, 'POST', '/labels', { product_id: id, count: 1, pieces: 5, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await t.call(token.admin, 'POST', '/labels', { product_id: 999999, count: 1, pieces: 5 })).status, 404);
  for (const [method, url] of [['POST', '/labels'], ['GET', `/labels?product_id=${id}`], ['GET', '/labels.pdf?ids=1'], ['POST', `/labels/${labels[0].id}/void`]]) {
    assert.equal((await t.call(token.a, method, url, method === 'POST' ? {} : undefined)).status, 403, url);
  }
  assert.equal((await t.call(token.admin, 'GET', '/labels')).status, 400);
});

test('a box comes in once, with its own pieces, lot and date', async () => {
  const [label] = await make(await product());
  const r = saved(await receive(label, {}, { quantity: 7, lot: 'TYPED', expiry: addDays(TODAY, 9) })); // the label knows better
  assert.deepEqual(r.record.items[0].lots, [{ lot: 'L1', expiry: GOOD, quantity: 30 }]);
  assert.deepEqual([await stock(label.product_id), await lots(label.product_id), await left(label)], [30, ['30 L1'], ['in_stock', 30]]);
  assert.equal((await one(label)).location_name, 'Store A');
  const again = await receive(label);
  refused(again, 'LABEL_USED', { item: 0, product_id: label.product_id, label_code: label.code, location_name: 'Store A' });
  assert.match(again.message, /^This box was already received on .* at Store A\.$/);
  refused(await receive(label, { by: token.b, site: ids.storeB }), 'LABEL_USED');
  assert.equal(await stock(label.product_id), 30);
});

test('what the label does not say is asked for', async () => {
  const [bare] = await make(await product(), { lot: undefined, expiry: undefined });
  refused(await receive(bare), 'EXPIRY_REQUIRED');
  saved(await receive(bare, {}, { lot: 'NEW', expiry: GOOD }));
  const { lot, expiry } = await one(bare);
  assert.deepEqual([lot, expiry], ['NEW', GOOD]);
  const [loose] = await make(await product({ tracked: false }), { lot: undefined, expiry: undefined });
  saved(await receive(loose));
  saved(await take(loose, 5));
  assert.deepEqual([await stock(loose.product_id), await left(loose)], [25, ['in_stock', 25]]);
});

test('the same box received by two devices at the same moment: one gets it', async () => {
  for (const [first, second] of [[{}, {}], [{}, { by: token.b, site: ids.storeB }], [{}, later]]) {
    const [label] = await make(await product());
    const both = await Promise.all([receive(label, first), receive(label, second)]);
    assert.equal(both.filter((r) => r.status === 'saved').length, 1, JSON.stringify(both));
    assert.equal(await stock(label.product_id) + await stock(label.product_id, ids.storeB), 30);
    const refused = both.find((r) => r.code === 'LABEL_USED');
    if (refused) assert.match(refused.message, /^This box was already received on .+ at .+\.$/);
  }
});

test('received offline though it was here already: nothing is added, an admin sees it, the rest is saved', async () => {
  const id = await product();
  const [label, other] = await make(id, { count: 2 });
  saved(await receive(label));
  const r = await receive(label, later);
  assert.deepEqual([r.status, r.reviews, r.record.id, r.record.items[0].quantity, r.record.undo], ['review', ['label_used'], null, 0, null]);
  const [row] = await review(r);
  assert.deepEqual([row.kind, row.label_id, row.quantity], ['label_used', label.id, 30]);
  assert.deepEqual({ ...row.details, received_at: typeof row.details.received_at }, { label_code: label.code, received_at: 'string', location_name: 'Store A', status: 'in_stock' });
  const mixed = await send('stock_in', { items: [label, other].map((l) => ({ product_id: id, label_code: l.code })) }, later);
  assert.deepEqual([mixed.status, mixed.record.items.map((i) => i.quantity)], ['review', [0, 30]]);
  assert.equal(await stock(id), 60);
  const decided = await t.call(token.admin, 'POST', `/reviews/${row.id}/decide`, { action: 'checked' });
  assert.deepEqual([decided.status, decided.body.data.label_code], [200, label.code], decided.text);
});

test('taking from a box: never more than is left in it, whatever the site has', async () => {
  const id = await product();
  const [label, other] = await make(id, { count: 2 });
  refused(await take(label, 1), 'LABEL_NOT_RECEIVED');
  saved(await receive(label));
  saved(await receive(other));
  const r = saved(await take(label, 18));
  assert.deepEqual(r.record.items[0].lots, [{ lot: 'L1', expiry: GOOD, quantity: 18 }]);
  refused(await take(label, 13), 'NOT_ENOUGH', { left: 12 });
  refused(await send('stock_out', { reason: 'used', items: [{ product_id: id, quantity: 7, label_code: label.code }, { product_id: id, quantity: 6, label_code: label.code }] }), 'NOT_ENOUGH');
  saved(await take(label, 12));
  assert.deepEqual([await left(label), await stock(id)], [['empty', 0], 30]);
  refused(await take(label, 1), 'LABEL_EMPTY');
  refused(await take(other, 1, { by: token.b, site: ids.storeB }), 'LABEL_OTHER_SITE', { location_name: 'Store A' });
  const row = (await t.call(token.admin, 'GET', '/records?kind=stock_out')).body.data.find((x) => x.id === String(r.record.id));
  assert.equal(row.items[0].label_code, label.code);
});

test('taken offline: what the box has, the rest is short; from a box that is not here all of it is', async () => {
  const id = await product();
  const [label, printed] = await make(id, { count: 2 });
  saved(await receive(label));
  saved(await take(label, 20));
  const r = await take(label, 15, later);
  assert.deepEqual([r.status, r.reviews, r.record.items[0].short, await left(label), await stock(id)], ['review', ['short'], 5, ['empty', 0], 0]);
  const none = await take(printed, 4, later);
  assert.deepEqual([none.reviews, none.record.items[0].short, await left(printed)], [['short'], 4, ['printed', 30]]);
});

test('two people take the last pieces of a box at the same moment', async () => {
  const [label] = await make(await product());
  saved(await receive(label));
  const both = await Promise.all([take(label, 20), take(label, 20)]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['refused', 'saved']);
  assert.deepEqual([await left(label), await stock(label.product_id)], [['in_stock', 10], 10]);
});

test('a label that is not known, or of another product: refused, or held when it was made offline', async () => {
  const [label] = await make(await product());
  const other = await product();
  const wrong = [['LABEL_UNKNOWN', { product_id: other, label_code: `IVX-${'A'.repeat(16)}` }], ['LABEL_PRODUCT', { product_id: other, label_code: label.code }], ['INVALID_RECORD', { product_id: other, label_code: 'IVX-1' }]];
  for (const [code, item] of wrong) {
    refused(await send('stock_in', { items: [item] }), code);
    refused(await send('stock_out', { reason: 'used', items: [{ ...item, quantity: 1 }] }), code);
    const held = await send('stock_in', { items: [item] }, later);
    assert.deepEqual([held.status, held.code], ['held', code]);
    assert.equal((await review(held))[0].details.items[0].label_code, item.label_code);
  }
  assert.deepEqual(await left(label), ['printed', 30]);
});

test('a cancelled label: refused, and offline the pieces are taken without it', async () => {
  const id = await product();
  const [label, fresh] = await make(id, { count: 2 });
  saved(await receive(label));
  const cancel = (l) => t.call(token.admin, 'POST', `/labels/${l.id}/void`);
  assert.deepEqual([(await cancel(label)).body.data.status, await stock(id)], ['void', 30]);
  assert.deepEqual([(await cancel(label)).status, (await cancel(label)).body.code], [409, 'LABEL_VOID']);
  assert.equal((await t.call(token.admin, 'POST', '/labels/999999/void')).status, 404);
  refused(await take(label, 1), 'LABEL_VOID');
  const r = await take(label, 4, later);
  assert.deepEqual([r.status, await stock(id)], ['saved', 26]);
  await cancel(fresh);
  refused(await receive(fresh), 'LABEL_VOID');
  assert.deepEqual([(await receive(fresh, later)).reviews, await stock(id)], [['label_used'], 26]);
});

test('undo: a box that came in can come in again; what was taken goes back in the box', async () => {
  const [label] = await make(await product());
  const inside = saved(await receive(label));
  const out = saved(await take(label, 30));
  assert.equal((await undo(inside)).body.code, 'ALREADY_USED');
  assert.equal((await undo(out)).status, 200);
  assert.deepEqual([await left(label), await stock(label.product_id)], [['in_stock', 30], 30]);
  assert.equal((await undo(inside, token.a)).status, 200);
  assert.deepEqual([await left(label), await stock(label.product_id), (await one(label)).location_id], [['printed', 30], 0, null]);
  saved(await receive(label, { by: token.b, site: ids.storeB }));
  assert.equal((await one(label)).location_name, 'Store B');
});

test('undoing a box that came in is refused when other pieces of its lot fill the gap', async () => {
  const id = await product();
  const [label, other] = await make(id, { count: 2 });
  const inside = saved(await receive(label));
  saved(await receive(other));
  saved(await take(label, 3));
  assert.equal((await undo(inside)).body.code, 'ALREADY_USED');
  assert.deepEqual([await stock(id), await left(label)], [57, ['in_stock', 27]]);
});

test('undo when the lot of the box came, or got its date, after pieces were taken: box and pieces are in one lot again', async () => {
  const id = await product({ tracked: false });
  await setStock(db, id, ids.storeA, 60);
  const [half, whole] = (await make(id, { count: 2, lot: undefined, expiry: undefined, in_stock: { location_id: ids.storeA } }));
  const inLots = () => rows(`SELECT l.batch_no AS lot, l.quantity, COALESCE((SELECT sum(pieces_left)::int FROM invex.box_labels WHERE batch_id = l.id AND status = 'in_stock'), 0) AS boxes
    FROM invex.product_batches l WHERE l.product_id = $1 AND l.quantity > 0 AND NOT l.is_deleted ORDER BY l.expiry_date NULLS LAST`, [id]);
  const date = async () => {
    const [lot] = await rows(`SELECT id FROM invex.product_batches WHERE product_id = $1 AND expiry_date IS NULL AND NOT is_deleted`, [id]);
    const r = await t.call(token.admin, 'PUT', `/batches/${lot.id}/expiry`, { expiry_date: GOOD, reason: 'Read on the box' });
    assert.equal(r.status, 200, r.text);
  };
  const back = async (r) => { const done = await undo(r); assert.equal(done.status, 200, done.text); };
  const some = saved(await take(half, 10));
  const all = saved(await take(whole, 30));
  assert.equal((await t.call(token.admin, 'PUT', `/products/${id}`, { track_expiry: true })).status, 200);
  await date();
  await back(some);
  assert.deepEqual(await inLots(), [{ lot: `EXP ${GOOD}`, quantity: 30, boxes: 30 }]);
  await back(all);
  assert.deepEqual(await inLots(), [{ lot: `EXP ${GOOD}`, quantity: 30, boxes: 30 }, { lot: 'No date', quantity: 30, boxes: 30 }]);
  // The rest of the lot without a date joined the one that has this date.
  const later = saved(await take(whole, 5));
  await date();
  await back(later);
  assert.deepEqual(await inLots(), [{ lot: `EXP ${GOOD}`, quantity: 60, boxes: 60 }]);
  assert.deepEqual([await left(half), await left(whole)], [['in_stock', 30], ['in_stock', 30]]);
  assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift'), []);
});

test('undo when the box was empty at the moment its lot got a date: the pieces are where the box is', async () => {
  const id = await product({ tracked: false });
  await setStock(db, id, ids.storeA, 15);
  const [box] = await make(id, { pieces: 10, lot: undefined, expiry: undefined, in_stock: { location_id: ids.storeA } });
  const some = saved(await take(box, 4));
  assert.equal((await t.call(token.admin, 'PUT', `/products/${id}`, { track_expiry: true })).status, 200);
  saved(await take(box, 6));
  const [{ id: lot }] = await rows('SELECT id FROM invex.product_batches WHERE product_id = $1', [id]);
  assert.equal((await t.call(token.admin, 'PUT', `/batches/${lot}/expiry`, { expiry_date: GOOD, reason: 'Read on the box' })).status, 200);
  saved(await send('stock_out', { reason: 'used', items: [{ product_id: id, quantity: 5 }] }));
  assert.equal((await undo(some)).status, 200);
  assert.deepEqual([await lots(id), await left(box)], [[`4 EXP ${GOOD}`], ['in_stock', 4]]);
  saved(await take(box, 4));
});

test('undo of a record with a box that never came in: the box stays as it was', async () => {
  const id = await product();
  await setStock(db, id, ids.storeA, 10);
  await rows(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, 'L1', 10, $3)`, [id, ids.storeA, GOOD]);
  const [box] = await make(id);
  const r = await send('stock_out', { reason: 'used', items: [{ product_id: id, quantity: 4, label_code: box.code }, { product_id: id, quantity: 2, lot: 'L1' }] }, later);
  assert.deepEqual([r.status, r.reviews], ['review', ['short']]);
  const boxes = () => rows('SELECT status, pieces_left, location_id, batch_id FROM invex.box_labels WHERE id = $1', [box.id]);
  const [before, taken] = [await boxes(), await stock(id)];
  const done = await undo(r);
  assert.equal(done.status, 200, done.text);
  assert.deepEqual([taken, await stock(id), await lots(id), await boxes()], [8, 10, ['10 L1'], before]);
});

test('damaged pieces of a box: the box goes down when an admin approves, and back up with an undo', async () => {
  const [label] = await make(await product());
  const inside = saved(await receive(label));
  const r = await take(label, 10, { reason: 'damaged' });
  assert.deepEqual([r.status, await left(label)], ['review', ['in_stock', 30]]);
  refused(await take(label, 21, { reason: 'damaged' }), 'NOT_ENOUGH', { left: 20 });
  assert.equal((await undo(inside)).body.code, 'ALREADY_USED');
  const [{ id, label_id }] = await review(r);
  assert.equal(label_id, label.id);
  assert.equal((await t.call(token.admin, 'POST', `/reviews/${id}/decide`, { action: 'approve' })).status, 200);
  assert.deepEqual([await left(label), await stock(label.product_id)], [['in_stock', 20], 20]);
  assert.equal((await undo(r)).status, 200);
  assert.deepEqual([await left(label), await stock(label.product_id)], [['in_stock', 30], 30]);

  const waiting = await take(label, 10, { reason: 'damaged' });
  saved(await take(label, 25));
  const decide = async (action) => t.call(token.admin, 'POST', `/reviews/${(await review(waiting))[0].id}/decide`, { action });
  const late = await decide('approve');
  assert.deepEqual([late.status, late.body.code, late.body.left], [409, 'NOT_ENOUGH', 5]);
  refused(await take(label, 5, { reason: 'damaged', by: token.admin }), 'NOT_ENOUGH', { left: 0 });
  assert.equal((await decide('refuse')).status, 200);
  saved(await take(label, 5, { reason: 'damaged', by: token.admin })); // an admin's own needs no second look
  assert.deepEqual(await left(label), ['empty', 0]);
});

test('scanning a label: the product, its lot and what is left; it counts as the barcode of a controlled product', async () => {
  const id = await product({ controlled: true });
  const [label] = await make(id);
  const scan = (code, by = token.a, more) => t.call(by, 'POST', '/scan/code', { code, ...more });
  const r = await scan(` ${label.code.toLowerCase()} `);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.product.id, r.body.barcode, r.body.lot, r.body.label],
    [id, null, { lot: 'L1', expiry: GOOD }, { id: label.id, code: label.code, pieces: 30, pieces_left: 30, status: 'printed', lot: 'L1', expiry: GOOD }]);
  saved(await receive(label));
  saved(await take(label, 12));
  assert.equal((await scan(label.code)).body.label.pieces_left, 18);
  assert.equal((await scan(label.code, (await shareDevice(t)).token)).body.label.pieces_left, 18);
  const elsewhere = await scan(label.code, token.b);
  assert.deepEqual([elsewhere.status, elsewhere.body.code, elsewhere.body.location_name], [409, 'LABEL_OTHER_SITE', 'Store A']);
  assert.deepEqual([(await scan(`IVX-${'B'.repeat(16)}`)).status, (await scan(`IVX-${'B'.repeat(16)}`)).body.code], [404, 'UNKNOWN_CODE']);
  await db.query(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, 'SHELF 9')`, [id]);
  assert.equal((await scan('SHELF 9')).body.label, null);
});

test('the snapshot holds the labels this site can use and what it still expects, no names of people', async () => {
  const id = await product();
  const [here, there, printed, gone, emptied] = await make(id, { count: 5 });
  saved(await receive(here));
  saved(await receive(there, { by: token.b, site: ids.storeB }));
  saved(await receive(emptied));
  saved(await take(emptied, 30));
  await t.call(token.admin, 'POST', `/labels/${gone.id}/void`);
  await t.call(token.admin, 'POST', '/restock/levels', { product_id: id, location_id: ids.storeA, low_level: 40, fill_level: 90 });
  await t.call(token.admin, 'POST', '/restock/ordered', { product_id: id, location_id: ids.storeA, quantity: 60, expected_date: TODAY });
  const { body } = await t.call(token.a, 'GET', '/sync/snapshot');
  const mine = body.labels.filter((l) => l.product_id === id);
  assert.deepEqual(mine, [here, printed].map(({ code }, i) => ({ code, product_id: id, pieces: 30, pieces_left: 30, lot: 'L1', expiry: GOOD, status: i ? 'printed' : 'in_stock' })));
  const { low_level, fill_level } = body.products.find((p) => p.id === id);
  assert.deepEqual([low_level, fill_level], [40, 90]);
  const [{ id: _, ordered_at, ...order }] = body.restock_orders;
  assert.deepEqual([order, typeof ordered_at], [{ product_id: id, quantity: 60, received: 0, expected_date: TODAY }, 'string']);
  assert.deepEqual((await t.call(token.b, 'GET', '/sync/snapshot')).body.restock_orders, []);
});

test('labels for boxes already in stock: they count at once, nothing is added, and stock out takes from them', async () => {
  const id = await product({ controlled: true });
  await setStock(db, id, ids.storeA, 70);
  const lot = async (batch_no, quantity) => (await rows(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [id, ids.storeA, batch_no, quantity, GOOD]))[0].id;
  const [first, second] = [await lot('S1', 40), await lot('S2', 30)];
  const here = (more, at) => t.call(token.admin, 'POST', '/labels', { product_id: id, count: 1, pieces: 30, in_stock: { location_id: ids.storeA, batch_id: first, ...at }, ...more });

  const made = await here({ lot: 'TYPED', expiry: addDays(TODAY, 9) }); // the lot knows better
  assert.equal(made.status, 201, made.text);
  const [label] = made.body.data;
  assert.deepEqual([label.status, label.pieces_left, label.lot, label.expiry, label.location_name, typeof label.received_at], ['in_stock', 30, 'S1', GOOD, 'Store A', 'string']);
  assert.deepEqual([await stock(id), await lots(id)], [70, ['40 S1', '30 S2']]);
  refused(await receive(label), 'LABEL_USED');
  assert.ok((await t.call(token.a, 'GET', '/sync/snapshot')).body.labels.some((l) => l.code === label.code && l.status === 'in_stock'));
  saved(await take(label, 12)); // controlled: the label stands for the barcode
  assert.deepEqual([await stock(id), await lots(id), await left(label)], [58, ['28 S1', '30 S2'], ['in_stock', 18]]);

  // 28 in the lot, 18 of them in the labelled box: 10 have no label.
  const many = await here({ pieces: 11 });
  assert.deepEqual([many.status, many.body.code, many.body.left], [409, 'NOT_ENOUGH', 10], many.text);
  assert.match(many.body.message, /^Only 10 pieces of lot S1 have no label yet\./);
  assert.equal((await here({ pieces: 5, count: 3 })).status, 409);
  const both = await Promise.all([here({ pieces: 10 }), here({ pieces: 10 })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.match((await here({ pieces: 1 })).body.message, /^Lot S1 has no pieces without a label\./);
  await t.call(token.admin, 'POST', `/labels/${label.id}/void`); // a cancelled label holds no pieces
  assert.equal((await here({ pieces: 18 })).status, 201);
  assert.equal((await here({}, { batch_id: second })).status, 201);
  assert.equal(await stock(id), 58);
});

test('labels for boxes already in stock: the site and the lot must be right; without lots the loose pieces count', async () => {
  const id = await product();
  const loose = await product({ tracked: false });
  for (const each of [id, loose]) await setStock(db, each, ids.storeA, 20);
  const there = (await rows(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, 'B1', 5, $3) RETURNING id`, [id, ids.storeB, GOOD]))[0].id;
  const here = (product_id, in_stock, pieces = 5) => t.call(token.admin, 'POST', '/labels', { product_id, count: 1, pieces, in_stock });
  for (const wrong of ['yes', {}, { location_id: 'x' }, { location_id: ids.storeA }, { location_id: ids.storeA, batch_id: 'x' }, { location_id: ids.storeA, batch_id: there }, { location_id: ids.storeA, batch_id: 999999 }]) {
    const r = await here(id, wrong);
    assert.equal(r.status, 400, JSON.stringify([wrong, r.body]));
  }
  assert.equal((await here(id, { location_id: 999999, batch_id: there })).status, 404);

  const made = await here(loose, { location_id: ids.storeA }, 12);
  assert.equal(made.status, 201, made.text);
  const [label] = made.body.data;
  assert.deepEqual([label.status, label.lot, label.expiry, await stock(loose)], ['in_stock', null, null, 20]);
  const many = await here(loose, { location_id: ids.storeA, batch_id: null }, 9);
  assert.deepEqual([many.status, many.body.left], [409, 8]);
  assert.match(many.body.message, /^Only 8 pieces have no label yet\./);
  saved(await take(label, 12));
  assert.deepEqual([await stock(loose), await left(label)], [8, ['empty', 0]]);
});

test('a label that was not received says what to do when the box was here already', async () => {
  const [label] = await make(await product());
  assert.match((await take(label, 1)).message, /stock in first\. .*ask an admin .*“Already in stock”/);
});

const marked = (product_id, pieces, count = 1) => t.call(token.admin, 'POST', '/labels', { product_id, count, pieces, in_stock: { location_id: ids.storeA } });
const deliver = (product_id, quantity) => send('stock_in', { items: [{ product_id, quantity }] });

test('without lots: undoing a delivery takes back the “already in stock” of its boxes, and only of those', async () => {
  const id = await product({ tracked: false });
  // A box that came in with its label, and one of older pieces.
  const [real] = await make(id, { pieces: 4, lot: undefined, expiry: undefined });
  saved(await deliver(id, 3));
  const [old] = (await marked(id, 3)).body.data;
  const delivery = saved(await deliver(id, 10));
  const boxes = (await marked(id, 5, 2)).body.data;
  saved(await receive(real));
  assert.equal((await undo(delivery)).status, 200);
  assert.equal(await stock(id), 7);
  assert.deepEqual([await left(boxes[0]), await left(boxes[1])], [['printed', 5], ['printed', 5]]);
  assert.deepEqual([await left(real), await left(old)], [['in_stock', 4], ['in_stock', 3]]);
  // The next delivery gets labels, or comes in by the same stickers.
  saved(await receive(boxes[0]));
  saved(await deliver(id, 5));
  const next = await marked(id, 5);
  assert.equal(next.status, 201, next.text);
});

test('no label for pieces that wait to be written off', async () => {
  const id = await product({ tracked: false });
  const tracked = await product();
  await setStock(db, id, ids.storeA, 10);
  saved(await send('stock_in', { items: [{ product_id: tracked, quantity: 10, lot: 'W1', expiry: GOOD }] }));
  const batch_id = (await rows('SELECT id FROM invex.product_batches WHERE product_id = $1', [tracked]))[0].id;
  const mark = (product_id, pieces, lot) => t.call(token.admin, 'POST', '/labels', { product_id, count: 1, pieces, in_stock: { location_id: ids.storeA, ...lot } });
  for (const [product_id, lot] of [[id, {}], [tracked, { batch_id }]]) {
    assert.equal((await send('stock_out', { reason: 'damaged', items: [{ product_id, quantity: 4, ...lot }] })).status, 'review');
    const many = await mark(product_id, 7, lot);
    assert.deepEqual([many.status, many.body.left], [409, 6], many.text);
    assert.match(many.body.message, /^Only 6 pieces.* have no label yet\. .* 4 pieces wait to be written off on To review\.$/);
    // Of a box that has a label they are in that box already, not among the others.
    const [box] = (await mark(product_id, 3, lot)).body.data;
    assert.equal((await take(box, 2, { reason: 'damaged' })).status, 'review');
    const rest = await mark(product_id, 3, lot);
    assert.equal(rest.status, 201, rest.text);
    assert.deepEqual([(await mark(product_id, 1, lot)).status], [409]);
  }
});
