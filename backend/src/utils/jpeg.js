const { HttpError } = require('./transaction');

/**
 * Walks the parts of a JPEG up to its picture data: { width, height, clean }, or null when it is not one. `clean` is the
 * same picture without what is not needed to show it: comments, and the place and time a camera adds.
 */
function readParts(bytes) {
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  const kept = [bytes.subarray(0, 2)];
  let size;
  for (let at = 2; at + 4 <= bytes.length;) {
    const marker = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);
    if (bytes[at] !== 0xff || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9) || length < 2) return null;
    if (marker === 0xda) return size && { ...size, clean: Buffer.concat([...kept, bytes.subarray(at)]) };
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // Baseline and progressive, the kinds browsers show. Only one size, or nobody knows which is true.
      if (marker > 0xc2 || size || length < 8 || at + 9 > bytes.length) return null;
      size = { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
      if (!size.width || !size.height) return null;
    }
    // Of the extra parts only JFIF (e0), Adobe's note (ee) and a colour profile change how the picture looks.
    const part = bytes.subarray(at, at + 2 + length);
    if (marker <= 0xe0 || marker === 0xee || (marker === 0xe2 && part.toString('latin1', 4, 16) === 'ICC_PROFILE\0')) kept.push(part);
    at += 2 + length;
  }
  return null;
}

/** Makes the reader for one kind of photo. The length of the text is checked before anything is decoded. */
const reader = (maxSide, maxBytes) => (base64, side) => {
  const refuse = (why) => new HttpError(400, `The ${side} photo is ${why}. Take it again.`, { code: 'INVALID_PHOTO', side });
  if (typeof base64 !== 'string') throw refuse('not a JPEG picture');
  if (base64.length > Math.ceil(maxBytes / 3) * 4) throw refuse('too large');
  if (base64.length < 8 || base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw refuse('not a JPEG picture');
  const photo = readParts(Buffer.from(base64, 'base64'));
  if (!photo) throw refuse('not a JPEG picture');
  if (Math.max(photo.width, photo.height) > maxSide) throw refuse('too large');
  return photo.clean;
};

/** A photo sent as base64, `side` 'front' or 'back': the JPEG's bytes, or a 400 INVALID_PHOTO. */
const readPhoto = reader(1280, 1_500_000);
const readThumb = reader(320, 100_000);

module.exports = { readPhoto, readThumb };
