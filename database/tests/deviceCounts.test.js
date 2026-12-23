// Counting on the device: what is counted today, that nobody can read there how many there should be, what is sent, and the words for
// the answer. Node strips the types of the app's own files. Run: pnpm test
require('./env');
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let app;
before(async () => {
  app = Object.assign({}, await import('../../frontend/src/lib/offline/stock.ts'), await import('../../frontend/src/lib/scan.ts'), await import('../../frontend/src/lib/counts.ts'));
});

const A = { id: 1, name: 'Site A' };
const CODE = 'IVX-AAAAAAAAAAAAAAAA';
const DAY = '2026-06-02';
const P = (over = {}) => ({ id: 1, name: 'X', sku: 'X', unit_of_measure: null, track_expiry: true, low_level: 0, fill_level: 0, on_hand: 20, barcodes: [],
  lots: [{ id: 1, lot: 'OLD', expiry: '2020-01-01', quantity: 6 }, { id: 2, lot: 'A', expiry: '2090-01-01', quantity: 14 }], ...over });
/** As the snapshot gives a product that is still to be counted today. */
const OPEN = (over = {}) => P({ on_hand: null, lots: P().lots.map((l) => ({ ...l, quantity: null })), ...over });
const L = (over = {}) => ({ code: CODE, product_id: 1, pieces: 30, pieces_left: 5, lot: 'A', expiry: '2090-01-01', status: 'in_stock', ...over });
const S = (over = {}) => ({ site: A, sites: [A], products: [P()], restock_orders: [], labels: [], transfers: [], counts: { day: DAY, items: [{ product_id: 1, done: false }, { product_id: 2, done: false }] }, ...over });
const rec = (kind, data, over = {}) => ({ id: 'rec-1', kind, location_id: 1, made_at: '2026-06-02T01:00:00Z', v: 1, data, ...over });
const count = (over, items = [{ product_id: 1, counted: 18 }]) => rec('count', { items }, over);
const after = (stock, ...records) => app.applyRecords(stock, records, true);
const numbers = (stock) => [stock.products[0].on_hand, ...stock.products[0].lots.map((l) => l.quantity), ...stock.labels.flatMap((l) => [l.pieces, l.pieces_left])];
const done = (stock) => stock.counts.items.map((i) => i.done);

// ---- Today's list ----

test('the day changes at midnight in Manila, wherever the device is', () => {
  assert.equal(app.manilaDay('2026-06-01T15:59:59Z'), '2026-06-01');
  assert.equal(app.manilaDay('2026-06-01T16:00:00Z'), '2026-06-02');
  assert.match(app.manilaDay(), /^\d{4}-\d\d-\d\d$/);
});

test("today's list: what is still to be counted first, and none when the device has the list of another day", () => {
  const products = [P(), P({ id: 2, name: 'B' }), P({ id: 3, name: 'A' })];
  const items = [{ product_id: 1, done: true }, { product_id: 2, done: false }, { product_id: 3, done: false }, { product_id: 99, done: false }];
  const list = app.tasksOf(S({ products, counts: { day: app.manilaDay(), items } }));
  assert.deepEqual(list.map((t) => [t.product.name, t.done]), [['A', false], ['B', false], ['X', true]]); // 99 was deleted
  assert.equal(app.tasksOf(S({ products })), null);
  assert.deepEqual(app.tasksOf(S({ counts: { day: app.manilaDay(), items: [] } })), []);
});

test('a count does the task of its own day at once, also one that was not on the list for anybody', () => {
  assert.deepEqual(done(after(S(), count())), [true, false]);
  assert.deepEqual(done(after(S(), count({ made_at: '2026-06-01T10:00:00Z' }))), [false, false]); // yesterday's
  assert.deepEqual(done(after(S(), count({}, [{ product_id: 7, counted: 1 }]))), [false, false]);
});

// ---- Nobody reads on the device how many there should be ----

test('once it is counted the device knows no number any more, until Invex sends the new one', () => {
  const stock = S({ labels: [L(), L({ code: 'printed', status: 'printed', pieces: 7, pieces_left: 7 }), L({ code: 'other', product_id: 2 })] });
  const now = after(stock, count());
  assert.deepEqual(numbers(now), [null, null, null, null, null, 7, 7, 30, 5]);
  assert.deepEqual(now.products[0].lots.map((l) => l.lot), ['OLD', 'A']); // which lots there are is no secret
  assert.deepEqual(numbers(stock)[0], 20); // taken back: everything is as it was
});

test('what moves of a product nobody counted yet says nothing about how many there are', () => {
  const stock = S({ products: [OPEN()], labels: [L({ pieces: null, pieces_left: null })] });
  const all = [null, null, null, null, null];
  assert.deepEqual(numbers(after(stock, rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 3 }] }))), all);
  assert.deepEqual(numbers(after(stock, rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 3, label_code: CODE }] }))), all);
  assert.deepEqual(numbers(after(stock, rec('transfer_send', { items: [{ product_id: 1, quantity: 3, batch_id: 2 }] }))), all);
  assert.deepEqual(numbers(after(stock, rec('stock_in', { items: [{ product_id: 1, quantity: 3, lot: 'A', expiry: '2090-01-01' }] }))), all);
  assert.deepEqual(numbers(after(stock, count(), rec('stock_in', { items: [{ product_id: 1, quantity: 3 }] }))), all);
  const other = after(stock, rec('stock_in', { items: [{ product_id: 1, quantity: 3, lot: 'NEW', expiry: '2091-01-01' }] }));
  assert.deepEqual(other.products[0].lots.map((l) => [l.lot, l.quantity]), [['OLD', null], ['A', null], ['NEW', null]]);
});

test('what comes in of it still fills the open order, and its box is in stock', () => {
  const order = { id: 5, product_id: 1, quantity: 10, received: 0, expected_date: app.today(), ordered_at: '2026-06-01T00:00:00Z' };
  const now = after(S({ products: [OPEN()], restock_orders: [order], labels: [L({ status: 'printed', pieces: 7, pieces_left: 7 })] }), rec('stock_in', { items: [{ product_id: 1, quantity: 1, label_code: CODE }] }));
  assert.deepEqual([now.restock_orders[0].received, now.labels[0].status, now.labels[0].pieces, now.labels[0].pieces_left], [7, 'in_stock', null, null]);
});

test('without a number the lot that expires first is still named, never an expired one', () => {
  assert.deepEqual(app.pickLots(OPEN(), 3, 'used').map((p) => [p.lot.lot, p.quantity]), [['A', 3]]);
  assert.deepEqual(app.pickLots(OPEN(), 3, 'expired').map((p) => p.lot.lot), ['OLD']);
});

test('nobody can say whether it is low: it is not on the restock list, but named as one to count', () => {
  const stock = S({ products: [OPEN({ low_level: 5, fill_level: 10 }), OPEN({ id: 2, name: 'Not watched' }), P({ id: 3, name: 'Low', on_hand: 0, lots: [], low_level: 5, fill_level: 10 })] });
  assert.deepEqual(app.restockList(stock).map((r) => r.product.name), ['Low']);
  assert.deepEqual(app.toCount(stock).map((p) => p.name), ['X']);
  assert.deepEqual(app.toCount({ ...stock, counts: { day: app.manilaDay(), items: [{ product_id: 1, done: true }] } }), []); // its count waits on this device
});

test('a box without a number can be used; one that is known to be empty cannot', () => {
  assert.equal(app.labelTrouble({ status: 'in_stock', pieces_left: null }, true), '');
  assert.match(app.labelTrouble({ status: 'in_stock', pieces_left: 0 }, true), /nothing left/);
  assert.match(app.labelTrouble({ status: 'empty', pieces_left: null }, true), /nothing left/);
  const box = { product: OPEN(), raw: CODE, barcode: null, lot: 'A', expiry: '2090-01-01', count: null, label: L({ pieces: null, pieces_left: null }) };
  assert.equal(app.addBox([], box, { out: true })[0].quantity, '1');
  assert.equal(app.addBox([], box, { out: true, whole: true })[0].quantity, ''); // sent: how many are inside has to be counted
});

test('what an older Invex kept on the device still opens: no list for today, its transfers stay', () => {
  const { counts, ...old } = S({ transfers: [{ id: 1 }], etag: 'x' });
  assert.deepEqual(app.fromOlder(old, 4), { ...old, counts: { day: '', items: [] }, etag: null });
  assert.deepEqual(app.fromOlder(old, 3).transfers, []);
  assert.equal(app.tasksOf(app.fromOlder(old, 4)), null);
});

// ---- What is sent ----

const row = (over = {}) => ({ key: 1, product_id: 1, quantity: '18', raw: null, pack_size: null, lot: null, box: null, lotNo: '', expiry: '', ...over });
const sent = (...args) => JSON.parse(JSON.stringify(app.countData(...args)));

test('the count is sent as it was entered, and nothing entered is never sent as 0', () => {
  assert.deepEqual(sent(row()), { items: [{ product_id: 1, counted: 18 }] });
  assert.deepEqual(sent(row({ quantity: '0' })), { items: [{ product_id: 1, counted: 0 }] });
  assert.deepEqual(sent(row({ quantity: ' ' })), { items: [{ product_id: 1, counted: null }] });
  assert.deepEqual(sent(row({ raw: '4800000000033', chosen: true }), true), { items: [{ product_id: 1, counted: 18, as_used: true, code: '4800000000033', chosen: true }] });
  assert.deepEqual(sent(row({ raw: CODE, label: L() })), { items: [{ product_id: 1, counted: 18, code: CODE, label_code: CODE }] });
});

// ---- What the answer says ----

const answer = (over = {}) => ({ counted: 18, expected: 20, difference: -2, reported: 0, as_used: false, status: 'corrected', ...over });

test('the answer in words: only now how many Invex expected', () => {
  assert.equal(app.countText(answer()), 'You counted 18. Invex expected 20. Corrected.');
  assert.equal(app.countText(answer({ as_used: true })), 'You counted 18. Invex expected 20. Corrected: 2 recorded as used.');
  assert.equal(app.countText(answer({ counted: 21, difference: 1, as_used: true })), 'You counted 21. Invex expected 20. Corrected.');
  assert.equal(app.countText(answer({ counted: 3, difference: -17, status: 'waiting' })), 'You counted 3. Invex expected 20. An admin will check this.');
  assert.equal(app.countText(answer({ counted: 20, difference: 0, status: 'matched' })), 'You counted 20. Invex expected 20 too.');
  assert.equal(app.countText(answer({ reported: 2 })), 'You counted 18. Invex expected 20, without 2 that wait to be written off. Corrected.');
});

test('Record as expired puts the whole lot on a stock out, and never throws away a list that was begun', async () => {
  const { emptyList, withLot } = await import('../../frontend/src/lib/stockList.ts');
  const lot = { id: 7, lot: 'L7', expiry: '2020-01-31', quantity: 9 }, other = { ...lot, id: 8, lot: 'L8' };
  const first = withLot(emptyList, P(), lot, 6);
  assert.deepEqual([first.reason, first.rows.map((r) => [r.product_id, r.quantity, r.lot.id]), first.expired], ['expired', [[1, '6', 7]], []]);
  assert.equal(withLot(first, P(), lot, 6), first); // pressed twice
  assert.deepEqual(withLot(first, P(), other, 2).rows.map((r) => r.lot.id), [8, 7]);
  const begun = { ...emptyList, started: 5, rows: [{ ...first.rows[0], lot: null }] };
  const next = withLot(begun, P(), lot, 6);
  assert.deepEqual([next.reason, next.rows, next.expired.map((r) => r.lot.id), next.started], ['used', begun.rows, [7], 5]);
  // sent, and not answered yet: that list stays as it was sent
  assert.deepEqual(withLot({ ...first, sent: { id: 'x' } }, P(), other, 2).expired.map((r) => r.lot.id), [8]);
});

test('a held count says what was counted, also when that was 0', async () => {
  const { amountOf, canApply, itemText } = await import('../../frontend/src/lib/records.ts');
  assert.equal(itemText({ name: 'X', quantity: null, counted: 0 }), '0 × X');
  assert.equal(amountOf({ name: 'X', quantity: null, counted: 12, label_code: CODE }), 12);
  assert.equal(amountOf({ name: 'X', quantity: 0, label_code: CODE }), '1 box');
  assert.equal(canApply({ reason: 'count_waiting', details: { kind: 'count', items: [{ name: 'X', quantity: null, counted: 3, code: 'COUNT_WAITING' }] } }), true);
});

test('a number that is not told is not shown as 0, and a count is called a count', async () => {
  const { changeText, movementLabel } = await import('../../frontend/src/lib/movements.ts');
  assert.deepEqual([null, -3, '5'].map((quantity_change) => changeText({ quantity_change })), ['—', '−3', '+5']);
  assert.equal(movementLabel({ source_type: 'ORDER', quantity_change: null }), 'Stock out');
  assert.equal(movementLabel({ source_type: 'ADJUSTMENT', quantity_change: 2, reason_code: 'COUNT' }), 'Count');
  for (const reason_code of ['DAMAGED', 'EXPIRED']) assert.equal(movementLabel({ source_type: 'ADJUSTMENT', quantity_change: -2, reason_code }), 'Write-off');
  assert.equal(movementLabel({ source_type: 'ADJUSTMENT', quantity_change: 2 }), 'Correction');
  assert.equal(app.countText({ counted: null, expected: null, difference: null, reported: null, as_used: false, status: 'corrected' }), 'Invex has it.');
});
