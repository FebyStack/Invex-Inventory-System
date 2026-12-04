// scripts/ask-review.js: grouping and the report, from rows in memory. No database. Run: pnpm test
require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');

// ask-review uses askModel.normalizeQuestion; loading askModel must never point a pool at Supabase.
Object.assign(process.env, { DB_HOST: '/tmp', DB_NAME: 'invex_test', DB_SSL: 'false', NODE_ENV: 'test' });
const { groupQuestions, buildReport } = require('../../scripts/ask-review');

test('groupQuestions groups by normalised question (and an extra key), most frequent first', () => {
  const groups = groupQuestions([
    { question: 'Expired na?', via: 'rule' }, { question: 'expired na', via: 'rule' }, { question: 'EXPIRED NA!!', via: 'sql' },
    { question: 'low stock', via: 'rule' }, { question: '  ', via: 'rule' },
  ], (e) => e.via);
  assert.deepEqual(groups, [
    { question: 'Expired na?', count: 2, extra: 'rule' },
    { question: 'EXPIRED NA!!', count: 1, extra: 'sql' },
    { question: 'low stock', count: 1, extra: 'rule' },
  ]);
  assert.deepEqual(groupQuestions([{ question: 'a b' }, { question: 'A-B' }]), [{ question: 'a b', count: 2, extra: '' }]);
});

test('buildReport lists wrong, refused, AI-path and clarify questions, and totals', () => {
  const ask = (question, via, outcome, extra = {}) => ({ action: 'ASK', details: JSON.stringify({ question, via, outcome, ...extra }) });
  const report = buildReport([
    ask('expired na', 'rule', 'answered'),
    ask('pila kita?', null, 'cant_answer'), ask('Pila kita', null, 'cant_answer'),
    ask('gadget situation?', 'checked', 'clarify'), ask('total value', 'sql', 'answered'),
    { action: 'ASK_WRONG', details: JSON.stringify({ question: 'expired na', tool: 'expiring_batches', params: { days: 30 }, lang: 'ceb' }) },
    { action: 'ASK_WRONG', details: 'not json' },
  ], 7);
  assert.ok(report.startsWith('# Ask Invex review: last 7 days'));
  assert.ok(report.includes('5 questions, 2 flagged wrong.'));
  assert.ok(report.includes('| 1 | expired na | expiring_batches {"days":30} |'));
  assert.ok(report.includes('| 2 | pila kita? |'));
  assert.ok(report.includes('| 1 | gadget situation? | checked |'));
  assert.ok(report.includes('| 1 | total value | sql |'));
  assert.ok(report.includes('| (none) | 2 |') && report.includes('| cant_answer | 2 |'));
  assert.ok(!report.includes('user'));
});
