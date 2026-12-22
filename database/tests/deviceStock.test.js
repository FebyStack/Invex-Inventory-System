// The stock a device shows before its records are sent follows the server's rules (backend/services/records).
// Node strips the types of the app's own file. Run: pnpm test
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let applyRecords;
let pickLots;
before(async () => { ({ applyRecords, pickLots } = await import('../../frontend/src/lib/offline/stock.ts')); });

const P = (over = {}) => ({ id: 1, name: 'X', sku: 'X', unit_of_measure: null, track_expiry: true, low: 0, on_hand: 20, lots: [{ id: 1, lot: 'OLD', expiry: '2020-01-01', quantity: 6 }, { id: 2, lot: 'A', expiry: '2090-01-01', quantity: 5 }, { id: 3, lot: 'B', expiry: '2091-01-01', quantity: 5 }], ...over }); // 4 in no lot
const rec = (kind, data) => ({ id: 'x', kind, location_id: 1, made_at: '', v: 1, data });
const run = (p, ...r) => { const [x] = applyRecords([p], r, false); return [x.on_hand, x.lots.map((l) => `${l.lot}:${l.quantity}`).join(' ')]; };
test('first to expire, never expired', () => assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 7 }] })), [13, 'OLD:6 B:3']));
test('then pieces in no lot, then expired', () => { assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 14 }] })), [6, 'OLD:6']); assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 16 }] })), [4, 'OLD:4']); });
test('more than there is stops at 0', () => assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 99 }] })), [0, '']));
test('chosen lot first', () => assert.deepEqual(run(P(), rec('stock_out', { reason: 'used', items: [{ product_id: 1, quantity: 6, batch_id: 3, lot: 'B' }] })), [14, 'OLD:6 A:4']));
test('staff write-off waits, admin write-off moves', () => { const r = rec('stock_out', { reason: 'expired', items: [{ product_id: 1, quantity: 2 }] }); assert.equal(run(P(), r)[0], 20); assert.equal(applyRecords([P()], [r], true)[0].lots[0].quantity, 4); });
test('damaged takes any lot; untracked takes old last', () => { assert.equal(pickLots(P(), 1, 'damaged')[0].lot.lot, 'OLD'); assert.equal(pickLots(P({ track_expiry: false }), 1, 'used')[0].lot.lot, 'A'); assert.equal(pickLots(P({ track_expiry: false }), 11, 'used')[2].lot.lot, 'OLD'); });
test('stock in names', () => { assert.deepEqual(run(P({ lots: [], on_hand: 0 }), rec('stock_in', { items: [{ product_id: 1, quantity: 2, expiry: '2090-02-02' }, { product_id: 1, quantity: 3, expiry: '2090-02-02', lot: 'lx' }, { product_id: 1, quantity: 1, expiry: '2090-03-03', lot: 'LX' }] })), [6, 'EXP 2090-02-02:2 lx:3 LX (2090-03-03):1']); });
test('unknown kind or shape changes nothing', () => { const p = [P()]; assert.equal(applyRecords(p, [rec('count', { odd: 1 }), rec('stock_out', null)], true), p); });
