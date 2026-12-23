// The envelope a PIN travels in: only the server opens it, only for the record and the person it was made for.
// Run: pnpm test
process.env.JWT_SECRET ||= 'test-only-secret-of-more-than-32-characters';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makePinBox, pinKey, openPin } = require('../../backend/src/utils/pinBox');
const { seal } = require('./pins');

const about = '3f2b8c1e-0d4a-4c57-9a6b-1e2d3c4b5a69';

// Made once with other code; the app's tests use the same one (part 5 notes).
const VECTOR = {
  secret: 'test-vector-secret-not-a-real-one',
  pin_key: 'BCIWvLEuFxW19IyABENGi6xpyq5-lfn23YFYLeshbo13o8kOAhwlMXVedjg5knUxCZym9H9624O2rUQ_gU7da0E',
  who: {
    user_id: 7,
    epk: 'BJp4HKbQVafzDQyf-Hk2xzn2gW719ecrS5RkBLChqDsqwZ-EKUXqK_ZaoWSbKwL_eYVMjV7PzUA4YuipfqZsccE',
    iv: 'AAECAwQFBgcICQoL',
    ct: 'LsiMPHZGZpJWN62fbt7O3IBnwAQtv_43PM81Xt_E',
  },
};

test('the published example opens, and gives the published key', () => {
  const box = makePinBox(VECTOR.secret);
  assert.equal(box.pinKey, VECTOR.pin_key);
  assert.equal(box.openPin(VECTOR.who, { userId: 7, about }), '4821');
});

test('what a browser makes opens on the server', async () => {
  for (const pin of ['0007', '4821', '9998']) assert.equal(openPin(await seal(pinKey, { userId: 12, about, pin }), { userId: 12, about }), pin);
});

test('another record, another person, another server or one changed letter: it does not open', async () => {
  const who = await seal(pinKey, { userId: 12, about, pin: '4821' });
  assert.equal(openPin(who, { userId: 12, about: 'undo:stock_out:12' }), null);
  assert.equal(openPin(who, { userId: 13, about }), null);
  assert.equal(makePinBox('another-secret').openPin(who, { userId: 12, about }), null);
  for (const part of ['epk', 'iv', 'ct']) {
    const at = 5;
    const changed = who[part].slice(0, at) + (who[part][at] === 'A' ? 'B' : 'A') + who[part].slice(at + 1);
    assert.equal(openPin({ ...who, [part]: changed }, { userId: 12, about }), null, part);
  }
});

test('made for certain contents it opens only for those, and not the other way round', async () => {
  const contents = ['stock_out', 1, { b: [1, { d: 'é', c: null }], a: 'x' }];
  const who = await seal(pinKey, { userId: 12, about, pin: '4821', contents });
  assert.equal(openPin(who, { userId: 12, about, contents: ['stock_out', 1, { a: 'x', b: [1, { c: null, d: 'é' }] }] }), '4821');
  let deep = 1;
  for (let i = 0; i < 200_000; i += 1) deep = [deep];
  for (const other of [undefined, null, [], ['stock_out', 1, { a: 'x', b: [1, { c: null, d: 'e' }] }], ['stock_out', '1', contents[2]], deep]) {
    assert.equal(openPin(who, { userId: 12, about, contents: other }), null);
  }
  assert.equal(openPin(await seal(pinKey, { userId: 12, about, pin: '4821' }), { userId: 12, about, contents }), null);
});

test('anything else than an envelope with four digits inside is null, never an error', async () => {
  for (const who of [undefined, null, 'x', 5, [], {}, { epk: 1, iv: 2, ct: 3 }, { epk: 'AAAA', iv: 'AAAA', ct: 'AAAA' }, { ...VECTOR.who, epk: 'A'.repeat(100_000) }]) {
    assert.equal(openPin(who, { userId: 7, about }), null);
  }
  for (const plain of ['4821', '{}', '{"pin":4821}', '{"pin":"482"}', '{"pin":"48210"}', '{"pin":"４８２１"}', 'not json', '']) {
    assert.equal(openPin(await seal(pinKey, { userId: 7, about, plain }), { userId: 7, about }), null, plain);
  }
});
