const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectLang, line, noRowsLine, chooseSystem, wordSystem, numbersGrounded } = require('../../backend/services/askText');

const KEYS = ['cant_answer', 'cant_answer_admin', 'cant_answer_sub', 'read_only', 'forbidden_location', 'unknown_location', 'which_location', 'product_not_found', 'which_product', 'no_rows', 'found', 'private_activity', 'private_audit', 'navigate', 'needs_migration', 'rate_limited', 'ai_busy', 'ai_unavailable', 'ai_off'];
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
  en: { cant_answer: "I can't answer that. I can only read stock, low stock, expiry, orders and movers.",
    cant_answer_sub: "I can't answer that. I can only read stock, low stock, expiry, orders, movers and activity at your location.",
    cant_answer_admin: "I can't answer that. I can only read stock, low stock, expiry, orders, movers, activity and audit." },
  ceb: { cant_answer: 'Dili nako na matubag. Stock, low stock, expiry, orders ug movers ra akong mabasa.',
    cant_answer_sub: 'Dili nako na matubag. Stock, low stock, expiry, orders, movers ug activity sa imong location ra akong mabasa.',
    cant_answer_admin: 'Dili nako na matubag. Stock, low stock, expiry, orders, movers, activity ug audit ra akong mabasa.' },
};

for (const lang of ['en', 'ceb']) for (const [key, text] of Object.entries(REFUSALS[lang])) {
  test(`refusal ${key} in ${lang} is the approved line`, () => assert.equal(line(key, lang), text));
}

const SAMPLES = [
  '3 ka produkto ubos na sa reorder level sa Laboratory 1. Pinakaubos ang Hotdog, 1 nalang. Order na bay.',
  'Naa pay 28 ka Keyboard sa Laboratory 1. Okay pa, reorder level kay 10.',
  'Usa ka batch ang ma-expire sulod sa 12 ka adlaw: 3 ka Bag, batch ASK-CHECK-1.',
  'Walay transfer karong bulana sa Laboratory 1.',
];
const SAMPLE_EN = '3 products are below reorder level at Laboratory 1. Hotdog is lowest, with 1 left. Order na bay.';

test('the approved samples are the examples in the right prompt', () => {
  for (const sample of SAMPLES) {
    assert.ok(wordSystem('ceb').includes(`Example: "${sample}"`), sample);
    assert.ok(!wordSystem('en').includes(sample), sample);
  }
  assert.ok(wordSystem('en').includes(`Example: "${SAMPLE_EN}"`));
  assert.ok(!wordSystem('ceb').includes(SAMPLE_EN));
});

test('both prompts carry the fact-first and summarise rules', () => {
  for (const lang of ['en', 'ceb']) {
    const s = wordSystem(lang);
    assert.ok(s.includes("Summarise, don't list: name the worst one or two and say how many in total."), lang);
    assert.ok(/two short sentences at most/i.test(s), lang);
  }
  assert.ok(wordSystem('en').includes("'Order na bay.'"));
  assert.ok(wordSystem('en').includes('If the news is fine, add none.'));
});

test('the Bisaya small-words line is only in the Bisaya prompt', () => {
  assert.ok(wordSystem('ceb').includes("'sulod sa' not 'in'"));
  assert.ok(wordSystem('ceb').includes("'Nahalin' means sold."));
  assert.ok(!wordSystem('en').includes('Nahalin'));
});

test('the Bisaya voice block is only in the Bisaya prompt', () => {
  assert.ok(wordSystem('ceb').includes('order na bay'));
  assert.ok(!wordSystem('en').includes('Keep English work words'));
  assert.ok(wordSystem('en').includes('same language as the question'));
});

test('chooseSystem carries role, date, locations and the refusal rule', () => {
  const s = chooseSystem({ role: 'staff', today: '2026-12-02', locationNames: ['Main Store'], lang: 'en' });
  for (const part of ['staff', '2026-12-02', 'Main Store', 'Cebuano (Bisaya), Tagalog, English or a mix', 'call no tool']) assert.ok(s.includes(part), part);
});

const rows = [{ on_hand: 40, reorder_level: 50, d: '2026-12-02' }];

test('numbersGrounded accepts numbers from the rows', () => {
  assert.equal(numbersGrounded('Naa pay 40, reorder 50, sa Dec 02', { rows, params: {}, rowCount: 1 }), true);
});

test('numbersGrounded rejects an invented number', () => {
  assert.equal(numbersGrounded('Naa pay 400', { rows, params: {}, rowCount: 1 }), false);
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

// The nothing-found sentence per tool: [tool, args, ceb, en]; {L} marks where " sa loc" / " at loc" goes.
const NO_ROWS = [
  ['stock_of_product', {}, 'Wala nay stock ang Hotdog{L}.', 'Hotdog has no stock{L}.'],
  ['low_stock', {}, 'Walay produkto nga ubos sa reorder level{L}.', 'Nothing is below reorder level{L}.'],
  ['expiring_batches', { days: 14 }, 'Walay batch nga ma-expire sulod sa 14 ka adlaw{L}.', 'No batch expires in the next 14 days{L}.'],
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
