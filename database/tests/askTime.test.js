// backend/services/askTime.js: exact time words, Asia/Manila calendar. Pure. Run: pnpm test
require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readTime, manilaToday } = require('../../backend/services/askTime');

const TODAY = '2026-12-02'; // a Wednesday; that week's Monday is Nov 30
const at = (question, today = TODAY, opts = {}) => readTime(question, { today, ...opts });
const range = (from, to, name) => ({ from, to, name });

test('today and yesterday in every language', () => {
  for (const q of ['karon', 'unsay order karong adlawa?', 'orders today', 'ngayon']) assert.deepEqual(at(q), range(TODAY, TODAY, 'today'), q);
  for (const q of ['gahapon', 'kahapon', 'yesterday?']) assert.deepEqual(at(q), range('2026-12-01', '2026-12-01', 'yesterday'), q);
});

test('yesterday crosses month and year edges', () => {
  assert.deepEqual(at('gahapon', '2026-12-01'), range('2026-11-30', '2026-11-30', 'yesterday'));
  assert.deepEqual(at('yesterday', '2026-01-01'), range('2025-12-31', '2025-12-31', 'yesterday'));
  assert.deepEqual(at('kahapon', '2028-03-01'), range('2028-02-29', '2028-02-29', 'yesterday'));
});

test('weeks start on Monday', () => {
  for (const q of ['ani nga semana', 'karong semanaha', 'this week']) assert.deepEqual(at(q), range('2026-11-30', TODAY, 'this_week'), q);
  for (const q of ['miaging semana', 'last week']) assert.deepEqual(at(q), range('2026-11-23', '2026-11-29', 'last_week'), q);
  assert.deepEqual(at('this week', '2026-11-30'), range('2026-11-30', '2026-11-30', 'this_week'));
  assert.deepEqual(at('this week', '2026-12-06'), range('2026-11-30', '2026-12-06', 'this_week'));
  assert.deepEqual(at('last week', '2026-11-30'), range('2026-11-23', '2026-11-29', 'last_week'));
});

test('months, this one and the last one', () => {
  for (const q of ['karong bulana', 'ani nga bulan', 'this month']) assert.deepEqual(at(q), range('2026-12-01', TODAY, 'this_month'), q);
  for (const q of ['miaging bulan', 'last month']) assert.deepEqual(at(q), range('2026-11-01', '2026-11-30', 'last_month'), q);
  assert.deepEqual(at('last month', '2026-03-15'), range('2026-02-01', '2026-02-28', 'last_month'));
  assert.deepEqual(at('last month', '2026-01-10'), range('2025-12-01', '2025-12-31', 'last_month'));
});

test('looking ahead (expiry): this week and this month run from today to their end', () => {
  assert.deepEqual(at('this month', TODAY, { ahead: true }), range(TODAY, '2026-12-31', 'this_month'));
  assert.deepEqual(at('karong semanaha', TODAY, { ahead: true }), range(TODAY, '2026-12-06', 'this_week'));
  assert.deepEqual(at('karon', TODAY, { ahead: true }), range(TODAY, TODAY, 'today'));
  assert.deepEqual(at('this month', '2026-02-10', { ahead: true }), range('2026-02-10', '2026-02-28', 'this_month'));
});

test('a number of days', () => {
  assert.deepEqual(at('sulod sa 7 ka adlaw'), { days: 7 });
  assert.deepEqual(at('orders in the last 14 days'), { days: 14 });
  assert.deepEqual(at('what expires in 3 days?'), { days: 3 });
  assert.deepEqual(at('last 1 day'), { days: 1 });
  assert.deepEqual(at('last 900 days'), { days: 365 });
});

test('no time word, or two different ones, is null', () => {
  assert.equal(at('what is low?'), null);
  assert.equal(at('gahapon ug karon'), null);
  assert.equal(at('last week and last month'), null);
});

test('today is the Asia/Manila date', () => {
  assert.equal(manilaToday(new Date('2026-12-01T16:30:00Z')), '2026-12-02');
  assert.equal(manilaToday(new Date('2026-12-01T15:59:00Z')), '2026-12-01');
  assert.match(manilaToday(), /^\d{4}-\d{2}-\d{2}$/);
});

test('Tagalog weeks and months', () => {
  for (const q of ['orders ngayong linggo', 'itong linggo']) assert.deepEqual(at(q), range('2026-11-30', TODAY, 'this_week'), q);
  for (const q of ['nakaraang linggo', 'sa noong isang linggo']) assert.deepEqual(at(q), range('2026-11-23', '2026-11-29', 'last_week'), q);
  for (const q of ['ngayong buwan', 'itong buwan']) assert.deepEqual(at(q), range('2026-12-01', TODAY, 'this_month'), q);
  for (const q of ['nakaraang buwan', 'noong isang buwan']) assert.deepEqual(at(q), range('2026-11-01', '2026-11-30', 'last_month'), q);
  assert.deepEqual(at('ngayong linggo', TODAY, { ahead: true }), range(TODAY, '2026-12-06', 'this_week'));
});

test('a number of weeks is seven days each', () => {
  assert.deepEqual(at('orders in the last 2 weeks'), { days: 14 });
  assert.deepEqual(at('what expires in the next 1 week'), { days: 7 });
  assert.deepEqual(at('sulod sa 3 ka semana'), { days: 21 });
  assert.deepEqual(at('sa nakaraang 2 linggo'), { days: 14 });
  assert.deepEqual(at('sa loob ng 4 na araw'), { days: 4 });
  assert.deepEqual(at('sa loob ng 4 araw'), { days: 4 });
  assert.deepEqual(at('last 100 weeks'), { days: 365 });
});
