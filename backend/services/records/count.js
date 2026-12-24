const { HttpError } = require('../../src/utils/transaction');
const { toId } = require('../../src/utils/ids');
const { MAX_INT } = require('../../src/utils/input');
const countModel = require('../../models/countModel');
const transferModel = require('../../models/transferModel');
const countService = require('../countService');
const { number, flag, itemList } = require('./fields');
const { invalid, readItems, openStock, openLabels, readCodes } = require('./stock');

/** Each product once, with how many there are: 0 is a number too. */
function validate(data) {
  const list = Array.isArray(data?.items) ? data.items.map((raw) => ({ ...raw, quantity: 1, lot: null, pack_size: null })) : [];
  const seen = new Set();
  return { items: readItems({ items: list }, ({ product_id, counted, as_used, of_transfer }, item) => {
    if (!Number.isInteger(counted) || counted < 0 || counted > MAX_INT) throw invalid(`Enter how many you counted: a whole number from 0 to ${MAX_INT.toLocaleString('en-US')}.`, item);
    if (typeof (as_used ?? false) !== 'boolean') throw invalid('Whether the pieces were used must be true or false.', item);
    if (typeof (of_transfer ?? false) !== 'boolean') throw invalid('Whether the extra pieces are those of a transfer must be true or false.', item);
    if (seen.has(toId(product_id))) throw invalid('This product is on the list twice.', item);
    seen.add(toId(product_id));
    return { counted, as_used: as_used ?? false, of_transfer };
  }) };
}

/** More was found than expected, and pieces of these transfers may be on the shelf already: an admin who counts says whether it is those. */
const askAbout = (name, item, product_id, transfers) => new HttpError(409,
  `You counted more of ${name} than Invex expected, and a transfer from ${transfers[0].from.name} to ${transfers[0].to.name} is still open. Are the extra pieces those of the transfer?`,
  { code: 'TRANSFER_ON_WAY', item, product_id, transfers: transfers.map(({ pieces, ...t }) => t) });

async function apply(client, { user, record, mode, approver, made_as }) {
  const { location_id, made_at, data: { items } } = record;
  const live = mode === 'live';
  const stock = await openStock(client, location_id, items, mode);
  await openLabels(client, items);
  const reviews = await readCodes(client, items.map((line) => Object.assign(line, { quantity: line.counted || null })), stock, live, user);
  const results = [];
  for (const { product_id, counted, as_used, of_transfer, item } of items) {
    const { name, on_hand } = stock.get(product_id);
    if (await countModel.waits(client, product_id, location_id)) {
      throw new HttpError(409, `A count of ${name} waits for an admin already.`, { code: 'COUNT_WAITING', item, product_id });
    }
    const had = await countModel.stockAt(client, { product_id, location_id }, live ? 'infinity' : made_at);
    let count = await countModel.insert(client, {
      ...had, product_id, location_id, made_at, counted, as_used, submission_id: record.id, counted_by: user.id, device_id: user.device?.id });
    const { id, expected, difference } = count;
    const { small, week } = await countService.addUp(client, count);
    const own = approver && user.id === approver && !made_as; // `made_as`: they only handed it in for somebody Invex does not know
    const twice = own ? [] : await countModel.takenBack(client, product_id, location_id);
    if (own) await countModel.seen(client, product_id, location_id);
    const transfers = difference > 0 ? await transferModel.openAt(client, { product_id, location_id, made_at: live ? 'infinity' : made_at }) : [];
    if (transfers.length && own && live && typeof of_transfer !== 'boolean') throw askAbout(name, item, product_id, transfers);
    const answered = own && typeof of_transfer === 'boolean';
    // An admin who counts is the one who would look at it. Who applies the count of somebody else has not counted.
    if (transfers.length && answered && of_transfer) {
      count = await countModel.update(client, id, { status: 'closed' }); // the transfer puts them in the stock
    } else if (difference && (!transfers.length || answered) && on_hand + difference >= 0 && (small || own)) {
      count = await countService.correct(client, count, user, { mode, status: 'corrected' });
    } else if (difference) {
      count = await countModel.update(client, id, { status: 'waiting' });
      reviews.push({ kind: 'count_difference', product_id, quantity: Math.abs(difference), details: { count_id: id, counted, expected, difference, reported: count.stock - expected, as_used, week, transfers, ...(twice.length && { twice }) } });
    }
    if (twice.length && count.status !== 'waiting') reviews.push(countService.countedTwice(count, twice));
    await countModel.doTask(client, count);
    // A step of a transfer that was made after this count got here before it.
    if (!live) for (const { at, site, pieces, ...t } of await transferModel.broughtAfter(client, count, made_at)) await countModel.askAgain(client, t, { site, parts: [{ product_id, pieces }], at, sites: [location_id] });
    await countModel.answerShort(client, live ? { ...count, made_at: 'infinity' } : count);
    results.push({
      product_id, name, count_id: id, counted, expected, difference, reported: count.stock - expected, as_used, status: count.status,
      on_hand: count.status === 'corrected' ? on_hand + difference : on_hand, undo: countService.undoOf(count),
    });
  }
  const undos = results.map((line) => line.undo).filter(Boolean);
  return { order: null, log: 'COUNT', reviews, result: { id: record.id, items: results, undo: undos.length === 1 ? undos[0] : null } };
}

const fields = { items: itemList({ counted: number, as_used: flag }) };

module.exports = { capability: 'stock.count', fields, validate, apply };
