// The reminder at 5 PM: when it is due, and that it comes once a day for each person on a device. Node strips the types of the app's own files.
// Run: pnpm test
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

let app;
let kept;
before(async () => {
  globalThis.localStorage = { getItem: (key) => kept[key] ?? null, setItem: (key, value) => { kept[key] = value; }, removeItem: (key) => { delete kept[key]; } };
  app = await import('../../frontend/src/lib/evening.ts');
});
beforeEach(() => { kept = {}; });

const manila = (day, time) => new Date(`2026-12-${day}T${time}:00+08:00`);

test('it comes from 5 PM to midnight in Manila, wherever the clock of the device is', () => {
  for (const [time, due] of [['00:00', false], ['08:30', false], ['16:59', false], ['17:00', true], ['20:15', true], ['23:59', true]]) {
    assert.equal(app.isEveningDue(5, manila(24, time)), due, time);
  }
});

test('once a day for each person, and again the next evening', () => {
  app.eveningDone(5, manila(24, '17:05'));
  assert.equal(app.isEveningDue(5, manila(24, '23:59')), false);
  assert.equal(app.isEveningDue(6, manila(24, '17:06')), true, 'somebody else on the same device');
  app.eveningDone(6, manila(24, '18:00'));
  assert.equal(app.isEveningDue(5, manila(24, '18:01')), false, 'the first one stays done');
  assert.equal(app.isEveningDue(5, manila(25, '16:59')), false);
  assert.equal(app.isEveningDue(5, manila(25, '17:00')), true);
});

test('a browser that keeps nothing, or kept something else, still reminds', () => {
  kept.invex_evening = 'not json';
  assert.equal(app.isEveningDue(5, manila(24, '17:00')), true);
  globalThis.localStorage.setItem = () => { throw new Error('full'); };
  assert.equal(app.eveningDone(5, manila(24, '17:00')), false);
});
