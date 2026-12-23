const { HttpError } = require('../../src/utils/transaction');
const { toId } = require('../../src/utils/ids');
const labelModel = require('../../models/labelModel');
const { manilaToday } = require('../askTime');
const { invalid, readText, readItems, openStock, openLabels, labelError, onItsWay, readCodes, pieces, lotsNamed, saveOrder, showDate, shown } = require('./stock');
const { text, id, itemList } = require('./fields');

// Used and other leave the stock at once. Damaged and expired stay in it until an admin approves the write-off.
const MOVES = ['used', 'other'];
const REASONS = [...MOVES, 'damaged', 'expired'];

/** The items, with the lot somebody chose from the list. */
const readLines = (data) => readItems(data, (raw, item) => {
  const chosen = raw.batch_id !== undefined && raw.batch_id !== null;
  const batch_id = chosen ? toId(raw.batch_id) : null;
  if (chosen && !batch_id) throw invalid('Choose a lot from the list.', item);
  return { batch_id };
});

function validate(data) {
  if (!REASONS.includes(data?.reason)) throw invalid('Choose a reason.');
  const note = readText(data.note, 500, 'The note');
  if (data.reason === 'other' && !note) throw new HttpError(400, 'Say what it was for.', { code: 'NOTE_REQUIRED' });
  return { reason: data.reason, note, items: readLines(data) };
}

/** Takes up to `quantity` pieces from `lots`, in that order, never more than the site has. Returns them by lot. */
function take(product, lots, quantity) {
  const taken = [];
  for (const lot of lots) {
    const some = Math.min(lot.quantity, quantity - pieces(taken), product.on_hand - product.reported - product.taken);
    if (some > 0) {
      lot.quantity -= some;
      product.taken += some;
      taken.push({ ...lot, quantity: some });
    }
  }
  return taken;
}

/** Pieces that already wait to be written off cannot be reported again. */
async function leaveOutReported(client, locationId, stock) {
  const { rows } = await client.query(
    `SELECT product_id, batch_id, sum(quantity)::int AS quantity FROM invex.stock_reviews
      WHERE kind = 'write_off' AND status = 'waiting' AND location_id = $1 AND product_id = ANY($2::int[]) GROUP BY 1, 2`,
    [locationId, [...stock.keys()]]);
  for (const { product_id, batch_id, quantity } of rows) {
    const product = stock.get(product_id);
    product.reported += quantity;
    const lot = product.lots.find((l) => l.id === batch_id);
    if (lot) lot.quantity = Math.max(0, lot.quantity - quantity);
  }
}

/**
 * The labels of these items. A line takes from the lot of its box (`line.box`), and never more than the `usable` pieces in it:
 * none when the box is not in stock here. `live` a label that cannot give the whole line is refused; later a void one counts
 * for its lot only.
 */
async function openBoxes(client, locationId, items, { live, moves }) {
  await openLabels(client, items);
  const boxes = [...new Set(items.map((line) => line.label).filter(Boolean))];
  const waiting = moves || !boxes.length ? new Map() : await labelModel.reported(client, boxes.map((label) => label.id));
  for (const label of boxes) label.usable = label.status === 'in_stock' && label.location_id === locationId ? Math.max(0, label.pieces_left - (waiting.get(label.id) ?? 0)) : 0;
  for (const line of items.filter((l) => l.label)) {
    line.box = line.label.status === 'void' ? null : line.label;
    if (line.label.batch_id && line.label.location_id === locationId) line.batch_id = line.label.batch_id;
    if (!live) continue;
    const { status, location_id, location_name, usable, product_name, lot } = line.label;
    if (status === 'void') throw labelError(line, 'LABEL_VOID', 'This label was cancelled.');
    if (status === 'printed') throw labelError(line, 'LABEL_NOT_RECEIVED',
      'This box is not in stock yet. Record it as stock in first. If it was here already, ask an admin to print a label for it with “Already in stock”.');
    if (status === 'in_transit') throw onItsWay(line);
    if (location_id !== locationId) throw labelError(line, 'LABEL_OTHER_SITE', `This box is at ${location_name}.`, { location_name });
    if (status === 'empty') throw labelError(line, 'LABEL_EMPTY', `This box of ${product_name} is empty.`);
    const asked = items.reduce((sum, other) => sum + (other.label === line.label ? other.quantity : 0), 0);
    if (asked > usable) throw labelError(line, 'NOT_ENOUGH', usable ? `Only ${usable} left in this box of ${product_name}.` : `All that is left in this box of ${product_name} is reported already.`, { left: usable, lot });
  }
}

/** Throws unless these lots can give the whole line: the person is still there to change it. */
function mustFit(line, product, { reason, chosen, lots, expired }) {
  const { item, product_id } = line;
  const no = (code, message, extra) => new HttpError(409, message, { code, item, product_id, ...extra });
  const named = line.batch_id || line.lot;
  const lot = chosen?.lot ?? line.lot ?? undefined;
  const { name } = product;
  if (named && !chosen?.quantity) {
    throw no('LOT_EMPTY', `${lot ? `Lot ${lot}` : 'This lot'} of ${name} is used up. Choose another lot.`, { lot });
  }
  if (named && MOVES.includes(reason) && product.track_expiry && expired(chosen)) {
    throw no('EXPIRED_LOT', `Lot ${lot} of ${name} expired on ${showDate(chosen.expiry)}. Choose another lot.`, { lot, expiry: chosen.expiry });
  }
  if (named && reason === 'expired' && !expired(chosen)) {
    throw no('NOT_EXPIRED', chosen.expiry ? `Lot ${lot} of ${name} is good until ${showDate(chosen.expiry)}.` : `This lot of ${name} has no expiry date.`,
      { lot, expiry: chosen.expiry });
  }
  const left = Math.max(0, Math.min(pieces(lots), product.on_hand - product.reported - product.taken));
  if (left >= line.quantity) return;
  if (!named && !left && reason === 'expired') throw no('NOT_EXPIRED', `No expired lot of ${name} is left to report.`);
  const old = MOVES.includes(reason) && product.lots.find((l) => l.quantity && expired(l));
  if (!named && !left && old) {
    throw no('EXPIRED_LOT', `Only expired stock of ${name} is left: lot ${old.lot} expired on ${showDate(old.expiry)}.`, { lot: old.lot, expiry: old.expiry });
  }
  throw no('NOT_ENOUGH', left ? `Only ${left} left of ${name}${lot ? ` in lot ${lot}` : ''}.` : `No ${name} left at this site.`, { left, lot });
}

/**
 * Chooses the pieces for these items, lot by lot, and asks for the reviews that needs. Sets `taken` (the pieces by lot), `short` and
 * `box` on every item. Nothing has moved after it. Returns { stock, reviews }.
 */
async function pickPieces(client, { user, location_id, made_at, items, reason, mode, now }) {
  const live = mode === 'live';
  const moves = MOVES.includes(reason);
  // The lots are chosen as they were when it was made. One that is expired when the record arrives is always looked at.
  const expiredOn = (today) => (lot) => Boolean(lot.expiry) && lot.expiry < today;
  const expired = expiredOn(manilaToday(made_at));
  const overdue = expiredOn(manilaToday(now));
  const stock = await openStock(client, location_id, items, mode);
  if (!moves) await leaveOutReported(client, location_id, stock);
  await openBoxes(client, location_id, items, { live, moves });
  const reviews = await readCodes(client, items, stock, live, user);
  const pick = (line) => {
    const product = stock.get(line.product_id);
    const chosen = product.lots.find((l) => l.id && l.id === line.batch_id) || (line.lot && lotsNamed(product, line.lot)[0]);
    // Expiry is only watched for a product that tracks it; for another one a lot past its date is just the last choice.
    const past = product.lots.filter(expired);
    const good = product.lots.filter((l) => !expired(l));
    const first = { expired: past, damaged: product.lots }[reason] || (product.track_expiry ? good : [...good, ...past]);
    const loose = line.box && !line.box.batch_id && reason !== 'expired' ? product.lots.filter((l) => !l.id) : []; // the pieces of this box are in no lot
    const lots = line.batch_id || line.lot ? [chosen].filter(Boolean) : [...new Set([...loose, ...first])];
    if (live) mustFit(line, product, { reason, chosen, lots, expired });
    line.taken = take(product, live ? lots : [...lots, ...first, ...product.lots], Math.min(line.quantity, line.box?.usable ?? Infinity));
    if (line.box) line.box.usable -= pieces(line.taken);
    line.short = line.quantity - pieces(line.taken);

    const ask = (kind, some, more) => reviews.push({
      kind, product_id: line.product_id, label_id: line.box?.id, batch_id: some.length === 1 ? some[0].id : null, quantity: pieces(some), ...more });
    const others = line.batch_id || line.lot ? line.taken.filter((l) => l.id !== chosen?.id) : [];
    const asked = chosen?.lot ?? line.lot;
    if (moves) {
      if (others.length) ask('lot_changed', others, { details: { asked_lot: asked, lots: others.map(shown) } });
      const old = product.track_expiry ? line.taken.filter(overdue) : [];
      if (old.length) ask('expired_lot', old, { details: { lots: old.map(shown) } });
    } else {
      line.taken.forEach((lot) => ask('write_off', [lot], { reason, details: others.includes(lot) ? { asked_lot: asked } : {} }));
    }
    if (line.short) ask('short', [], { quantity: line.short, details: { asked: line.quantity, had: line.quantity - line.short } });
  };
  // Lots the person chose go first, so a line without one does not empty them.
  items.filter((line) => line.batch_id || line.lot).forEach(pick);
  items.filter((line) => !line.batch_id && !line.lot).forEach(pick);
  return { stock, reviews };
}

async function apply(client, { user, record, mode, now, approver }) {
  const { reason, items } = record.data;
  const moves = MOVES.includes(reason);
  const { stock, reviews } = await pickPieces(client, { ...record, user, reason, items, mode, now });
  let order = null;
  if (moves) {
    // One line per lot. What was short is written on the last one.
    const lines = items.flatMap(({ product_id, taken, short, box }) => (taken.length ? taken : [{ id: null, quantity: 0 }])
      .map((lot, i, all) => ({ product_id, batch_id: lot.id, label_id: box?.id ?? null, quantity: lot.quantity, short: i === all.length - 1 ? short : 0 })));
    order = await saveOrder(client, 'OUT', { user, record, mode, stock, lines });
    for (const { label_id, quantity } of lines) if (label_id) await labelModel.take(client, label_id, quantity);
  }
  return {
    order,
    log: 'CREATE_OUT_ORDER',
    reviews,
    result: { id: order?.id ?? null, items: items.map(({ product_id, quantity, short, taken }) => {
      const { name, on_hand, taken: gone } = stock.get(product_id);
      return { product_id, name, quantity, short, lots: taken.map(shown), on_hand: moves || approver ? on_hand - gone : on_hand };
    }) },
  };
}

const lines = itemList({ batch_id: id });
const fields = { reason: text(30), note: text(500), items: lines };

module.exports = { capability: 'stock.move', fields, lines, validate, apply, readLines, take, leaveOutReported, pickPieces };
