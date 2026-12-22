// JPEG files for tests: right in structure, with any size and any bytes inside. Not pictures of anything.
const segment = (marker, data) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

/** `mark` is text hidden in the picture data; `meta` text in EXIF and in a comment; `bytes` pads the file to about that size. */
function jpeg({ width = 640, height = 480, mark = '', meta = '', bytes = 0, sof = 0xc0 } = {}) {
  const size = Buffer.from([8, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0]);
  size.writeUInt16BE(height, 1);
  size.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    ...(meta ? [segment(0xe1, Buffer.from(`Exif\0\0${meta}`)), segment(0xfe, Buffer.from(meta))] : []),
    segment(0xdb, Buffer.alloc(65, 1)), segment(sof, size), segment(0xc4, Buffer.alloc(20)),
    segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])), Buffer.from(mark), Buffer.alloc(bytes, 0x5a), Buffer.from([0xff, 0xd9]),
  ]);
}

const side = (mark = '') => ({ image: jpeg({ mark }).toString('base64'), thumb: jpeg({ width: 320, height: 240, mark: mark && `thumb-${mark}` }).toString('base64') });
/** Both photos of a product, as POST /api/products wants them. */
const photos = (mark = '') => ({ front: side(mark && `front-${mark}`), back: side(mark && `back-${mark}`) });

module.exports = { jpeg, side, photos };
