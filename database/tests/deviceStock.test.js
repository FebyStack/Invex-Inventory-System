// The stock a device shows before its records are sent follows the server's rules (backend/services/records).
// Node strips the types of the app's own file. Run: pnpm test
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let applyRecords;
let pickLots;
let restockList;
let openOrders;
let fromOlder;
before(async () => { ({ applyRecords, pickLots, restockList, openOrders, fromOlder } = await import('../../frontend/src/lib/offline/stock.ts')); });

const P = (over = {}) => ({ id: 1, name: 'X', sku: 'X', unit_of_measure: null, track_expiry: true, low_level: 0, fill_level: 0, on_hand: 20, lots: [{ id: 1, lot: 'OLD', expiry: '2020-01-01', quantity: 6 }, { id: 2, lot: 'A', expiry: '2090-01-01', quantity: 5 }, { id: 3, lot: 'B', expiry: '2091-01-01', quantity: 5 }], ...over }); // 4 in no lot
const rec = (kind, data) => ({ id: 'x', kind, location_id: 1, made_at: '2026-06-01T00:00:00Z', v: 1, data });
const S = (p, over = {}) => ({ site: { id: 1, name: 'Site A' }, products: [p], restock_orders: [], labels: [], transfers: [], ...over });
const run = (p, ...r) => { const [x] = applyRecords(S(p), r, false).products; return [x.on_hand, x.lots.map((l) => `${l.lot}:${l.quantity}`).join(' ')]; };
test('first to expire, never expired', () => assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 7 }] })), [13, 'OLD:6 B:3']));
test('then pieces in no lot, then expired', () => { assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 14 }] })), [6, 'OLD:6']); assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 16 }] })), [4, 'OLD:4']); });
test('more than there is stops at 0', () => assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 99 }] })), [0, '']));
test('chosen lot first', () => assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 6, batch_id: 3, lot: 'B' }] })), [14, 'OLD:6 A:4']));
test('staff write-off waits, admin write-off moves', () => { const r = rec('stock_out', { reason: 'expired', items: [{ product_id: 1, quantity: 2 }] }); assert.equal(run(P(), r)[0], 20); assert.equal(applyRecords(S(P()), [r], true).products[0].lots[0].quantity, 4); });
test('damaged takes any lot; untracked takes old last', () => { assert.equal(pickLots(P(), 1, 'damaged')[0].lot.lot, 'OLD'); assert.equal(pickLots(P({ track_expiry: false }), 1, 'used')[0].lot.lot, 'A'); assert.equal(pickLots(P({ track_expiry: false }), 11, 'used')[2].lot.lot, 'OLD'); });
test('stock in names', () => { assert.deepEqual(run(P({ lots: [], on_hand: 0 }), rec('stock_in', { items: [{ product_id: 1, quantity: 2, expiry: '2090-02-02' }, { product_id: 1, quantity: 3, expiry: '2090-02-02', lot: 'lx' }, { product_id: 1, quantity: 1, expiry: '2090-03-03', lot: 'LX' }] })), [6, 'EXP 2090-02-02:2 lx:3 LX (2090-03-03):1']); });
test('a lot that is used up takes the date of what comes in', () => {
  const [p] = applyRecords(S(P({ lots: [{ id: 2, lot: 'A', expiry: '2090-01-01', quantity: 5 }], on_hand: 5 })), [rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 5 }] }), rec('stock_in', { items: [{ product_id: 1, quantity: 2, lot: 'a', expiry: '2091-02-02' }] })], false).products;
  assert.deepEqual(p.lots, [{ id: 2, lot: 'A', expiry: '2091-02-02', quantity: 2 }]);
  // A lot that already has its date in its name is found by the name on the box.
  const two = [{ id: 2, lot: 'A', expiry: '2090-01-01', quantity: 5 }, { id: 3, lot: 'A (2091-02-02)', expiry: '2091-02-02', quantity: 1 }];
  assert.deepEqual(run(P({ lots: two, on_hand: 6 }), rec('stock_in', { items: [{ product_id: 1, quantity: 2, lot: 'A', expiry: '2091-02-02' }] })), [8, 'A:5 A (2091-02-02):3']);
});
test('unknown kind or shape changes nothing', () => { const p = S(P()); assert.equal(applyRecords(p, [rec('count', { odd: 1 }), rec('stock_out', null)], true), p); });

// ---- Labels ----
const L = (over = {}) => ({ code: 'IVX-AAAAAAAAAAAAAAAA', product_id: 1, pieces: 30, pieces_left: 30, lot: 'BOX', expiry: '2092-01-01', status: 'printed', ...over });
const item = (over = {}) => ({ product_id: 1, label_code: L().code, ...over });
const empty = () => P({ lots: [], on_hand: 0 });
const boxes = (stock, ...r) => { const { products: [p], labels: [l] } = applyRecords(stock, r, false); return [p.on_hand, p.lots.map((x) => `${x.lot}:${x.quantity}`).join(' '), l.pieces_left, l.status]; };

test('a labelled box comes in once, with all its pieces and its own lot', () => {
  const stock = S(empty(), { labels: [L()] });
  const record = rec('stock_in', { items: [item({ quantity: 2, lot: 'typed', expiry: '2099-01-01' })] });
  assert.deepEqual(boxes(stock, record), [30, 'BOX:30', 30, 'in_stock']);
  assert.deepEqual(boxes(stock, record, record), [30, 'BOX:30', 30, 'in_stock']);
  assert.deepEqual(stock.labels[0], L()); // undo: without the record everything is as it was
  assert.deepEqual(boxes(S(empty(), { labels: [L({ lot: null, expiry: null })] }), rec('stock_in', { items: [item({ expiry: '2099-01-01' })] })), [30, 'EXP 2099-01-01:30', 30, 'in_stock']);
  for (const status of ['in_stock', 'empty', 'void']) assert.equal(boxes(S(empty(), { labels: [L({ status })] }), record)[0], 0);
});
test('a box is taken from its own lot, and never below nothing', () => {
  const stock = S(P({ on_hand: 25, lots: [{ id: 2, lot: 'A', expiry: '2090-01-01', quantity: 5 }, { id: 9, lot: 'BOX', expiry: '2092-01-01', quantity: 20 }] }), { labels: [L({ status: 'in_stock', pieces_left: 18 })] });
  const out = (quantity, reason = 'used') => rec('stock_out', { reason, items: [item({ quantity })] });
  assert.deepEqual(boxes(stock, out(12)), [13, 'A:5 BOX:8', 6, 'in_stock']);
  assert.deepEqual(boxes(stock, out(12), out(6)), [7, 'A:5 BOX:2', 0, 'empty']);
  assert.deepEqual(boxes(stock, out(99)), [7, 'A:5 BOX:2', 0, 'empty']);
  assert.deepEqual(boxes(stock, out(3, 'damaged')), [25, 'A:5 BOX:20', 18, 'in_stock']); // waits for an admin
  assert.deepEqual(boxes(S(P(), { labels: [L()] }), out(3)), [20, 'OLD:6 A:5 B:5', 30, 'printed']); // never received
});
test('a label the device does not know, or of another product, changes nothing', () => {
  const stock = S(P(), { labels: [L({ product_id: 2 })] });
  assert.equal(applyRecords(stock, [rec('stock_in', { items: [item()] }), rec('stock_out', { reason: 'used', items: [item({ quantity: 1, label_code: 'IVX-BBBBBBBBBBBBBBBB' })] })], true), stock);
});

// ---- The restock list ----
const low = (over = {}) => P({ low_level: 5, fill_level: 30, on_hand: 7, lots: [{ id: 1, lot: 'OLD', expiry: '2020-01-01', quantity: 3 }], ...over });
const O = (over = {}) => ({ id: 8, product_id: 1, quantity: 20, received: 0, expected_date: '2090-01-01', ordered_at: '2026-01-01T00:00:00Z', ...over });
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const list = (stock) => restockList(stock).map((r) => [r.state, r.amount, r.on_order, r.expired, r.order_id, r.expected_date]);

test('low counts what can be used; both levels at 0 is never on the list', () => {
  assert.deepEqual(list(S(low())), [['to_order', 26, 0, 3, null, null]]);
  assert.deepEqual(list(S(low({ on_hand: 9 }))), []); // 6 to use
  assert.deepEqual(list(S(low({ low_level: 0, fill_level: 0, on_hand: 0, lots: [] }))), []);
  assert.deepEqual(list(S(low({ low_level: 0, fill_level: 4, on_hand: 0, lots: [] }))), [['to_order', 4, 0, 0, null, null]]);
});
test('ordered until the expected day, late after it, and first on the list then', () => {
  assert.deepEqual(list(S(low(), { restock_orders: [O({ received: 4 })] })), [['ordered', 10, 16, 3, 8, '2090-01-01']]);
  assert.deepEqual(list(S(low(), { restock_orders: [O({ quantity: 99, expected_date: day(-13) })] })), [['late', 0, 99, 3, 8, day(-13)]]);
  assert.deepEqual(list(S(low(), { restock_orders: [O(), O({ id: 7, expected_date: day(-1) })] })), [['ordered', 0, 40, 3, 8, '2090-01-01']]);
  const stock = S(low(), { restock_orders: [O({ product_id: 3, expected_date: day(-1) }), O({ product_id: 2 })] });
  stock.products.push(low({ id: 2, name: 'A' }), low({ id: 3, name: 'Z' }), low({ id: 4, name: 'B' }));
  assert.deepEqual(restockList(stock).map((r) => r.product.id), [3, 4, 1, 2]);
});
test('what comes in fills the oldest order first; the rest is still waited for, also when the item is off the list', () => {
  const stock = S(low({ on_hand: 0, lots: [] }), { restock_orders: [O({ id: 1, quantity: 3 }), O({ id: 2 })] });
  const came = (quantity, over) => applyRecords(stock, [{ ...rec('stock_in', { items: [{ product_id: 1, quantity }] }), ...over }], false);
  const open = (now) => openOrders(now).map((o) => [o.id, o.received, o.quantity]);
  assert.deepEqual(open(came(4)), [[2, 1, 20]]);
  assert.deepEqual(list(came(4)), [['ordered', 7, 19, 0, 2, '2090-01-01']]);
  assert.deepEqual([open(came(6)), list(came(6))], [[[2, 3, 20]], []]);
  assert.deepEqual([open(came(23)), list(came(23))], [[], []]);
  assert.deepEqual(open(came(6, { made_at: '2025-12-31T00:00:00Z' })), [[1, 0, 3], [2, 0, 20]], 'it came before they were ordered');
});
test('an order is over 14 days after its expected date', () => {
  const stock = S(low({ on_hand: 0, lots: [] }), { restock_orders: [O({ expected_date: day(-14) })] });
  assert.deepEqual([list(stock), openOrders(stock)], [[['to_order', 30, 0, 0, null, null]], []]);
  assert.equal(applyRecords(stock, [rec('stock_in', { items: [{ product_id: 1, quantity: 4 }] })], false).restock_orders[0].received, 0);
});

test('what an older Invex kept on the device still opens', () => {
  const { low_level, fill_level, ...before } = P();
  const old = { site: { id: 1, name: 'Site A' }, products: [{ ...before, low: 5 }, { ...before, id: 2, low: null }], sites: [], etag: 'x', people: [{ id: 3 }] };
  const now = fromOlder(old, 2);
  assert.deepEqual(now.products, [{ ...before, low_level: 5, fill_level: 10 }, { ...before, id: 2, low_level: 0, fill_level: 0 }]);
  assert.deepEqual([now.restock_orders, now.labels, now.transfers, now.etag, now.people, now.site.name], [[], [], [], null, [{ id: 3 }], 'Site A']);
  assert.equal(applyRecords(now, [rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 4 }] })], false).products[0].on_hand, 16);
});
test('an Invex with labels and levels keeps them; only its transfers are fetched again', () => {
  const order = { id: 1, product_id: 1, quantity: 9, received: 0, expected_date: '2090-01-01', ordered_at: '2026-01-01T00:00:00Z' };
  const old = { ...S(P({ low_level: 5, fill_level: 30 }), { restock_orders: [order], labels: [L()] }), sites: [], etag: 'x' };
  assert.deepEqual(fromOlder(old, 3), { ...old, transfers: [], counts: { day: '', items: [] }, etag: null });
});
