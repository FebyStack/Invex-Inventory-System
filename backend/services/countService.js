// What a count does to the stock: the correction, an admin's decision, and what a record that arrives later changes about it.
const countModel = require('../models/countModel');
const labelModel = require('../models/labelModel');
const productModel = require('../models/productModel');
const recordModel = require('../models/recordModel');
const reviewModel = require('../models/reviewModel');
const transferModel = require('../models/transferModel');
const { manilaToday } = require('./askTime');
const { putBack } = require('./putBack');
const { openStock, pieces, movePieces, saveOrder } = require('./records/stock');
const { take, leaveOutReported } = require('./records/stockOut');
const { can } = require('../src/utils/capabilities');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const stockModel = require('../src/models/stockModel');

// Up to this many pieces, and up to this part of what was expected, a difference is corrected at once. The database has the same limit
// for a count between the stock with the pieces that wait to be written off and without them (fn_count_expected, migration 028).
const SMALL = { pieces: 5, part: 10 };
const isSmall = ({ difference, expected }) => Math.abs(difference) <= SMALL.pieces && Math.abs(difference) * SMALL.part <= expected;

/**
 * Small differences add up: is this one still small together with those of 7 days that no admin has seen (countModel.recent), when they go the same way?
 * { small, week }: `week` is all of them together, null when there is only this one. The review keeps it as it was when the count was compared.
 */
async function addUp(client, count) {
  const before = await countModel.recent(client, count);
  const week = before * count.difference > 0 ? before + count.difference : null;
  return { small: isSmall({ ...count, difference: week ?? count.difference }), week };
}

/** Tells an admin, and nobody else, that staff took counts of this product back (`twice`, countModel.takenBack) before this one. It stops nothing. */
const countedTwice = ({ id, product_id, counted, expected, difference }, twice) => (
  { kind: 'counted_twice', product_id, quantity: Math.abs(difference) || null, details: { count_id: id, counted, expected, difference, twice } });

/** What POST /api/records/:kind/:id/undo takes a count back with, or null. */
const undoOf = ({ id, status, order_id, adjustment_id }) => (status === 'waiting' ? { kind: 'count', id: String(id) } : order_id ? { kind: 'stock_out', id: String(order_id) } : adjustment_id ? { kind: 'correction', id: String(adjustment_id) } : null);

/** Whose a review about this count is. */
const ofCount = ({ location_id, product_id, submission_id, counted_by, device_id, made_at }) => ({ location_id, product_id, submission_id, user_id: counted_by, device_id, made_at });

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

/**
 * A count is compared again: with `stock` and `reported`. Its correction is replaced when it is another one now, and an admin is told.
 * `asks`: nobody has seen this difference (settle), so it is treated as if it was counted now: a large one waits for an admin, unless `user`
 * is the admin who counted, and so does one that takes more than there is. An approval is for as many pieces as were approved: what goes
 * beyond that is not in the name of who approved it. More pieces than expected, while a transfer was open that no admin has seen with this
 * count, always wait (transferModel.openAt); `opened`: there is such a transfer only now. Returns whether the count does something else to the stock now.
 */
async function compareAgain(client, count, { stock, reported, given, user, asks, opened }) {
  const now = await countModel.update(client, count.id, { stock, reported });
  const { counted, expected, difference } = now;
  const was = { expected: count.expected, difference: count.difference };
  const { small, week } = await addUp(client, now);
  const transfers = difference > 0 ? await transferModel.openAt(client, now) : [];
  if (count.status === 'waiting') {
    if (difference) await reviewModel.change(client, count.review_id, Math.abs(difference), { expected, difference, reported: stock - expected, week, transfers });
    else {
      await countModel.update(client, count.id, { status: 'matched' });
      await reviewModel.decide(client, count.review_id, { status: 'checked', user_id: user.id, note: 'Records from before this count explain the difference.' });
      if (count.twice) await reviewModel.insert(client, { ...ofCount(count), ...countedTwice(now, count.twice) });
    }
    return false;
  }
  if (difference === count.difference && !given && !opened) return false;
  const ref = correctionOf(count);
  if (count.difference < 0 && !given) await giveBack(client, count);
  const approved = count.approved_by && Math.sign(difference) === Math.sign(count.approved) && Math.abs(difference) <= Math.abs(count.approved);
  const unseen = transfers.some((t) => !(approved && count.transfers?.some((known) => known.id === t.id)));
  const own = can(count.role, 'reviews.decide') && count.counted_by === user.id;
  // What it added is used since: then it stays, and an admin is told of the transfer.
  const stays = unseen && (await countModel.stockAt(client, count, 'infinity')).stock < count.difference;
  const waits = (unseen && !stays) || (asks && ((!small && !approved && !own) || count.on_hand + difference < count.difference));
  if (stays && difference === count.difference) {
    await reviewModel.countChanged(client, count, { count_id: count.id, counted, expected, difference, was, transfers });
    return true;
  }
  const closed = waits && await countModel.isFollowed(client, now); // only one can wait, and the last one counts
  if (waits && !closed) await countModel.closeOther(client, now, user.id);
  await correct(client, waits ? { ...now, difference: 0 } : now, { id: approved ? count.approved_by : count.counted_by, device: count.device_id && { id: count.device_id } }, {
    status: closed ? 'closed' : waits ? 'waiting' : !difference ? 'matched' : approved ? 'approved' : 'corrected',
    again: true,
    old: ref && { ref, difference: count.difference, boxes: count.boxes, lots: (await recordModel.movesOf(client, ref)).flatMap((move) => move.lots) },
  });
  if (closed) return true;
  if (difference === count.difference && !waits) return false;
  if (waits) {
    await reviewModel.countWaits(client, count.id, user.id);
    const { id: review_id } = await reviewModel.insert(client, {
      ...ofCount(count), kind: 'count_difference', quantity: Math.abs(difference),
      details: { count_id: count.id, counted, expected, difference, reported: stock - expected, as_used: count.as_used, week, transfers, was: { ...was, ...(count.approved_by && { approved: true }) } },
    });
    await countModel.update(client, count.id, { review_id });
  } else await reviewModel.countChanged(client, count, { count_id: count.id, counted, expected, difference, was, ...(stays && { transfers }) });
  return true;
}

/**
 * The last count of each of these products at a site, unless one waits: pieces that it left out, and that were not written off after all,
 * are looked at now. Of an earlier count that is not needed, as long as the last one stands. The caller holds the stock. Returns those
 * counts as they were.
 */
async function settle(client, user, location_id, ids) {
  const counts = await countModel.unsettled(client, ids, location_id);
  for (const count of counts) {
    await countModel.update(client, count.id, { returned: 0 });
    await compareAgain(client, count, { stock: count.stock, reported: Math.max(0, count.reported - count.returned), user, asks: true });
  }
  return counts;
}

/**
 * Runs `work`, which changes the stock of these products (`ids`) at a site as of `made_at`, in the caller's transaction. Counts that were
 * made after that moment are compared again, also when `work` tells of a transfer whose pieces they may have found, so that the stock stays what was counted: pieces that such a count took off are there while
 * `work` runs. Returns { done, changed, counts }: what `work` returned, whether a count was corrected in another way, and what became of
 * the counts that say something else now, [{ count_id, product_id, name, status, counted, expected, difference }].
 */
async function around(client, { user, location_id, ids, made_at }, work) {
  const counts = location_id ? await countModel.after(client, ids, location_id, made_at) : [];
  if (!counts.length) return { done: await work(), changed: false, counts: await countModel.different(client, await settle(client, user, location_id, ids)) };
  const given = new Set();
  for (const id of new Set(counts.map((count) => count.product_id))) {
    const first = counts.find((count) => count.product_id === id && count.status !== 'waiting');
    if (first?.difference < 0) given.add(first);
  }
  for (const count of given) await giveBack(client, count);
  const read = async () => { const all = []; for (const count of counts) all.push({ ...await countModel.stockAt(client, count, count.made_at), open: count.difference > 0 ? await transferModel.openAt(client, count) : [] }); return all; };
  const before = await read();
  const done = await work();
  const now = await read();
  let changed = false;
  const applied = ({ status, difference }) => (['waiting', 'closed'].includes(status) ? 0 : difference);
  const carried = new Map(); // product → what the earlier counts of it changed about the later ones
  for (const [i, count] of counts.entries()) {
    const moved = now[i].stock - before[i].stock + (carried.get(count.product_id) ?? 0);
    let reported = now[i].reported - before[i].reported;
    if (reported < 0 && count.status !== 'waiting') {
      await countModel.update(client, count.id, { returned: count.returned - reported }); // see settle
      reported = 0;
    }
    const opened = now[i].open.some((t) => !before[i].open.some((was) => was.id === t.id));
    if (!moved && !reported && !given.has(count) && !opened) continue;
    if (await compareAgain(client, count, { stock: count.stock + moved, reported: Math.max(0, count.reported + reported), given: given.has(count), user, opened })) {
      changed = true;
      carried.set(count.product_id, (carried.get(count.product_id) ?? 0) + applied(await countModel.get(client, count.id)) - applied(count));
    }
  }
  for (const count of counts) await countModel.answerShort(client, count);
  const settled = await settle(client, user, location_id, ids);
  return { done, changed, counts: await countModel.different(client, [...counts, ...settled.filter((one) => !counts.some((count) => count.id === one.id))]) };
}

/** An admin approves a count that waits: its difference is applied, so what moved since stays. Returns how it can be undone, and `counts` (around). */
async function approve(client, review, user, note) {
  const { product_id, location_id } = review;
  const count = await countModel.get(client, review.details.count_id);
  await productModel.lockIfDeleted(client, [product_id]);
  const { done, counts } = await around(client, { user, location_id, ids: [product_id], made_at: count.made_at }, () => correct(client, count, user, { status: 'approved' }));
  await productModel.bringBack(client, [{ product_id }], location_id, user.id);
  await reviewModel.decide(client, review.id, { status: 'approved', user_id: user.id, note });
  return { correction: undoOf(done), counts: counts.filter((one) => one.count_id !== count.id) };
}

/**
 * An admin refuses a count that waits, or (`ofTransfer`) says that the extra pieces are those of a transfer: it was right, but the transfer puts
 * them in the stock. The count before it is the last now. Returns `counts` (around).
 */
async function refuse(client, { product_id, location_id, details }, user, ofTransfer) {
  if (ofTransfer) await countModel.update(client, details.count_id, { status: 'closed' });
  else await countModel.drop(client, details.count_id, 'refused');
  return countModel.different(client, await settle(client, user, location_id, [product_id]));
}

/** A count that was far off, taken back by staff and not made again by the end of the next day, comes to To review by itself. */
async function tellForgotten() {
  for (const one of await countModel.forgotten()) {
    await withTransaction(async (client) => {
      await stockModel.lockStock(client, [one.product_id], [one.location_id]);
      if (!(await countModel.forgotten(client)).some((left) => left.product_id === one.product_id && left.location_id === one.location_id)) return;
      const twice = await countModel.takenBack(client, one.product_id, one.location_id);
      await reviewModel.insert(client, { ...ofCount(await countModel.get(client, twice.at(-1).count_id)), kind: 'counted_twice', details: { twice } });
    });
  }
}

module.exports = { isSmall, addUp, countedTwice, tellForgotten, around, approve, refuse, correct, undoOf };
