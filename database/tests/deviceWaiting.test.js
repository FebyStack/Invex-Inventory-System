// The rules for records that wait on a device: when a failing one is tried again, and how the device notices that
// waiting records are gone. Node strips the types of the app's own file. Run: pnpm test
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let waiting;
before(async () => { waiting = await import('../../frontend/src/lib/offline/waiting.ts'); });

const MINUTE = 60_000;

test('a record that keeps failing is tried again more and more rarely, but at least every hour', () => {
  const rests = [1, 2, 3, 4, 20, 2000].map((fails) => waiting.restUntil(fails, 1000) - 1000);
  assert.deepEqual(rests, [0.5 * MINUTE, MINUTE, 2 * MINUTE, 4 * MINUTE, 60 * MINUTE, 60 * MINUTE]);
});

test('a record rests until its time, and not for days when the clock of the device was set back', () => {
  const now = Date.UTC(2026, 0, 2);
  assert.equal(waiting.isResting({}, now), false);
  assert.equal(waiting.isResting({ retry_at: now + MINUTE }, now), true);
  assert.equal(waiting.isResting({ retry_at: now }, now), false);
  assert.equal(waiting.isResting({ retry_at: now + 48 * 60 * MINUTE }, now), false);
});

test('records are gone when the storage they waited in is another one now', () => {
  const two = [{ label: 'Stock out: 1 × A', time: '2026-01-01T08:00:00Z' }, { label: 'Stock in: 2 × B', time: '2026-01-01T09:00:00Z' }];
  assert.deepEqual(waiting.gone({ mark: 5, waiting: two }, 6), two);
  assert.deepEqual(waiting.gone({ mark: 5, waiting: two }, null), two);
  assert.deepEqual(waiting.gone({ mark: 5, waiting: two }, 5), [], 'sent or removed here, so the storage is the same');
  assert.deepEqual(waiting.gone({ mark: null, waiting: two }, 5), [], 'listed by an app that had no mark yet');
  assert.deepEqual(waiting.gone(null, 5), []);
});
