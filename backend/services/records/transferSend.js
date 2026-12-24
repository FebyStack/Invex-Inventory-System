// Sending stock to another site. It leaves the stock at once, as a stock out would, and is at neither site until somebody there
// has counted it (./transferReceive).
const { HttpError } = require('../../src/utils/transaction');
const { toId } = require('../../src/utils/ids');
const transferModel = require('../../models/transferModel');
const labelModel = require('../../models/labelModel');
const productModel = require('../../models/productModel');
const transferService = require('../transferService');
const { movePieces, pieces, shown } = require('./stock');
const { id } = require('./fields');
const { lines, readLines, pickPieces } = require('./stockOut');

function validate(data) {
  const request_id = toId(data?.request_id);
  if (data?.request_id && !request_id) throw transferService.notFound();
  return { to_location_id: toId(data?.to_location_id), request_id, items: readLines(data) };
}

/**
 * The request this answers, locked, or null. An admin who applies a held record sends it without its request when that
 * one was answered already, or was (or can be) asked by the same person: the parcel did leave.
 */
async function openRequest(client, { user, who, record, mode, made_as }) {
  const { request_id, to_location_id } = record.data;
  if (!request_id) return null;
  const t = await transferModel.lock(client, request_id);
  if (!t || t.from_location_id !== record.location_id) throw transferService.notFound();
  const unknown = user.id === null || made_as || t.requested_by === null; // `made_as`: `user` only handed it in
  const own = unknown || t.requested_by === user.id;
  if (mode === 'held' && t.status !== 'requested') return null;
  if (t.status !== 'requested') throw transferService.wrongState(t);
  if (mode === 'held' && own) {
    await transferModel.update(client, t.id, { status: 'cancelled', stopped_by: who.id, stopped_at: new Date(), stop_reason: 'Sent without this request.' });
    return null;
  }
  if (own) {
    throw new HttpError(403, unknown ? 'Invex does not know who sent this, so it can be the person who asked for it.' : 'You asked for this yourself. Someone else has to send it.', { code: 'OWN_REQUEST' });
  }
  if (t.to_location_id !== to_location_id) throw new HttpError(400, 'This request came from another site.', { code: 'INVALID_SITE' });
  return t;
}

/**
 * What travels: one row per lot, and per box that goes as a whole. A box of which only a part goes, or whose pieces are from
 * several lots, stays, with that much less in it; those pieces travel without a label.
 */
async function pack(client, items) {
  const boxes = new Map();
  for (const { box, taken } of items) if (box) boxes.set(box, [...(boxes.get(box) ?? []), ...taken]);
  const whole = new Set();
  for (const [box, taken] of boxes) {
    if (!taken.length) continue;
    if (pieces(taken) === box.pieces_left && taken.every((lot) => lot.id === taken[0].id)) whole.add(box);
    else await labelModel.take(client, box.id, pieces(taken));
  }
  if (whole.size) await labelModel.depart(client, [...whole].map((box) => box.id));
  const rows = new Map();
  for (const { product_id, box, taken } of items) {
    for (const { id, lot, expiry, quantity } of taken) {
      const label_id = whole.has(box) ? box.id : null;
      const key = `${product_id} ${id} ${label_id}`;
      if (rows.has(key)) rows.get(key).sent += quantity;
      else rows.set(key, { product_id, batch_id: id, lot, expiry, label_id, sent: quantity });
    }
  }
  return [...rows.values()];
}

async function apply(client, { user, who, record, mode, now, made_as }) {
  const { items, to_location_id } = record.data;
  await transferService.requireSites(client, record.location_id, to_location_id);
  const request = await openRequest(client, { user, who, record, mode, made_as });
  const { stock, reviews } = await pickPieces(client, { ...record, user, reason: 'used', items, mode, now });
  const rows = await pack(client, items);

  const sent = { status: 'in_transit', sent_by: user.id, sent_device_id: user.device?.id ?? null, sent_at: record.made_at, submission_id: record.id };
  if (request) await transferModel.update(client, request.id, sent);
  const id = request?.id ?? await transferModel.insert(client, { from_location_id: record.location_id, to_location_id, ...sent });
  await transferModel.saveItems(client, id, 'sent', [...stock.values()].map((p) => ({ product_id: p.id, quantity: p.taken })));
  await transferModel.saveLots(client, id, rows);
  await movePieces(client, rows.map((row) => ({ ...row, quantity: row.sent })), record.location_id, -1);
  return {
    transfer: { id },
    // A product that was deleted since: the other site has to find it to count it.
    back: mode === 'held' ? await productModel.bringBack(client, items, record.location_id, who.id, null) : [],
    log: 'SEND_TRANSFER',
    reviews,
    result: { id, status: 'in_transit', items: items.map(({ product_id, quantity, short, taken }) => {
      const { name, on_hand, taken: gone } = stock.get(product_id);
      return { product_id, name, quantity, short, lots: taken.map(shown), on_hand: on_hand - gone };
    }) },
  };
}

const fields = { to_location_id: id, request_id: id, items: lines };

module.exports = { capability: 'transfers.move', fields, validate, apply };
