const { HttpError } = require('../../src/utils/transaction');
const { isDate } = require('../../src/utils/input');
const labelModel = require('../../models/labelModel');
const restockModel = require('../../models/restockModel');
const { manilaToday } = require('../askTime');
const { invalid, readItems, openStock, openLabels, labelError, readCodes, lotsNamed, saveOrder, showDate } = require('./stock');

const validate = (data) => ({
  items: readItems(data, ({ expiry = null }, item) => {
    if (expiry !== null && expiry !== '' && !isDate(expiry)) throw invalid('Enter a real expiry date.', item);
    return { expiry: expiry || null };
  }, { boxes: true }),
});

/** A label that cannot come in (again): refused `live`, else an admin looks at it (the review returned). */
function usedLabel(line, live) {
  const { status, received_at, location_name, pieces } = line.label;
  if (live && status === 'void') throw labelError(line, 'LABEL_VOID', 'This label was cancelled.');
  if (live) {
    throw labelError(line, 'LABEL_USED', location_name ? `This box was already received on ${showDate(manilaToday(received_at))} at ${location_name}.`
      : 'This box is on the list twice.', { received_at, location_name });
  }
  return { kind: 'label_used', product_id: line.product_id, label_id: line.label.id, quantity: pieces, details: { label_code: line.label_code, received_at, location_name, status } };
}

/** The lot of this name and date, else an empty one of that name, which takes the date, else one with another date. */
async function findLot(client, product, name, expiry) {
  const same = lotsNamed(product, name);
  const found = same.find((l) => l.expiry === expiry) || same.find((l) => !l.quantity) || same[0];
  if (found && !found.quantity && found.expiry !== expiry) {
    await client.query('UPDATE invex.product_batches SET expiry_date = $2 WHERE id = $1', [found.id, expiry]);
    found.expiry = expiry;
  }
  return found;
}

/** The new lot, empty; saveOrder puts the pieces in. A deleted lot of that name starts again. */
async function addLot(client, product, locationId, lot, expiry) {
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, 0)
     ON CONFLICT (product_id, location_id, batch_no) DO UPDATE
       SET expiry_date = EXCLUDED.expiry_date, quantity = 0, is_deleted = FALSE, deleted_at = NULL
     WHERE product_batches.is_deleted
     RETURNING id`, [product.id, locationId, lot, expiry]);
  const added = { id, lot, expiry, quantity: 0 };
  product.lots.push(added);
  return added;
}

async function apply(client, { user, record, mode, now }) {
  const { items } = record.data;
  const live = mode === 'live';
  const today = manilaToday(live ? now : record.made_at);
  const stock = await openStock(client, record.location_id, items, mode);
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

    let name = line.lot || `EXP ${expiry}`;
    let lot = await findLot(client, product, name, expiry);
    if (lot && lot.expiry !== expiry) {
      const differs = no('LOT_DATE_DIFFERS', `Lot ${lot.lot} of ${product.name} is saved here with ${showDate(lot.expiry)}. Check the date and the lot.`,
        { lot: lot.lot, expiry: lot.expiry });
      if (live) throw differs;
      const details = { asked_lot: name, saved_lot: `${name.slice(0, 37).toWellFormed()} (${expiry})`, expiry, saved_expiry: lot.expiry };
      name = details.saved_lot;
      lot = await findLot(client, product, name, expiry);
      if (lot && lot.expiry !== expiry) throw differs;
      reviews.push({ kind: 'lot_changed', product_id, quantity, details });
    }
    line.lot_used = lot || await addLot(client, product, record.location_id, name, expiry);
    line.lot_used.quantity += quantity;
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

module.exports = { capability: 'stock.move', validate, apply, isDate };
