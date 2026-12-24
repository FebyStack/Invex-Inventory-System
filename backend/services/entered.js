// Is something entered twice, as two records: by one person who was not sure that it was saved, or by two on different devices without a
// connection? Each record has its own number, so `once` (syncService) cannot tell. Whoever is at the screen is asked, a record that arrives
// later waits for an admin. The device looks in the same way at what it knows (frontend/src/lib/offline/entered.ts): keep the two the same.
const { HttpError } = require('../src/utils/transaction');
const enteredModel = require('../models/enteredModel');

const HOUR = 3_600_000;
/** One product with the same number, this close together, may be the same. A whole list of two or more products: half a day. */
const NEAR = HOUR;
const LIST = 12 * HOUR;
const KINDS = new Set(['stock_in', 'stock_out', 'transfer_send']);

/** Each product of these items: how many together, on which lines, and what is known about the boxes. */
function sumUp(items) {
  const products = new Map();
  items.forEach((item, at) => {
    if (!item?.product_id) return;
    const sum = products.get(item.product_id) ?? { quantity: 0, lines: [], label_code: new Set(), expiry: new Set() };
    sum.quantity += Number(item.quantity) || 0;
    sum.lines.push(at);
    for (const field of ['label_code', 'expiry']) for (const value of [item[field] ?? []].flat()) if (value) sum[field].add(value);
    products.set(item.product_id, sum);
  });
  return products;
}
/** A box with a label comes in once by its label, so it is not looked at, on either side. */
const loose = (kind, items) => items.map((item) => (kind === 'stock_in' && [item?.label_code ?? []].flat().some(Boolean) ? null : item));
/** Both say it, and never the same: two different boxes. */
const apart = (a, b) => a.size > 0 && b.size > 0 && ![...a].some((value) => b.has(value));

/** The records of `others` that may be the same as this one, [{ ...other, lines }]: `lines` of its `items` say what the other one says. */
function sameAs({ kind, to, made_at, items }, others) {
  const mine = sumUp(loose(kind, items));
  return others.flatMap((other) => {
    const between = Math.abs(new Date(other.made_at) - new Date(made_at));
    if (other.kind !== kind || between > LIST || (kind === 'transfer_send' && other.to !== to)) return [];
    const theirs = sumUp(loose(kind, other.items));
    const same = [...mine].filter(([id, a]) => {
      const b = theirs.get(id);
      return b && a.quantity === b.quantity && a.quantity > 0 && !apart(a.label_code, b.label_code) && !(kind === 'stock_in' && apart(a.expiry, b.expiry));
    });
    if (!same.length || (between > NEAR && (same.length < 2 || same.length < mine.size))) return [];
    return [{ ...other, lines: same.flatMap(([, a]) => a.lines).sort((a, b) => a - b) }];
  });
}

const when = (at) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila' });

/**
 * Throws MAYBE_TWICE when a record at this site may say the same as this one: `each` line [{ item, message, twice }], and `twice` the other records.
 * `told`: the ids of those that somebody saw already, and said that this is something else; `key`: its own number.
 */
async function refuseTwice(client, { kind, location_id, made_at, items, to, told = [], key }) {
  const at = new Date(made_at).getTime();
  const others = await enteredModel.near(client, location_id, new Date(at - LIST), new Date(at + LIST));
  if (!sameAs({ kind, to, made_at, items }, others).length) return;
  const known = await enteredModel.idsOf(client, [...told, key]);
  const twice = sameAs({ kind, to, made_at, items }, others.filter((other) => !known.has(other.id)));
  if (!twice.length) return;
  const each = [...new Set(twice.flatMap((other) => other.lines))].sort((a, b) => a - b).map((item) => {
    const which = twice.filter((other) => other.lines.includes(item));
    return { item, twice: which.map((other) => other.id), message: `${which[0].by ?? 'Somebody'} recorded the same on ${when(which[0].made_at)}. If it is the same one, refuse this. If it is another one, apply it.` };
  });
  throw new HttpError(409, each[0].message, { code: 'MAYBE_TWICE', item: each[0].item, each, twice });
}

/** What a device keeps to look by itself. */
const recent = (client, locationId) => enteredModel.near(client, locationId, new Date(Date.now() - LIST), new Date(Date.now() + HOUR));

module.exports = { KINDS, sameAs, refuseTwice, recent };
