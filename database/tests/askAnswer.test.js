// backend/services/askAnswer.js: the answer sentence is written from the rows. No database, no Groq. Run: pnpm test
require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compose } = require('../../backend/services/askAnswer');

const both = (input, ceb, en) => {
  assert.equal(compose({ locationName: null, ...input, lang: 'ceb' }), ceb);
  assert.equal(compose({ locationName: null, ...input, lang: 'en' }), en);
};
const stock = (location_name, on_hand, reorder_level, product_name = 'Hotdog') => ({ product_name, sku: 'S-1', location_name, on_hand, reorder_level });
const low = (product_name, location_name, current_stock, reorder_level) => ({ product_name, sku: 'S-1', location_name, current_stock, reorder_level });
const batch = (product_name, batch_no, quantity, days_until_expiry, location_name = 'Laboratory 1') => (
  { product_name, sku: 'S-1', batch_no, location_name, quantity, expiry_date: '2026-12-14', days_until_expiry });
const day = (d, h = 10) => new Date(2026, 11, d, h);

// ---- stock_of_product ----

test('stock: one location, none left', () => both(
  { tool: 'stock_of_product', args: { product: 'hotdog' }, rows: [stock('Laboratory 1', 0, 10)] },
  'Wala nay Hotdog sa Laboratory 1. Order na bay.',
  'Hotdog is out of stock at Laboratory 1. Order na bay.'));

test('stock: one location, at or below reorder level', () => {
  both({ tool: 'stock_of_product', args: {}, rows: [stock('Laboratory 1', 1, 10)] },
    'Naa pay 1 ka Hotdog sa Laboratory 1, ubos na sa reorder level nga 10. Order na bay.',
    'There are 1 Hotdog left at Laboratory 1, below the reorder level of 10. Order na bay.');
  both({ tool: 'stock_of_product', args: {}, rows: [stock('Laboratory 1', 10, 10)] },
    'Naa pay 10 ka Hotdog sa Laboratory 1, ubos na sa reorder level nga 10. Order na bay.',
    'There are 10 Hotdog left at Laboratory 1, below the reorder level of 10. Order na bay.');
});

test('stock: one location, above reorder level', () => both(
  { tool: 'stock_of_product', args: {}, rows: [stock('Laboratory 1', 28, 10, 'Keyboard')] },
  'Naa pay 28 ka Keyboard sa Laboratory 1. Okay pa, reorder level kay 10.',
  'There are 28 Keyboard at Laboratory 1. Still fine, the reorder level is 10.'));

test('stock: several locations give the total and the biggest, ties by location name', () => {
  both({ tool: 'stock_of_product', args: {}, rows: [stock('Laboratory 1', 1, 10), stock('Cafeteria', 6, 10), stock('Laboratory 2', 3, 10)] },
    'Naa pay 10 ka Hotdog sa 3 ka location. Pinakadaghan sa Cafeteria, 6.',
    'There are 10 Hotdog across 3 locations. Most at Cafeteria, with 6.');
  both({ tool: 'stock_of_product', args: {}, rows: [stock('Laboratory 1', 6, 10), stock('Cafeteria', 6, 10)] },
    'Naa pay 12 ka Hotdog sa 2 ka location. Pinakadaghan sa Cafeteria, 6.',
    'There are 12 Hotdog across 2 locations. Most at Cafeteria, with 6.');
});

// ---- low_stock ----

const SCREENSHOT = [
  low('Hotdog', 'Laboratory 1', 1, 10), low('Mouse Pad', 'Cafeteria', 0, 9), low('Samsung', 'Cafeteria', 6, 15),
  low('Mouse Pad', 'Laboratory 2', 1, 9), low('Bag', 'Laboratory 1', 3, 10), low('Acer Laptop', 'Cafeteria', 0, 5),
  low('Hotdog', 'Cafeteria', 6, 10), low('Phone', 'Laboratory 1', 2, 5), low('Samsung', 'Laboratory 4', 14, 15),
];

test('low stock: Febriel\'s screenshot, 9 rows across 4 locations', () => both(
  { tool: 'low_stock', args: {}, rows: SCREENSHOT },
  '9 ka produkto ubos na sa reorder level sa 4 ka location. Pinakaubos ang Acer Laptop sa Cafeteria ug Mouse Pad sa Cafeteria, wala nay nabilin. Order na bay.',
  '9 products are below reorder level across 4 locations. Lowest: Acer Laptop at Cafeteria and Mouse Pad at Cafeteria, with none left. Order na bay.'));

test('low stock: one location names it in the lead, never per item', () => both(
  { tool: 'low_stock', args: {}, locationName: 'Laboratory 1',
    rows: [low('Bag', 'Laboratory 1', 3, 10), low('Hotdog', 'Laboratory 1', 1, 10), low('Phone', 'Laboratory 1', 2, 5)] },
  '3 ka produkto ubos na sa reorder level sa Laboratory 1. Pinakaubos ang Hotdog, 1 nalang. Order na bay.',
  '3 products are below reorder level at Laboratory 1. Lowest: Hotdog, with 1 left. Order na bay.'));

test('low stock: one product, and at most two lowest named', () => {
  both({ tool: 'low_stock', args: {}, locationName: 'Cafeteria', rows: [low('Samsung', 'Cafeteria', 6, 15)] },
    'Usa ka produkto ubos na sa reorder level sa Cafeteria. Pinakaubos ang Samsung, 6 nalang. Order na bay.',
    '1 product is below reorder level at Cafeteria. Lowest: Samsung, with 6 left. Order na bay.');
  both({ tool: 'low_stock', args: {}, rows: [low('C', 'X', 0, 5), low('A', 'X', 0, 5), low('B', 'X', 0, 5)] },
    '3 ka produkto ubos na sa reorder level. Pinakaubos ang A ug B, wala nay nabilin. Order na bay.',
    '3 products are below reorder level. Lowest: A and B, with none left. Order na bay.');
});

// ---- expiring_batches ----

test('expiring: one batch, in days or today', () => {
  both({ tool: 'expiring_batches', args: { days: 30 }, rows: [batch('Bag', 'ASK-CHECK-1', 3, 12)] },
    'Usa ka batch ang ma-expire sulod sa 12 ka adlaw: 3 ka Bag, batch ASK-CHECK-1 sa Laboratory 1.',
    'One batch expires in 12 days: 3 Bag, batch ASK-CHECK-1 at Laboratory 1.');
  both({ tool: 'expiring_batches', args: { days: 30 }, rows: [batch('Bag', 'B-1', 3, 0)] },
    'Usa ka batch ang ma-expire karon: 3 ka Bag, batch B-1 sa Laboratory 1.',
    'One batch expires today: 3 Bag, batch B-1 at Laboratory 1.');
});

test('expiring: several batches lead with the count, first by days left', () => {
  both({ tool: 'expiring_batches', args: { days: 30 }, locationName: 'Laboratory 1',
    rows: [batch('Milk', 'M-2', 5, 20), batch('Bag', 'B-1', 3, 12)] },
  '2 ka batch (2 ka produkto) ang ma-expire sulod sa 30 ka adlaw sa Laboratory 1. Pinakauna ang Bag, batch B-1, ma-expire sulod sa 12 ka adlaw.',
  '2 batches (2 products) expire within 30 days at Laboratory 1. First: Bag, batch B-1, expires in 12 days.');
  both({ tool: 'expiring_batches', args: { days: 7 }, rows: [batch('Milk', 'M-2', 5, 2), batch('Bag', 'B-1', 3, 0)] },
    '2 ka batch (2 ka produkto) ang ma-expire sulod sa 7 ka adlaw. Pinakauna ang Bag, batch B-1, ma-expire karon.',
    '2 batches (2 products) expire within 7 days. First: Bag, batch B-1, expires today.');
});

test('expiring: one batch always names its own location', () => both(
  { tool: 'expiring_batches', args: { days: 30 }, rows: [batch('Bag', 'B-1', 3, 12, 'Cafeteria')] },
  'Usa ka batch ang ma-expire sulod sa 12 ka adlaw: 3 ka Bag, batch B-1 sa Cafeteria.',
  'One batch expires in 12 days: 3 Bag, batch B-1 at Cafeteria.'));

// ---- product_movements ----

const move = (movement_date, quantity_change, source_type) => (
  { movement_date, product_name: 'Hotdog', sku: 'S-1', location_name: 'Laboratory 1', quantity_change, source_type });

test('movements: latest first, signed quantity, date as Dec 2', () => {
  both({ tool: 'product_movements', args: { days: 30 }, locationName: 'Laboratory 1',
    rows: [move(day(1), 5, 'IN'), move(day(2), -3, 'OUT'), move(day(1, 8), 4, 'IN')] },
  '3 ka lihok sa stock sa Hotdog sulod sa 30 ka adlaw sa Laboratory 1. Ulahi: OUT -3 sa Dec 2.',
  '3 stock movements for Hotdog in the last 30 days at Laboratory 1. Latest: OUT -3 on Dec 2.');
  both({ tool: 'product_movements', args: { days: 7 }, rows: [move(day(1), 5, 'IN')] },
    'Usa ka lihok sa stock sa Hotdog sulod sa 7 ka adlaw. Ulahi: IN +5 sa Dec 1.',
    '1 stock movement for Hotdog in the last 7 days. Latest: IN +5 on Dec 1.');
  both({ tool: 'product_movements', args: { days: 7 }, rows: [move(day(1), null, 'ADJUSTMENT')] },
    'Usa ka lihok sa stock sa Hotdog sulod sa 7 ka adlaw. Ulahi: ADJUSTMENT sa Dec 1.',
    '1 stock movement for Hotdog in the last 7 days. Latest: ADJUSTMENT on Dec 1.');
});

// ---- orders ----

const order = (order_date, reference_no, item_count) => (
  { order_date, order_type: 'TRANSFER', reference_no, source_location_name: 'A', destination_location_name: 'B', item_count, total_quantity: 9 });

test('orders: latest first, transfers named as transfers', () => {
  both({ tool: 'orders', args: { type: 'TRANSFER', days: 30 }, locationName: 'Laboratory 1',
    rows: [order(day(1), 'TR-1', 1), order(day(2), 'TR-2', 3)] },
  '2 ka transfer sulod sa 30 ka adlaw sa Laboratory 1. Ulahi: TR-2 sa Dec 2, 3 ka item.',
  '2 transfers in the last 30 days at Laboratory 1. Latest: TR-2 on Dec 2, 3 items.');
  both({ tool: 'orders', args: { days: 7 }, rows: [order(day(1), 'OUT-9', 1)] },
    'Usa ka order sulod sa 7 ka adlaw. Ulahi: OUT-9 sa Dec 1, 1 ka item.',
    '1 order in the last 7 days. Latest: OUT-9 on Dec 1, 1 item.');
  both({ tool: 'orders', args: { type: 'IN', days: 7 }, rows: [order(day(1), 'A', 2), order(day(2), 'B', 2)] },
    '2 ka order sulod sa 7 ka adlaw. Ulahi: B sa Dec 2, 2 ka item.',
    '2 orders in the last 7 days. Latest: B on Dec 2, 2 items.');
});

test('orders: an order with no reference leaves the reference out', () => both(
  { tool: 'orders', args: { days: 7 }, rows: [order(day(1), null, 2)] },
  'Usa ka order sulod sa 7 ka adlaw. Ulahi: Dec 1, 2 ka item.',
  '1 order in the last 7 days. Latest: Dec 1, 2 items.'));

// ---- top_movers ----

const mover = (product_name, location_name, units_out) => ({ product_name, sku: 'S-1', location_name, units_out, on_hand: 4 });

test('fast movers name at most two, biggest first', () => {
  both({ tool: 'top_movers', args: { direction: 'fast', days: 30 },
    rows: [mover('Bag', 'Laboratory 1', 3), mover('Hotdog', 'Laboratory 1', 12), mover('Phone', 'Laboratory 1', 7)] },
  'Pinakakusog mahalin ang Hotdog: 12 ka nahalin sulod sa 30 ka adlaw. Sunod ang Phone, 7.',
  'Fastest seller: Hotdog, 12 sold in the last 30 days. Next: Phone, 7.');
  both({ tool: 'top_movers', args: { direction: 'fast', days: 30 }, rows: [mover('Hotdog', 'Laboratory 1', 12), mover('Hotdog', 'Cafeteria', 12)] },
    'Pinakakusog mahalin ang Hotdog sa Laboratory 1: 12 ka nahalin sulod sa 30 ka adlaw. Sunod ang Hotdog sa Cafeteria, 12.',
    'Fastest seller: Hotdog at Laboratory 1, 12 sold in the last 30 days. Next: Hotdog at Cafeteria, 12.');
  both({ tool: 'top_movers', args: { direction: 'fast', days: 7 }, rows: [mover('Bag', 'X', 2)] },
    'Pinakakusog mahalin ang Bag: 2 ka nahalin sulod sa 7 ka adlaw.',
    'Fastest seller: Bag, 2 sold in the last 7 days.');
});

test('slow movers name the slowest, none sold said plainly', () => {
  both({ tool: 'top_movers', args: { direction: 'slow', days: 30 }, rows: [mover('Hotdog', 'X', 12), mover('Bag', 'X', 3)] },
    'Pinakahinay mahalin ang Bag: 3 ra ka nahalin sulod sa 30 ka adlaw.',
    'Slowest seller: Bag, 3 sold in the last 30 days.');
  both({ tool: 'top_movers', args: { direction: 'slow', days: 30 }, rows: [mover('Phone', 'X', 0), mover('Bag', 'X', 0)] },
    'Pinakahinay mahalin ang Bag: wala gyud nahalin sulod sa 30 ka adlaw.',
    'Slowest seller: Bag, none sold in the last 30 days.');
});

// ---- every number comes from the data ----

// Dates, batch codes and location names are copied text, not numbers.
const numbers = (s) => (s.replace(/Dec \d+|batch [^\s,.]+|Laboratory \d+/g, '').match(/\d+/g) || []).map(Number);

test('every number in a composed sentence is a cell, a parameter, n, m or a sum', () => {
  const cases = [
    [{ tool: 'low_stock', args: {}, rows: SCREENSHOT }, [9, 4, 0, ...SCREENSHOT.map((r) => r.current_stock)]],
    [{ tool: 'stock_of_product', args: {}, rows: [stock('A', 1, 10), stock('B', 6, 10)] }, [7, 2, 1, 6, 10]],
    [{ tool: 'expiring_batches', args: { days: 30 }, rows: [batch('Bag', 'B-1', 3, 12)] }, [30, 3, 12]],
    [{ tool: 'top_movers', args: { direction: 'fast', days: 30 }, rows: [mover('Bag', 'X', 3), mover('Hotdog', 'X', 12)] }, [30, 3, 12]],
  ];
  for (const [input, allowed] of cases) {
    for (const lang of ['ceb', 'en']) {
      const s = compose({ ...input, lang, locationName: null });
      for (const n of numbers(s)) assert.ok(allowed.includes(n), `${n} in "${s}"`);
    }
  }
});

test('rows are sorted inside compose, never trusted from the query', () => {
  const shuffled = [...SCREENSHOT].reverse();
  assert.equal(compose({ tool: 'low_stock', args: {}, rows: shuffled, lang: 'ceb', locationName: null }),
    compose({ tool: 'low_stock', args: {}, rows: SCREENSHOT, lang: 'ceb', locationName: null }));
});

// ---- exact time windows ----

const outOrder = (d, ref = 'R-1') => ({ order_date: day(d), order_type: 'OUT', reference_no: ref, source_location_name: 'Laboratory 1',
  destination_location_name: null, item_count: 2, total_quantity: 5 });

test('orders describe the window that was actually read', () => {
  const input = { tool: 'orders', args: {}, rows: [outOrder(1)], locationName: 'Laboratory 1' };
  both({ ...input, window: { from: '2026-12-01', to: '2026-12-01', name: 'yesterday' } },
    'Usa ka order gahapon sa Laboratory 1. Ulahi: R-1 sa Dec 1, 2 ka item.',
    '1 order yesterday at Laboratory 1. Latest: R-1 on Dec 1, 2 items.');
  both({ ...input, window: { from: '2026-12-01', to: '2026-12-02', name: 'this_month' } },
    'Usa ka order karong bulana (Dec 1–Dec 2) sa Laboratory 1. Ulahi: R-1 sa Dec 1, 2 ka item.',
    '1 order this month (Dec 1–Dec 2) at Laboratory 1. Latest: R-1 on Dec 1, 2 items.');
  both({ ...input, window: { from: '2026-11-23', to: '2026-11-29', name: 'last_week' } },
    'Usa ka order sa miaging semana (Nov 23–Nov 29) sa Laboratory 1. Ulahi: R-1 sa Dec 1, 2 ka item.',
    '1 order last week (Nov 23–Nov 29) at Laboratory 1. Latest: R-1 on Dec 1, 2 items.');
  both({ ...input, window: { days: 7 } },
    'Usa ka order sulod sa 7 ka adlaw sa Laboratory 1. Ulahi: R-1 sa Dec 1, 2 ka item.',
    '1 order in the last 7 days at Laboratory 1. Latest: R-1 on Dec 1, 2 items.');
});

test('expiring batches over a named window', () => both(
  { tool: 'expiring_batches', args: { days: 29 }, rows: [batch('Bag', 'B-1', 3, 12), batch('Cup', 'C-1', 2, 20)],
    locationName: 'Laboratory 1', window: { from: '2026-12-02', to: '2026-12-31', name: 'this_month' } },
  '2 ka batch (2 ka produkto) ang ma-expire karong bulana (Dec 2–Dec 31) sa Laboratory 1. Pinakauna ang Bag, batch B-1, ma-expire sulod sa 12 ka adlaw.',
  '2 batches (2 products) expire this month (Dec 2–Dec 31) at Laboratory 1. First: Bag, batch B-1, expires in 12 days.'));

test('top movers counted back from today say so', () => both(
  { tool: 'top_movers', args: { direction: 'fast', days: 7 },
    rows: [{ product_name: 'Hotdog', sku: 'S', location_name: 'Laboratory 1', units_out: 4, on_hand: 1 }],
    window: { days: 7, counted: true } },
  'Pinakakusog mahalin ang Hotdog: 4 ka nahalin sulod sa 7 ka adlaw. Giihap pabalik gikan karon.',
  'Fastest seller: Hotdog, 4 sold in the last 7 days. Counted back from today.'));

test('expiring: a batch with no recorded quantity is named without a count', () => both(
  { tool: 'expiring_batches', args: { days: 30 }, rows: [batch('Extension', 'INIT-1', 0, 27)] },
  'Usa ka batch ang ma-expire sulod sa 27 ka adlaw: Extension, batch INIT-1 sa Laboratory 1.',
  'One batch expires in 27 days: Extension, batch INIT-1 at Laboratory 1.'));

// ---- expired batches (status expired: past expiry, still holding stock) ----

test('expired: one batch', () => {
  both({ tool: 'expiring_batches', args: { status: 'expired' }, rows: [batch('Milk', 'M-1', 4, -6)] },
    'Usa ka batch ang na-expire na: 4 ka Milk, batch M-1 sa Laboratory 1, 6 ka adlaw ang nilabay.',
    'One batch has expired: 4 Milk, batch M-1 at Laboratory 1, 6 days ago.');
});

test('expired: several batches lead with the most recent expiry', () => {
  const rows = [batch('Milk', 'M-1', 4, -40), batch('Bag', 'B-1', 2, -3), batch('Milk', 'M-2', 1, -10)];
  both({ tool: 'expiring_batches', args: { status: 'expired' }, rows, locationName: 'Laboratory 1' },
    '3 ka batch (2 ka produkto) ang na-expire na ug naa pay stock sa Laboratory 1. Pinakabag-o ang Bag, batch B-1, na-expire 3 ka adlaw ang nilabay, 2 pa ang nabilin.',
    '3 batches (2 products) have expired and still hold stock at Laboratory 1. Most recent: Bag, batch B-1, expired 3 days ago, 2 left.');
  both({ tool: 'expiring_batches', args: { status: 'expired', days: 14 }, rows: [batch('Milk', 'M-1', 4, -5), batch('Milk', 'M-2', 1, -9)] },
    '2 ka batch (usa ka produkto) ang na-expire na ug naa pay stock. Pinakabag-o ang Milk, batch M-1, na-expire 5 ka adlaw ang nilabay, 4 pa ang nabilin.',
    '2 batches (1 product) have expired and still hold stock. Most recent: Milk, batch M-1, expired 5 days ago, 4 left.');
});
