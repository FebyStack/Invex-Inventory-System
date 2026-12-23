// Which photos are accepted. Everything here runs before a photo is stored or sent anywhere. Run: pnpm test
require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readPhoto, readThumb } = require('../../backend/src/utils/jpeg');
const { jpeg } = require('./photos');

const b64 = (options) => jpeg(options).toString('base64');
const refused = (value, message, read = readPhoto) => assert.throws(() => read(value, 'front'), (err) => {
  assert.equal(err.statusCode, 400);
  assert.deepEqual(err.extra, { code: 'INVALID_PHOTO', side: 'front' });
  assert.match(err.message, message);
  return true;
});

test('a JPEG within the limits comes back as the same picture', () => {
  for (const options of [{}, { width: 1280, height: 720 }, { width: 720, height: 1280 }, { sof: 0xc2 }, { bytes: 1_400_000 }]) {
    assert.deepEqual(readPhoto(b64(options), 'front'), jpeg(options));
  }
  assert.deepEqual(readThumb(b64({ width: 320, height: 180 }), 'front'), jpeg({ width: 320, height: 180 }));
});

test('too many pixels or too many bytes is refused', () => {
  for (const options of [{ width: 1281 }, { height: 1281 }, { width: 65535, height: 65535 }]) refused(b64(options), /too large/);
  refused(b64({ bytes: 1_600_000 }), /too large/);
  refused(b64({ width: 321, height: 10 }), /too large/, readThumb);
  refused(b64({ width: 320, height: 240, bytes: 110_000 }), /too large/, readThumb);
  refused('A'.repeat(50_000_000), /too large/); // by its length alone
});

test('anything that is not a JPEG is refused, whatever it says it is', () => {
  const good = jpeg();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const start = Buffer.from([0xff, 0xd8, 0xff]);
  for (const bytes of [
    png, Buffer.from('<svg onload="alert(1)"/>'), Buffer.from('GIF89a'), start, Buffer.concat([start, Buffer.from('<script>alert(1)</script>')]),
    good.subarray(0, 40), good.subarray(0, good.length - 2), Buffer.concat([good, Buffer.from('<html>')]), jpeg({ width: 0 }), jpeg({ height: 0 }), jpeg({ sof: 0xc3 }),
    Buffer.concat([start.subarray(0, 2), Buffer.from([0xff, 0xda, 0, 4, 0, 0, 0xff, 0xd9])]), // no size
    Buffer.concat([start.subarray(0, 2), Buffer.from([0xff, 0xe0, 0, 0, 0xff, 0xd9])]), // a part of length 0
  ]) refused(bytes.toString('base64'), /not a JPEG/);
  const small = jpeg({ width: 10 });
  const sizeAt = small.indexOf(Buffer.from([0xff, 0xc0]));
  const twice = Buffer.concat([small.subarray(0, sizeAt), small.subarray(sizeAt, sizeAt + 19), jpeg({ width: 9000 }).subarray(sizeAt)]);
  refused(twice.toString('base64'), /not a JPEG/); // two sizes: which one is true?
  for (const value of [undefined, null, '', 5, {}, [b64()], 'not base64!', `data:image/jpeg;base64,${b64()}`, `${b64()}\n`]) refused(value, /not a JPEG/);
});

test('where and when a photo was taken is taken out', () => {
  const clean = readPhoto(b64({ meta: 'GPS 14.5995 N 120.9842 E', mark: 'picture' }), 'front');
  assert.equal(clean.includes('GPS'), false);
  assert.deepEqual(clean, jpeg({ mark: 'picture' }));
});
