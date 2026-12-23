const { HttpError } = require('./transaction');
const { siteId } = require('./ids');
const { requireId, optionalId, wholeNumber, price, yesNo, checkText, empty } = require('./input');
const { isValidUnit, UNIT_MESSAGE } = require('./unit');
const { parseCode } = require('./barcode');
const { readPhoto, readThumb } = require('./jpeg');

// What a client may send about a product, checked before anything is saved.

const TEXTS = { name: 100, strength: 60, form: 60, maker: 100, notes: 2000, front_text: 2000, back_text: 2000 };
const SIDES = ['front', 'back'];
const MAX_BARCODES = 20;
const MAX_PACK = 100000;

/** The product's own columns that were sent; an undefined one was not. Empty text means none: null. */
function readFields(body) {
  checkText(body, TEXTS);
  if (!isValidUnit(body.unit_of_measure)) throw new HttpError(400, UNIT_MESSAGE);
  const sent = (value, read) => (value === undefined ? undefined : read(value));
  const texts = Object.keys(TEXTS).map((field) => [field, sent(body[field], (v) => v?.trim() || null)]);
  return {
    ...Object.fromEntries(texts),
    category_id: sent(body.category_id, (v) => requireId(v, 'category')),
    supplier_id: sent(body.supplier_id, (v) => optionalId(v, 'supplier')),
    unit_price: sent(body.unit_price, price),
    unit_of_measure: body.unit_of_measure ?? undefined,
    track_expiry: sent(body.track_expiry, (v) => yesNo(v, 'Track expiry')),
    is_controlled: sent(body.is_controlled, (v) => yesNo(v, 'Always scan the barcode')),
  };
}

/** What is low and what to fill up to, at one site. */
function readLevel(sent) {
  const low_level = wholeNumber(sent?.low_level, 'The low level');
  const fill_level = wholeNumber(sent?.fill_level, 'Fill up to');
  if (fill_level < low_level) throw new HttpError(400, 'Fill up to must be at least the low level.');
  return { low_level, fill_level };
}

/** The levels that were sent, per site: [{ location_id, low_level, fill_level }]; a site that is left out keeps its own. */
function readLevels(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new HttpError(400, 'The levels must be a list with one line per site.');
  const levels = list.map((sent) => {
    const location_id = siteId(sent?.location_id);
    if (!location_id) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
    return { location_id, ...readLevel(sent) };
  });
  if (new Set(levels.map((l) => l.location_id)).size < levels.length) throw new HttpError(400, 'A site is in the levels twice.');
  return levels;
}

/** The photos that were sent: { front: { image, thumb }, back: … } as JPEG bytes. */
function readPhotos(photos) {
  const read = {};
  for (const side of SIDES) {
    const sent = photos?.[side];
    if (!empty(sent)) read[side] = { image: readPhoto(sent.image, side), thumb: readThumb(sent.thumb, side) };
  }
  return read;
}

const packSize = (raw) => {
  const size = wholeNumber(raw, 'How many are inside', 1);
  if (size > MAX_PACK) throw new HttpError(400, `How many are inside can be at most ${MAX_PACK}.`);
  return size;
};

/**
 * The list of barcodes that was sent: [{ code, pack_size, item }], each code once; undefined when there was no list.
 * pack_size is a number, null (nobody was asked yet) or undefined (not sent). `item` is its place in the list.
 */
function readBarcodes(list) {
  if (list === undefined) return undefined;
  const refuse = (message, item) => new HttpError(400, message, { code: 'INVALID_BARCODE', item });
  if (!Array.isArray(list) || list.length > MAX_BARCODES) throw refuse(`A product can have at most ${MAX_BARCODES} barcodes.`);
  const byCode = new Map();
  list.forEach((sent, item) => {
    const { code } = parseCode(sent?.code);
    if (!code) throw refuse(`Barcode ${item + 1} is empty or too long.`, item);
    const size = sent.pack_size;
    if (size != null && !(Number.isInteger(size) && size >= 1 && size <= MAX_PACK)) {
      throw refuse(`How many are inside barcode ${item + 1} must be a whole number from 1 to ${MAX_PACK}.`, item);
    }
    if (sent.shared != null && typeof sent.shared !== 'boolean') throw refuse(`Whether barcode ${item + 1} is shared must be true or false.`, item);
    const before = byCode.get(code);
    if (size != null && before?.pack_size != null && before.pack_size !== size) {
      throw refuse(`Barcode ${item + 1} is in the list twice, with two different amounts inside.`, item);
    }
    byCode.set(code, { code, pack_size: size ?? before?.pack_size ?? size, shared: sent.shared || before?.shared || false, item: before?.item ?? item });
  });
  return [...byCode.values()];
}

module.exports = { SIDES, readFields, readLevel, readLevels, readPhotos, readBarcodes, packSize };
