const batchModel = require('../models/batchModel');
const activityLogModel = require('../models/activityLogModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { requireId, isDate, checkText } = require('../src/utils/input');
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
    return res.json({ success: true, data: batches });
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
    return res.json({ success: true, data: expiring });
  } catch (error) {
    return next(error);
  }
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
    return res.json({ success: true, data: batch });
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
 * { expiry_date, reason }: the only way a lot is changed by hand. What it was is kept in the activity log.
 */
exports.changeExpiry = async (req, res) => {
  const id = requireId(req.params.id, 'lot');
  const { expiry_date: expiry } = req.body;
  if (!isDate(expiry)) throw new HttpError(400, 'Enter a real expiry date.');
  checkText(req.body, { reason: 500 });
  const reason = req.body.reason?.trim();
  if (!reason) throw new HttpError(400, 'Say why the date changes.');
  const batch = await batchModel.getBatchById(id);
  if (!batch || !seesSite(req.user, batch.location_id)) throw new HttpError(404, 'Lot not found.');
  const { product_id, location_id, product_name } = batch;

  await withTransaction(async (client) => {
    const lots = (await openStock(client, location_id, [{ product_id }])).get(product_id).lots.filter((l) => l.id);
    const lot = lots.find((l) => l.id === id);
    if (!lot) throw new HttpError(404, 'Lot not found.');
    if (lot.expiry === expiry) throw new HttpError(409, `Lot ${lot.lot} has that date already.`);
    const name = nameWith(lot, expiry);
    const same = (a, b) => a.toLowerCase() === b.toLowerCase();
    const other = lots.find((l) => l !== lot && ((l.expiry === expiry && same(bareName(l), bareName({ lot: name, expiry }))) || (name !== lot.lot && same(l.lot, name))));
    if (other) {
      throw new HttpError(409, `Lot ${other.lot} is already here with ${showDate(other.expiry)}. To make them one lot, take these pieces out with Stock out, then add them to that lot on the Adjustments page.`,
        { code: 'LOT_EXISTS' });
    }
    await batchModel.changeExpiry(client, { id, product_id, location_id, batch_no: name, expiry_date: expiry });
    await activityLogModel.insertLog(client, {
      user_id: req.user.id, action: 'CHANGE_LOT_DATE', entity_type: 'product_batches', entity_id: id, location_id,
      details: { product_name, batch_no: lot.lot, old_date: lot.expiry, new_date: expiry, reason },
    });
  });
  notificationService.requestScan();
  return res.json({ success: true, data: await batchModel.getBatchById(id) });
};
