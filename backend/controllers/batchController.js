const batchModel = require('../models/batchModel');
const countModel = require('../models/countModel');
const activityLogModel = require('../models/activityLogModel');
const labelModel = require('../models/labelModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { requireId, isDate, isRealDay, wholeNumber, checkText } = require('../src/utils/input');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const { openStock, showDate } = require('../services/records/stock');
const notificationService = require('../services/notificationService');

/**
 * GET /api/batches
 */
exports.getAllBatches = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const batches = await batchModel.getAllBatches(scope.locationId);
    return res.json({ success: true, data: await countModel.hide(req.user, batches, ['quantity']) });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/batches/expiring
 * Must be declared BEFORE /:id so it doesn't match as an ID.
 */
exports.getExpiringBatches = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const days = parseInt(req.query.days, 10) || 30;
    const expiring = await batchModel.getExpiringBatches(days, scope.locationId);
    return res.json({ success: true, data: await countModel.hide(req.user, expiring, ['quantity']) });
  } catch (error) {
    return next(error);
  }
};

/** GET /api/batches/expired?location_id= : expired lots that still have pieces. `left` of them nobody reported yet. */
exports.getExpiredBatches = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  return res.json({ success: true, data: await countModel.hide(req.user, await batchModel.getExpiredBatches(scope.locationId), ['quantity', 'reported', 'left']) });
};

/**
 * GET /api/batches/:id
 */
exports.getBatchById = async (req, res, next) => {
  try {
    const batch = await batchModel.getBatchById(requireId(req.params.id, 'lot'));
    if (!batch || !seesSite(req.user, batch.location_id)) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }
    const [data] = await countModel.hide(req.user, [batch], ['quantity']);
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
};

/** A lot's name without the date that tells it apart from another of that name (stockIn.datedName). */
const bareName = ({ lot, expiry }) => {
  const date = ` (${expiry ?? 'no date'})`;
  return lot.endsWith(date) ? lot.slice(0, -date.length) : lot;
};

/** What a lot is called with another date: a name that is made of the date follows it. */
const nameWith = (lot, expiry) => {
  if (lot.lot === 'No date' || lot.lot === `EXP ${lot.expiry}`) return `EXP ${expiry}`;
  return bareName(lot) === lot.lot ? lot.lot : `${bareName(lot)} (${expiry})`;
};

/**
 * PUT /api/batches/:id/expiry
 * { expiry_date, reason, quantity?, old_expiry_date? }: the only way a lot is changed by hand. What it was is kept in the activity log.
 * `quantity`: how many pieces of a lot without a date have this one; the rest keeps waiting. `old_expiry_date`: the date that was on the
 * screen, so that nobody overwrites a date they have not seen. Answers the lot with the date, and in `old_labels` the ids of the labels
 * of its boxes that were printed before.
 */
exports.changeExpiry = async (req, res) => {
  const id = requireId(req.params.id, 'lot');
  const { expiry_date: expiry, old_expiry_date: seen, quantity: some } = req.body;
  if (!isDate(expiry)) throw new HttpError(400, 'Enter a real expiry date.');
  if (seen !== undefined && seen !== null && !isRealDay(seen)) throw new HttpError(400, 'The old expiry date must be a date, or empty.');
  const quantity = some === undefined || some === null ? null : wholeNumber(some, 'How many have this date', 1);
  checkText(req.body, { reason: 500 });
  const reason = req.body.reason?.trim();
  if (!reason) throw new HttpError(400, 'Say why the date changes.');
  const batch = await batchModel.getBatchById(id);
  if (!batch || !seesSite(req.user, batch.location_id)) throw new HttpError(404, 'Lot not found.');
  const { product_id, location_id, product_name } = batch;

  const done = await withTransaction(async (client) => {
    const lots = (await openStock(client, location_id, [{ product_id }])).get(product_id).lots.filter((l) => l.id);
    const lot = lots.find((l) => l.id === id);
    if (!lot) throw new HttpError(404, 'Lot not found.');
    if (seen !== undefined && seen !== lot.expiry) {
      throw new HttpError(409, `Somebody changed the date of this lot meanwhile: it is ${showDate(lot.expiry)} now. Nothing was changed. Look at the box, and save again only if that is wrong.`,
        { code: 'DATE_CHANGED' });
    }
    if (lot.expiry === expiry) throw new HttpError(409, `Lot ${lot.lot} has that date already.`);
    const all = quantity === null || quantity === lot.quantity;
    if (!all && lot.expiry) throw new HttpError(400, `Lot ${lot.lot} has a date: it changes for all its pieces. Leave out how many.`);
    if (!all && quantity > lot.quantity) {
      throw new HttpError(409, `Only ${lot.quantity} pieces are in lot ${lot.lot} now. Count the ones with this date, then save again.`, { code: 'NOT_ENOUGH', left: lot.quantity });
    }
    const boxes = await labelModel.inLot(client, id);
    const loose = lot.quantity - boxes.reduce((sum, box) => sum + box.pieces_left, 0);
    if (!all && quantity > loose) {
      throw new HttpError(409, `${loose > 0 ? `Only ${loose}` : 'None'} of these pieces are in a box without a label. If a box with a label has this date, void its label on the page of the product, save the date here, then print a new label for it.`,
        { code: 'IN_LABELLED_BOX', left: Math.max(0, loose) });
    }

    const name = nameWith(lot, expiry);
    const same = (a, b) => a.toLowerCase() === b.toLowerCase();
    const other = lots.find((l) => l !== lot && ((l.expiry === expiry && same(bareName(l), bareName({ lot: name, expiry }))) || (name !== lot.lot && same(l.lot, name))));
    if (other && lot.expiry) {
      throw new HttpError(409, `Lot ${other.lot} is already here with ${showDate(other.expiry)}. To make them one lot, take these pieces out with Stock out, then record them as Stock in with that lot.`,
        { code: 'LOT_EXISTS' });
    }
    const to = { id, product_id, location_id, batch_no: name, expiry_date: expiry };
    let saved = id;
    if (!all || (other && lot.quantity)) saved = await batchModel.movePieces(client, { ...to, quantity: quantity ?? lot.quantity, all });
    else if (other) throw new HttpError(409, `Lot ${lot.lot} is empty. There is nothing to give a date.`);
    else await batchModel.changeExpiry(client, to);
    await activityLogModel.insertLog(client, {
      user_id: req.user.id, action: 'CHANGE_LOT_DATE', entity_type: 'product_batches', entity_id: id, location_id,
      details: { product_name, batch_no: lot.lot, old_date: lot.expiry, new_date: expiry, reason, ...(!all && { quantity }) },
    });
    return { id: saved, old_labels: all ? boxes.map((box) => box.id) : [] };
  });
  notificationService.requestScan();
  return res.json({ success: true, data: { ...await batchModel.getBatchById(done.id), old_labels: done.old_labels } });
};
