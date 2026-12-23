// What a count does to the stock: the correction, an admin's decision, and what a record that arrives later changes about it.
const countModel = require('../models/countModel');
const labelModel = require('../models/labelModel');
const productModel = require('../models/productModel');
const recordModel = require('../models/recordModel');
const reviewModel = require('../models/reviewModel');
const { manilaToday } = require('./askTime');
const { putBack } = require('./putBack');
const { openStock, pieces, movePieces, saveOrder } = require('./records/stock');
const { take, leaveOutReported } = require('./records/stockOut');
const { HttpError } = require('../src/utils/transaction');

/** What POST /api/records/:kind/:id/undo takes a count back with, or null. */
const undoOf = ({ order_id, adjustment_id }) => (order_id ? { kind: 'stock_out', id: String(order_id) } : adjustment_id ? { kind: 'correction', id: String(adjustment_id) } : null);

/** The correction of a count, as recordModel knows it. */
const correctionOf = ({ order_id, adjustment_id }) => (order_id ? { source: 'orders', row_id: order_id } : adjustment_id ? { source: 'stock_adjustments', row_id: adjustment_id } : null);

/**
 * Chooses `wanted` pieces to take: first out of the lots in `before` [{ batch_id, quantity }], then what expires first, or, of pieces that
 * were used, what had not expired. Pieces that wait to be written off go last: those are still there to be approved.
 */
async function pick(client, product, count, wanted, before, again) {
  const day = manilaToday(count.made_at);
  const last = (lot) => Boolean(count.as_used && product.track_expiry && lot.expiry && lot.expiry < day);
  const inOrder = (lots) => [...lots.filter((lot) => !last(lot)), ...lots.filter(last)];
  const all = product.lots.map((lot) => ({ ...lot }));
  await leaveOutReported(client, count.location_id, new Map([[product.id, product]]));
  const got = [];
  for (const { batch_id, quantity } of before) got.push(...take(product, product.lots.filter((lot) => lot.id === batch_id), Math.min(quantity, wanted - pieces(got))));
  got.push(...take(product, inOrder(product.lots), wanted - pieces(got)));
  for (const { id, quantity } of got) all.find((lot) => lot.id === id).quantity -= quantity;
  product.reported = 0;
  got.push(...take(product, inOrder(all), wanted - pieces(got)));
  const left = pieces(got);
  if (left < wanted) {
    // Not expected to happen: a count that is compared again leaves as many as before. If it does, nothing changes, and who made the record hears no number.
    if (again) throw new HttpError(409, `${product.name} was counted after this, and the two do not fit together. Count it again first.`, { code: 'NOT_ENOUGH' });
    throw new HttpError(409, `This count takes ${wanted} off, but only ${left} of ${product.name} ${left === 1 ? 'is' : 'are'} left. Refuse it and count again.`, { code: 'NOT_ENOUGH', left });
  }
  return got.map((lot) => ({ batch_id: lot.id, quantity: -lot.quantity }));
}

/**
 * What a correction did to each lot [{ batch_id, quantity }], in the end: only additions, or only what it took. What it put in one lot
 * and took off another is left out, because the pieces in the first one may be used by now, and then it could not be undone.
 */
function inTheEnd(lots, difference) {
  const sum = new Map();
  for (const { batch_id, quantity } of lots) sum.set(batch_id, (sum.get(batch_id) ?? 0) + quantity);
  let rest = Math.abs(difference);
  return [...sum].flatMap(([batch_id, quantity]) => {
    const some = Math.min(Math.max(0, quantity * Math.sign(difference)), rest);
    rest -= some;
    return some ? [{ batch_id, quantity: some * Math.sign(difference) }] : [];
  });
}

/**
 * Makes the stock right for a count, by its difference, as a correction by `user`. `old` { difference, lots, boxes, ref }: the
 * correction it had; missing pieces of that one are in the stock again (giveBack), extra ones are still in. `again`: because of another
 * record. Returns the count.
 */
async function correct(client, count, user, { mode = 'held', status, old, again } = {}) {
  const { product_id, location_id, made_at, difference } = count;
  const product = (await openStock(client, location_id, [{ product_id }], 'held')).get(product_id);
  const had = old?.difference > 0 ? old : { difference: 0, lots: [], boxes: [] };
  const move = difference - had.difference;
  const moved = move > 0 ? [{ batch_id: product.track_expiry ? await countModel.undatedLot(client, product_id, location_id) : null, quantity: move }]
    : move < 0 ? await pick(client, product, count, -move, (old?.lots ?? []).map((lot) => ({ ...lot, quantity: Math.abs(lot.quantity) })), again) : [];
  const lots = inTheEnd([...had.lots, ...moved], difference);
  const named = lots.filter((lot) => lot.batch_id);
  const same = old?.difference === difference && named.length === old.lots.length && named.every((lot) => old.lots.some((was) => was.batch_id === lot.batch_id && was.quantity === lot.quantity));

  const changes = {};
  const asOrder = !same && difference < 0 && count.as_used && !had.difference;
  if (same) await recordModel.setAside(client, old.ref, false);
  else {
    if (old) await recordModel.markUndone(client, old.ref, user.id, 'A record from before this count changed it.');
    Object.assign(changes, { status, order_id: null, adjustment_id: null });
  }
  if (asOrder) {
    changes.order_id = (await saveOrder(client, 'OUT', {
      user, record: { location_id, made_at, data: { reason: 'used', note: 'Count' } }, mode, stock: new Map([[product_id, product]]),
      lines: lots.map((lot) => ({ product_id, batch_id: lot.batch_id, label_id: null, quantity: -lot.quantity, short: 0 })),
    })).id;
  } else if (move) {
    await movePieces(client, moved.map((lot) => ({ product_id, batch_id: lot.batch_id, quantity: Math.abs(lot.quantity) })), location_id, Math.sign(move));
  }
  if (!same && difference && !asOrder) changes.adjustment_id = await countModel.insertCorrection(client, { ...count, lots: named, user });
  changes.boxes = JSON.stringify([...had.boxes, ...(move < 0 ? await labelModel.fit(client, product_id, location_id) : [])]);
  return countModel.update(client, count.id, changes);
}

/** The pieces that a count took off are in the stock again, and in their lots and boxes, until `correct` decides about them. */
async function giveBack(client, count) {
  const ref = correctionOf(count);
  await putBack(client, { location_id: count.location_id, at: count.made_at }, await recordModel.movesOf(client, ref));
  await recordModel.setAside(client, ref, true);
  if (count.boxes.length) await labelModel.putBack(client, count.boxes, count.location_id);
}

/** A count is compared again: with `stock` and `reported`. Its correction is replaced when it is another one now, and an admin is told. */
async function compareAgain(client, count, { stock, reported, given, user }) {
  const now = await countModel.update(client, count.id, { stock, reported });
  const { counted, expected, difference } = now;
  if (count.status === 'waiting') {
    if (difference) await reviewModel.change(client, count.review_id, Math.abs(difference), { expected, difference, reported: stock - expected });
    else {
      await countModel.update(client, count.id, { status: 'matched' });
      await reviewModel.decide(client, count.review_id, { status: 'checked', user_id: user.id, note: 'Records from before this count explain the difference.' });
    }
    return false;
  }
  if (difference === count.difference && !given) return false;
  const ref = correctionOf(count);
  if (count.difference < 0 && !given) await giveBack(client, count);
  await correct(client, now, { id: count.approved_by ?? count.counted_by, device: count.device_id && { id: count.device_id } }, {
    status: !difference ? 'matched' : count.status === 'matched' ? 'corrected' : count.status,
    again: true,
    old: ref && { ref, difference: count.difference, boxes: count.boxes, lots: (await recordModel.movesOf(client, ref)).flatMap((move) => move.lots) },
  });
  if (difference === count.difference) return false;
  await reviewModel.countChanged(client, count, { count_id: count.id, counted, expected, difference, was: { expected: count.expected, difference: count.difference } });
  return true;
}

/**
 * Runs `work`, which changes the stock of these products (`ids`) at a site as of `made_at`, in the caller's transaction. Counts that were
 * made after that moment are compared again, so that the stock stays what was counted: pieces that such a count took off are there while
 * `work` runs. Returns { done, changed }: what `work` returned, and whether a count was corrected in another way.
 */
async function around(client, { user, location_id, ids, made_at }, work) {
  const counts = location_id ? await countModel.after(client, ids, location_id, made_at) : [];
  if (!counts.length) return { done: await work(), changed: false };
  const given = new Set();
  for (const id of new Set(counts.map((count) => count.product_id))) {
    const first = counts.find((count) => count.product_id === id && count.status !== 'waiting');
    if (first?.difference < 0) given.add(first);
  }
  for (const count of given) await giveBack(client, count);
  const read = async () => { const all = []; for (const count of counts) all.push(await countModel.stockAt(client, count, count.made_at)); return all; };
  const before = await read();
  const done = await work();
  const now = await read();
  let changed = false;
  const carried = new Map(); // product → what the earlier counts of it changed about the later ones
  for (const [i, count] of counts.entries()) {
    const moved = now[i].stock - before[i].stock + (carried.get(count.product_id) ?? 0);
    const reported = Math.max(0, now[i].reported - before[i].reported);
    if (!moved && !reported && !given.has(count)) continue;
    if (await compareAgain(client, count, { stock: count.stock + moved, reported: count.reported + reported, given: given.has(count), user })) {
      changed = true;
      carried.set(count.product_id, (carried.get(count.product_id) ?? 0) + (await countModel.get(client, count.id)).difference - count.difference);
    }
  }
  for (const count of counts) await countModel.answerShort(client, count);
  return { done, changed };
}

/** An admin approves a count that waits: its difference is applied, so what moved since stays. Returns how it can be undone. */
async function approve(client, review, user, note) {
  const { product_id, location_id } = review;
  const count = await countModel.get(client, review.details.count_id);
  await productModel.lockIfDeleted(client, [product_id]);
  const { done } = await around(client, { user, location_id, ids: [product_id], made_at: count.made_at }, () => correct(client, count, user, { status: 'approved' }));
  await productModel.bringBack(client, [{ product_id }], location_id, user.id);
  await reviewModel.decide(client, review.id, { status: 'approved', user_id: user.id, note });
  return undoOf(done);
}

module.exports = { around, approve, correct, undoOf };
