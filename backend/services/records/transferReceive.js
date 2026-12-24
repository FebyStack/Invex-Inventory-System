// Receiving a transfer: somebody counts what came, without having been told how much was sent. What arrived, at most what was
// sent, goes into the stock; the rest is missing until an admin says what became of it.
const { HttpError } = require('../../src/utils/transaction');
const { toId } = require('../../src/utils/ids');
const { can } = require('../../src/utils/capabilities');
const countModel = require('../../models/countModel');
const transferModel = require('../../models/transferModel');
const labelModel = require('../../models/labelModel');
const transferService = require('../transferService');
const { id, text, itemList } = require('./fields');
const { readText, readItems, openStock, openLabels, readCodes, shown } = require('./stock');

function validate(data) {
  const transfer_id = toId(data?.transfer_id);
  const send_id = typeof data?.send_id === 'string' && /^[\w-]{16,64}$/.test(data.send_id) ? data.send_id : null;
  if (!transfer_id && !send_id) throw transferService.notFound();
  return { transfer_id, send_id: transfer_id ? null : send_id, items: readItems(data, undefined, { none: true }), override_reason: readText(data.override_reason, 500, 'The reason') };
}

/**
 * Who allows that one person has a part in sending and in receiving, or that nobody knows for sure: { override_by, override_reason }, or
 * an error. Nothing when all are different people. A part: made the record, handed it over (`sent_by`) or applied it as an admin.
 */
function requireTwoPeople(t, { user, who, record, mode, override_reason, sent_by, made_as }) {
  const senders = [t.sent_by, ...t.also_sent];
  const receivers = [user.id, ...(mode === 'held' ? [who.id] : []), ...(sent_by ? [sent_by.id] : []), ...(made_as ? [null] : [])]; // `made_as`: Invex does not know who made it
  const unknown = [...senders, ...receivers].includes(null);
  if (!unknown && !receivers.some((id) => senders.includes(id))) return {};
  // On a held record the reason of the admin who decides counts, never the one that came with it.
  const reason = mode === 'held' ? override_reason : record.data.override_reason;
  if (reason && who.id !== null && can(who.role, 'transfers.manage')) return { override_by: who.id, override_reason: reason };
  throw new HttpError(403, unknown ? 'Invex does not know who sent or who received this, so it can be one person. An admin has to allow it and say why.'
    : t.sent_by === user.id ? 'The person who sent a transfer cannot receive it too. Ask a colleague, or an admin.'
      : 'Somebody who had a part in sending this also has a part in receiving it. An admin has to allow it and say why.', { code: 'SAME_PERSON' });
}

/**
 * Spreads what was counted over the lots that were sent (sets `received`): first the lines with a label, then those that name a lot.
 * Returns how many pieces are more than was sent.
 */
function countIn(rows, lines) {
  for (const row of rows) row.received = 0;
  const fill = (some, quantity) => {
    for (const row of some) {
      const pieces = Math.min(row.sent - row.received, quantity);
      row.received += pieces;
      quantity -= pieces;
    }
    return quantity;
  };
  const byLabel = (line) => rows.filter((row) => row.label_id && row.label_id === line.label?.id);
  const byLot = (line) => rows.filter((row) => line.lot && row.lot?.toLowerCase() === line.lot.toLowerCase());
  const left = lines.map((line) => ({ line, quantity: fill(byLabel(line), line.quantity) }));
  for (const some of left) some.quantity = fill(byLot(some.line), some.quantity);
  return left.reduce((extra, { quantity }) => extra + fill(rows, quantity), 0);
}

async function apply(client, { user, who, record, mode, override_reason, sent_by, made_as }) {
  const { transfer_id, send_id, items } = record.data;
  const live = mode === 'live';
  const t = await transferModel.lock(client, transfer_id, send_id);
  if (!t || t.to_location_id !== record.location_id) throw transferService.notFound();
  // An admin can still take the count of a transfer that was cancelled while it was made.
  if (t.status !== 'in_transit' && !(mode === 'held' && t.status === 'cancelling')) throw transferService.wrongState(t);
  const override = requireTwoPeople(t, { user, who, record, mode, override_reason, sent_by, made_as });

  const sent = await transferModel.sentItems(client, t.id);
  // A product may have been deleted since it was sent: its pieces are here all the same.
  const stock = await openStock(client, record.location_id, [...items, ...sent], 'held');
  await openLabels(client, items);
  const unknown = items.find((line) => !sent.some((i) => i.product_id === line.product_id));
  if (live && unknown) {
    throw new HttpError(409, `${stock.get(unknown.product_id).name} is not in this transfer. Take it off the list.`,
      { code: 'NOT_IN_TRANSFER', item: unknown.item, product_id: unknown.product_id });
  }
  const reviews = await readCodes(client, items, stock, live, user);

  const rows = await transferModel.lots(client, t.id);
  const results = [];
  for (const product_id of new Set([...items, ...sent].map((line) => line.product_id))) {
    const lines = items.filter((line) => line.product_id === product_id);
    const own = rows.filter((row) => row.product_id === product_id);
    const { name, on_hand } = stock.get(product_id);
    const was = sent.find((i) => i.product_id === product_id)?.sent ?? 0;
    const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);
    const extra = countIn(own, lines);
    const received = quantity - extra;
    if (extra) {
      reviews.push({ kind: 'transfer_difference', product_id, quantity: extra, details: { product_name: name, counted: quantity, sent: was } });
      // More left than was recorded, so the site that sent it has too many in Invex, and this one too few.
      await countModel.ask(client, { product_id, location_ids: [t.from_location_id, t.to_location_id], at: record.made_at });
    }
    results.push({ product_id, name, quantity, sent: was, received, missing: was - received, extra, on_hand: on_hand + received,
      lots: own.filter((row) => row.received).map((row) => shown({ ...row, quantity: row.received })) });
  }

  const parts = rows.filter((row) => row.received).map((row) => ({ row, pieces: row.received }));
  const back = await transferService.bring(client, t, t.to_location_id, parts, 'to_batch_id', who.id, live ? undefined : record.made_at); // live: somebody may have counted since it was sent
  await transferModel.noteArrived(client, rows);
  await labelModel.arrive(client, transferService.boxes(parts, 'to_batch_id'), t.to_location_id);
  await transferModel.saveReceived(client, t.id, sent.map((i) => ({ product_id: i.product_id, quantity: results.find((r) => r.product_id === i.product_id).received })));
  const status = results.some((r) => r.missing) ? 'short' : 'received';
  await transferModel.update(client, t.id, { status, received_by: user.id, received_device_id: user.device?.id ?? null, received_at: record.made_at, ...override });
  return { transfer: { id: t.id }, log: 'RECEIVE_TRANSFER', reviews, back, result: { id: t.id, status, items: results } };
}

const fields = { transfer_id: id, send_id: text(64), items: itemList(), override_reason: text(500) };

module.exports = { capability: 'transfers.move', fields, validate, apply };
