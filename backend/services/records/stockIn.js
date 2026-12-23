const { HttpError } = require('../../src/utils/transaction');
const { isDate } = require('../../src/utils/input');
const labelModel = require('../../models/labelModel');
const restockModel = require('../../models/restockModel');
const transferModel = require('../../models/transferModel');
const { manilaToday } = require('../askTime');
const { invalid, readText, readItems, openStock, openLabels, labelError, onItsWay, readCodes, lotFor, saveOrder, showDate } = require('./stock');

const validate = (data) => ({
  items: readItems(data, ({ expiry = null }, item) => {
    if (expiry !== null && expiry !== '' && !isDate(expiry)) throw invalid('Enter a real expiry date.', item);
    return { expiry: expiry || null };
  }, { boxes: true }),
  separate_delivery: data.separate_delivery ? { reason: readText(data.separate_delivery.reason, 500, 'The reason') } : null,
});

/** A label that cannot come in (again): refused `live`, else an admin looks at it (the review returned). */
function usedLabel(line, live) {
  const { status, received_at, location_name, pieces } = line.label;
  const away = status === 'in_transit';
  if (live && status === 'void') throw labelError(line, 'LABEL_VOID', 'This label was cancelled.');
  if (live && away) throw onItsWay(line);
  if (live) {
    throw labelError(line, 'LABEL_USED', location_name ? `This box was already received on ${showDate(manilaToday(received_at))} at ${location_name}.`
      : 'This box is on the list twice.', { received_at, location_name });
  }
  return { kind: 'label_used', product_id: line.product_id, label_id: line.label.id, quantity: away ? null : pieces, details: { label_code: line.label_code, received_at, location_name, status } };
}

/** These products are on their way to this site: is this that transfer, or did it really come on its own? */
function askAbout({ items, separate_delivery }, coming, stock) {
  if (separate_delivery?.reason) return;
  if (separate_delivery) throw new HttpError(400, 'Say where this delivery came from.', { code: 'REASON_REQUIRED' });
  const { item, product_id } = items.find((line) => coming.some((t) => t.product_id === line.product_id));
  const transfers = coming.filter((t) => t.product_id === product_id).map(({ id, from, sent_at }) => ({ id, from, sent_at }));
  throw new HttpError(409, `${stock.get(product_id).name} is on its way from ${transfers[0].from.name}. Receive that transfer?`,
    { code: 'TRANSFER_ON_WAY', item, product_id, transfers });
}

async function apply(client, { user, record, mode, now }) {
  const { items } = record.data;
  const live = mode === 'live';
  const today = manilaToday(live ? now : record.made_at);
  const stock = await openStock(client, record.location_id, items);
  const coming = await transferModel.comingTo(client, record.location_id, [...stock.keys()], record.made_at);
  if (live && coming.length) askAbout(record.data, coming, stock);
  await openLabels(client, items);
  const reviews = await readCodes(client, items, stock, live);

  for (const line of items) {
    const { label } = line;
    if (label && label.status !== 'printed') {
      reviews.push(usedLabel(line, live));
      continue; // nothing comes in
    }
    if (label) {
      Object.assign(line, { quantity: label.pieces, lot: label.lot || line.lot, expiry: label.expiry || line.expiry });
      Object.assign(label, { status: 'in_stock', received_at: record.made_at });
    }
    const { product_id, expiry, quantity, item } = line;
    const product = stock.get(product_id);
    const no = (code, message, extra) => new HttpError(409, message, { code, item, product_id, ...extra });
    product.taken += quantity;
    if (!expiry && product.track_expiry) throw no('EXPIRY_REQUIRED', `Enter the expiry date of ${product.name}.`);
    if (!expiry) continue; // not tracked: the pieces are in no lot

    const expired = expiry < today;
    if (expired && live) throw no('EXPIRED_LOT', `${product.name}: ${showDate(expiry)} is in the past. Check the date.`, { lot: line.lot, expiry });

    const name = line.lot || `EXP ${expiry}`;
    let saved;
    line.lot_used = await lotFor(client, product, record.location_id, { name, expiry, item }, (lot, err) => {
      if (live) throw err;
      saved = lot;
    });
    if (saved) {
      reviews.push({ kind: 'lot_changed', product_id, quantity, details: { asked_lot: name, saved_lot: line.lot_used.lot, expiry, saved_expiry: saved.expiry } });
    }
    if (expired) {
      reviews.push({ kind: 'expired_lot', product_id, batch_id: line.lot_used.id, quantity, details: { lots: [{ lot: line.lot_used.lot, expiry, quantity }] } });
    }
  }

  const lines = items.filter((line) => line.quantity)
    .map(({ product_id, quantity, lot_used, label }) => ({ product_id, batch_id: lot_used?.id ?? null, label_id: label?.id ?? null, quantity, short: 0 }));
  const order = lines.length ? await saveOrder(client, 'IN', { user, record, mode, stock, lines }) : null;
  if (order) {
    await labelModel.receive(client, lines.filter((line) => line.label_id).map(({ label_id: id, batch_id }) => ({ id, batch_id })), record.location_id, record.made_at);
    await restockModel.receive(client, order.id, record.location_id, record.made_at, lines);
  }
  const expected = items.filter((line) => line.quantity && coming.some((t) => t.product_id === line.product_id));
  if (expected.length) {
    const transfers = new Map(coming.filter((t) => expected.some((line) => line.product_id === t.product_id)).map(({ product_id, ...t }) => [t.id, t]));
    reviews.push({ kind: 'separate_delivery', note: record.data.separate_delivery?.reason, details: {
      transfers: [...transfers.values()],
      items: expected.map(({ product_id, quantity }) => ({ product_id, name: stock.get(product_id).name, quantity })),
    } });
  }
  return {
    order,
    log: 'CREATE_IN_ORDER',
    reviews,
    result: { id: order?.id ?? null, items: items.map(({ product_id, quantity, lot_used }) => {
      const { name, on_hand, taken } = stock.get(product_id);
      return { product_id, name, quantity, short: 0, lots: quantity ? [{ lot: lot_used?.lot ?? null, expiry: lot_used?.expiry ?? null, quantity }] : [], on_hand: on_hand + taken };
    }) },
  };
}

module.exports = { capability: 'stock.move', validate, apply };
