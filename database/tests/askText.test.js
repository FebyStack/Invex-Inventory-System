const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectLang, line, chooseSystem, wordSystem, numbersGrounded } = require('../../backend/services/askText');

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
    assert.notEqual(en, ceb, k);
  }
});

test('lines fill placeholders and leave none', () => {
  for (const k of KEYS) for (const lang of ['en', 'ceb']) assert.ok(!line(k, lang, VARS).includes('{'), `${k} ${lang}`);
});

test('the refusal lists grow by role without a double conjunction', () => {
  const tail = {
    en: { cant_answer: 'fast or slow movers, and opening a page.', cant_answer_sub: 'fast or slow movers, opening a page, and activity at your location.',
      cant_answer_admin: 'fast or slow movers, opening a page, and activity or audit history.' },
    ceb: { cant_answer: 'kusog o hinay mahalin, ug pag-abli og page.', cant_answer_sub: 'kusog o hinay mahalin, pag-abli og page, ug activity sa imong location.',
      cant_answer_admin: 'kusog o hinay mahalin, pag-abli og page, ug activity o audit history.' },
  };
  for (const lang of ['en', 'ceb']) {
    for (const [key, end] of Object.entries(tail[lang])) {
      const text = line(key, lang);
      assert.ok(text.endsWith(end), `${key} ${lang}: ${text}`);
      assert.equal((text.match(lang === 'en' ? /\band\b/g : /\bug\b/g) || []).length, 1, `${key} ${lang}: ${text}`);
    }
  }
});

test('the Bisaya small-words line is only in the Bisaya prompt', () => {
  assert.ok(wordSystem('ceb').includes("'sulod sa' not 'in'"));
  assert.ok(wordSystem('ceb').includes("'Nahalin' means sold."));
  assert.ok(!wordSystem('en').includes('Nahalin'));
});

test('the Bisaya voice block is only in the Bisaya prompt', () => {
  assert.ok(wordSystem('ceb').includes('order na bay'));
  assert.ok(!wordSystem('en').includes('order na bay'));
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
