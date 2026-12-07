require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectLang, line, noRowsLine, chooseSystem } = require('../../backend/services/askText');

const KEYS = ['cant_answer', 'cant_answer_admin', 'cant_answer_sub', 'read_only', 'forbidden_location', 'unknown_location', 'which_location', 'product_not_found', 'which_product', 'no_rows', 'private_activity', 'private_audit', 'navigate', 'needs_migration', 'rate_limited', 'ai_busy', 'ai_unavailable', 'ai_off', 'no_revenue'];
const VARS = { loc: 'A', text: 't', codes: 'A, B', list: 'x, y', label: 'l', n: 3, page: 'Orders', file: '011_ask.sql', s: 9 };

test('detectLang finds Bisaya and Tagalog', () => {
  assert.equal(detectLang('pila pay nabilin nga amoxicillin'), 'ceb');
  assert.equal(detectLang('ilan pa ang natitira'), 'ceb');
  assert.equal(detectLang('what is low on stock'), 'en');
  assert.equal(detectLang(''), 'en');
});

test('every line exists in both languages', () => {
  for (const k of KEYS) {
    const en = line(k, 'en', VARS);
    const ceb = line(k, 'ceb', VARS);
    assert.ok(en && ceb, k);
    // Page navigation is English in both (Febriel, 2026-12-02); every other line is translated.
    if (k === 'navigate') assert.equal(en, ceb, k);
    else assert.notEqual(en, ceb, k);
  }
});

test('lines fill placeholders and leave none', () => {
  for (const k of KEYS) for (const lang of ['en', 'ceb']) assert.ok(!line(k, lang, VARS).includes('{'), `${k} ${lang}`);
});

const REFUSALS = {
  en: { cant_answer: "I can't answer that. I can only read stock, low stock, expiry, orders, movers and run-out dates.",
    cant_answer_sub: "I can't answer that. I can only read stock, low stock, expiry, orders, movers, run-out dates and activity at your location.",
    cant_answer_admin: "I can't answer that. I can only read stock, low stock, expiry, orders, movers, run-out dates, activity and audit." },
  ceb: { cant_answer: 'Dili nako na matubag. Stock, low stock, expiry, orders, movers ug kanus-a mahurot ra akong mabasa.',
    cant_answer_sub: 'Dili nako na matubag. Stock, low stock, expiry, orders, movers, kanus-a mahurot ug activity sa imong location ra akong mabasa.',
    cant_answer_admin: 'Dili nako na matubag. Stock, low stock, expiry, orders, movers, kanus-a mahurot, activity ug audit ra akong mabasa.' },
};

for (const lang of ['en', 'ceb']) for (const [key, text] of Object.entries(REFUSALS[lang])) {
  test(`refusal ${key} in ${lang} is the approved line`, () => assert.equal(line(key, lang), text));
}

test('chooseSystem carries role, date, locations and the refusal rule', () => {
  const s = chooseSystem({ role: 'staff', today: '2026-12-02', locationNames: ['Main Store'], lang: 'en' });
  for (const part of ['staff', '2026-12-02', 'Main Store', 'Cebuano (Bisaya), Tagalog, English or a mix', 'call no tool']) assert.ok(s.includes(part), part);
});

// The nothing-found sentence per tool: [tool, args, ceb, en]; {L} marks where " sa loc" / " at loc" goes.
const NO_ROWS = [
  ['stock_of_product', {}, 'Wala nay stock ang Hotdog{L}.', 'Hotdog has no stock{L}.'],
  ['low_stock', {}, 'Walay produkto nga ubos sa reorder level{L}.', 'Nothing is below reorder level{L}.'],
  ['expiring_batches', { days: 14 }, 'Walay batch nga ma-expire sulod sa 14 ka adlaw{L}.', 'No batch expires in the next 14 days{L}.'],
  ['expiring_batches', { status: 'expired' }, 'Walay na-expire nga batch nga naa pay stock{L}.', 'No expired batch still holds stock{L}.'],
  ['product_movements', { days: 30 }, 'Walay lihok sa stock sa Hotdog sulod sa 30 ka adlaw{L}.', 'No stock movement for Hotdog in the last 30 days{L}.'],
  ['orders', { days: 7 }, 'Walay order sulod sa 7 ka adlaw{L}.', 'No orders in the last 7 days{L}.'],
  ['orders', { days: 7, type: 'IN' }, 'Walay order sulod sa 7 ka adlaw{L}.', 'No orders in the last 7 days{L}.'],
  ['orders', { days: 7, type: 'OUT' }, 'Walay order sulod sa 7 ka adlaw{L}.', 'No orders in the last 7 days{L}.'],
  ['orders', { days: 30, type: 'TRANSFER' }, 'Walay transfer sulod sa 30 ka adlaw{L}.', 'No transfers in the last 30 days{L}.'],
  ['top_movers', { days: 30 }, 'Walay nahalin sulod sa 30 ka adlaw{L}.', 'Nothing sold in the last 30 days{L}.'],
  ['recent_activity', { days: 7 }, 'Walay activity sulod sa 7 ka adlaw{L}.', 'No activity in the last 7 days{L}.'],
];

for (const [name, args, ceb, en] of NO_ROWS) for (const [lang, want] of [['ceb', ceb], ['en', en]]) {
  const label = `${name} ${args.type || ''} in ${lang}`;
  test(`no rows: ${label} with a location`, () => assert.equal(
    noRowsLine(lang, { tool: name, args, product: { name: 'Hotdog' }, loc: 'Laboratory 1' }),
    want.replace('{L}', lang === 'ceb' ? ' sa Laboratory 1' : ' at Laboratory 1')));
  test(`no rows: ${label} without a location`, () => assert.equal(
    noRowsLine(lang, { tool: name, args, product: { name: 'Hotdog' }, loc: null }), want.replace('{L}', '')));
}

test('no rows: audit_changes never carries a location', () => {
  assert.equal(noRowsLine('ceb', { tool: 'audit_changes', args: { days: 7 }, loc: 'Laboratory 1' }), 'Walay kausaban sulod sa 7 ka adlaw.');
  assert.equal(noRowsLine('en', { tool: 'audit_changes', args: { days: 7 }, loc: null }), 'No changes in the last 7 days.');
});

test('no rows: an unlisted tool keeps the generic line', () => {
  assert.equal(noRowsLine('en', { tool: 'mystery', args: {}, label: 'Mystery' }), 'Nothing found for Mystery.');
  assert.equal(noRowsLine('ceb', { tool: 'mystery', args: {}, label: 'Mystery' }), 'Walay nakit-an sa Mystery.');
});

test('nothing-found lines describe a named window', () => {
  const { noRowsLine: nr } = require('../../backend/services/askText');
  const yesterday = { from: '2026-12-01', to: '2026-12-01', name: 'yesterday' };
  assert.equal(nr('en', { tool: 'orders', args: { type: 'TRANSFER' }, loc: 'Laboratory 1', window: yesterday }), 'No transfers yesterday at Laboratory 1.');
  assert.equal(nr('ceb', { tool: 'orders', args: {}, loc: null, window: yesterday }), 'Walay order gahapon.');
  const month = { from: '2026-12-02', to: '2026-12-31', name: 'this_month' };
  assert.equal(nr('en', { tool: 'expiring_batches', args: { days: 29 }, loc: null, window: month }), 'No batch expires this month (Dec 2–Dec 31).');
  assert.equal(nr('ceb', { tool: 'expiring_batches', args: { days: 0 }, loc: null, window: { from: '2026-12-02', to: '2026-12-02', name: 'today' } }),
    'Walay batch nga ma-expire karon.');
});

test('the clarify line and choice labels, in both languages', () => {
  const { choiceLabel } = require('../../backend/services/askText');
  assert.equal(line('clarify', 'ceb'), 'Unsa imong buot ipasabot?');
  assert.equal(line('clarify', 'en'), 'Which did you mean?');
  assert.equal(choiceLabel('ceb', 'low_stock', { location: 'Laboratory 1' }), 'Low stock sa Laboratory 1');
  assert.equal(choiceLabel('ceb', 'stock_of_product', { product: 'Hotdog' }), 'Stock sa Hotdog');
  assert.equal(choiceLabel('en', 'stock_of_product', { product: 'Hotdog', location: 'Cafeteria' }), 'Stock of Hotdog at Cafeteria');
  assert.equal(choiceLabel('en', 'orders', { type: 'TRANSFER', days: 30 }), 'Transfers in the last 30 days');
  assert.equal(choiceLabel('en', 'expiring_batches', { days: 7 }), 'Expiring batches within 7 days');
  assert.equal(choiceLabel('en', 'expiring_batches', { status: 'expired' }), 'Expired batches');
  assert.equal(choiceLabel('ceb', 'expiring_batches', { status: 'expired', days: 7 }), 'Na-expire nga batch sulod sa 7 ka adlaw');
  assert.equal(choiceLabel('en', 'expiring_batches', { status: 'expired', days: 7 }), 'Expired batches in the last 7 days');
  assert.equal(choiceLabel('en', 'open_page', { page: 'stock-history' }), 'Open Stock History');
  assert.equal(choiceLabel('en', 'query_data', {}), 'Custom question');
  assert.equal(choiceLabel('ceb', 'query_data', {}), 'Lain nga pangutana');
});

test('reviewSystem shows the first pick and keeps the choosing rules', () => {
  const { reviewSystem } = require('../../backend/services/askText');
  const s = reviewSystem({ role: 'staff', today: '2026-12-02', locationNames: ['Main Store'], lang: 'en',
    tool: 'low_stock', args: { location: 'Main Store' }, label: 'Low stock' });
  assert.ok(s.includes('Another assistant chose this query for the user\'s question: low_stock {"location":"Main Store"} — Low stock. Check it.'));
  assert.ok(s.includes('If it answers the question, call the same tool with the same arguments.'));
  assert.ok(s.includes('Main Store') && s.includes('2026-12-02'));
});

test('chooseSystem carries the retry hint', () => {
  const s = chooseSystem({ role: 'staff', today: '2026-12-02', locationNames: [], lang: 'en', hint: 'Not low_stock {}; the user said that was wrong.' });
  assert.ok(s.includes('Not low_stock {}; the user said that was wrong.'));
});

// ---- numbersGrounded (ported from 8896916; checks AI-written SQL answers) ----
const { numbersGrounded } = require('../../backend/services/askText');

const ngRows = [{ on_hand: 40, reorder_level: 50, d: '2026-12-02' }];

test('numbersGrounded accepts numbers from the rows', () => {
  assert.equal(numbersGrounded('Naa pay 40, reorder 50, sa Dec 02', { rows: ngRows, params: {}, rowCount: 1 }), true);
});

test('numbersGrounded rejects an invented number', () => {
  assert.equal(numbersGrounded('Naa pay 400', { rows: ngRows, params: {}, rowCount: 1 }), false);
});

test('numbersGrounded accepts the row count and a parameter', () => {
  assert.equal(numbersGrounded('3 ka produkto sulod sa 7 ka adlaw', { rows: [{}, {}, {}], params: { days: 7 }, rowCount: 3 }), true);
});

// Febriel's screenshot, 2026-12-02: 9 low-stock rows (6 different products), the answer said "2 ka produkto".
const LOW = [
  ['Hotdog', 'L1-01-005', 1, 10], ['Mouse Pad', 'CAFETE-01-004', 0, 9], ['Samsung', 'CAFETE-01-009', 6, 15],
  ['Mouse Pad', 'L2-01-001', 1, 9], ['Bag', 'L1-01-012', 3, 10], ['Acer Laptop', 'CAFETE-01-005', 0, 5],
  ['Hotdog', 'CAFETE-01-002', 6, 10], ['Phone', 'L1-01-014', 2, 5], ['Samsung', 'L4-01-005', 14, 15],
].map(([product_name, sku, current_stock, reorder_level]) => ({ product_name, sku, current_stock, reorder_level }));

test('numbersGrounded rejects a wrong count of products', () => {
  const ctx = { rows: LOW, params: {}, rowCount: 9, counts: [6] };
  assert.equal(numbersGrounded('2 ka produkto ubos na sa reorder level sa kinatibuk-an nga 9 ka produkto. Order na bay.', ctx), false);
  assert.equal(numbersGrounded('2 products are below reorder level.', ctx), false);
});

test('numbersGrounded accepts the row count or the product count', () => {
  const ctx = { rows: LOW, params: {}, rowCount: 9, counts: [6] };
  assert.equal(numbersGrounded('9 ka produkto ubos na sa reorder level. Pinakaubos ang Mouse Pad ug Acer Laptop, 0 nalang. Order na bay.', ctx), true);
  assert.equal(numbersGrounded('6 products are below reorder level; Hotdog has 1 left.', ctx), true);
});

test('numbersGrounded no longer takes digits from inside a SKU', () => {
  const rows2 = [{ product_name: 'Hotdog', sku: 'CAFETE-01-002', current_stock: 6 }];
  assert.equal(numbersGrounded('Naa pay 2 ka Hotdog.', { rows: rows2, params: {}, rowCount: 1 }), false);
  assert.equal(numbersGrounded('Naa pay 6 ka Hotdog (CAFETE-01-002).', { rows: rows2, params: {}, rowCount: 1 }), true);
});

test('no_revenue says Invex records no sales or revenue, in both languages', () => {
  assert.equal(line('no_revenue', 'en'), "Invex doesn't record sales or revenue, only stock and order quantities and stock value.");
  assert.equal(line('no_revenue', 'ceb'), 'Wala gi-record sa Invex ang benta o kita, stock ug order ra ug ang value sa stock.');
  assert.equal(detectLang('magkano kinita'), 'ceb');
});

test('run_out: nothing-found lines and clarify labels', () => {
  const { noRowsLine: nr, choiceLabel: label } = require('../../backend/services/askText');
  assert.equal(nr('en', { tool: 'run_out', args: { horizon: 30 }, loc: 'Laboratory 1' }), 'Nothing runs out in the next 30 days at Laboratory 1.');
  assert.equal(nr('ceb', { tool: 'run_out', args: { horizon: 7 }, loc: null }), 'Walay mahurot sulod sa 7 ka adlaw.');
  assert.equal(nr('en', { tool: 'run_out', args: { horizon: 30, product: 'hot' }, product: { name: 'Hotdog' }, loc: null }), 'No run-out forecast for Hotdog.');
  assert.equal(label('en', 'run_out', { product: 'Hotdog', horizon: 30 }), 'When Hotdog runs out');
  assert.equal(label('ceb', 'run_out', { horizon: 14, location: 'Cafeteria' }), 'Unsay mahurot sulod sa 14 ka adlaw sa Cafeteria');
});
