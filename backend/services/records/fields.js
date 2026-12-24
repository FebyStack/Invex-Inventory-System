// What is kept of a record that waits for an admin: only the fields its kind knows, each with its type. Anything else somebody
// put in it is dropped. What is too long keeps one more than it may have, so that applying it is refused as saving it was.
const { toId } = require('../../src/utils/ids');

const MAX_ITEMS = 100;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (max) => (value) => (typeof value === 'string' ? value.slice(0, max + 1) : undefined);
const number = (value) => (typeof value === 'number' ? value : undefined);
const flag = (value) => (typeof value === 'boolean' ? value : undefined);
const id = (value) => toId(value) ?? undefined;

/** The fields of `value` that are in `fields` ({ name: one of these functions }); `undefined` is left out. */
const pick = (fields, value) => Object.fromEntries(Object.entries(fields)
  .map(([name, read]) => [name, value[name] === null ? null : read(value[name])]).filter(([, kept]) => kept !== undefined));
const object = (fields) => (value) => (isObject(value) ? pick(fields, value) : undefined);

/** `items` of a record: what every kind reads of one (stock.readItems), and `more`. */
const itemList = (more) => {
  const one = object({ product_id: id, quantity: number, lot: text(50), code: text(500), pack_size: number, chosen: flag, label_code: text(50), ...more });
  // A place in the list means something (the dates an admin fills in), so nothing moves up.
  return (value) => (Array.isArray(value) ? value.slice(0, MAX_ITEMS + 1).map((item) => one(item) ?? {}) : undefined);
};

/** A record as it is kept. `fields`: those of the data of its kind; nothing when the kind is not known. */
const kept = (raw, fields = {}) => pick({ id: text(64), v: number, kind: text(30), location_id: id, made_at: text(40), live: flag, data: object(fields) }, raw);

module.exports = { MAX_ITEMS, text, number, flag, id, object, itemList, kept };
