const restockModel = require('../models/restockModel');
const countModel = require('../models/countModel');
const productModel = require('../models/productModel');
const locationModel = require('../models/locationModel');
const activityLogModel = require('../models/activityLogModel');
const stockModel = require('../src/models/stockModel');
const notificationService = require('../services/notificationService');
const { restockPdf } = require('../services/restockPdf');
const { manilaToday } = require('../services/askTime');
const { scopeLocation } = require('../src/utils/locationScope');
const { siteId, toId } = require('../src/utils/ids');
const { requireId, wholeNumber, isDate } = require('../src/utils/input');
const { readLevel } = require('../src/utils/productInput');
const { withTransaction, HttpError } = require('../src/utils/transaction');

// What a suggestion is made of, in days: low at a week of use, full at three weeks, counted over the last four. A product has to
// be in use at the site for two weeks first.
const SUGGEST = { days: 28, least: 14, low: 7, fill: 21 };

const log = (client, req, action, { id, location_id, ...details }) => activityLogModel.insertLog(client, {
  user_id: req.user.id, action, entity_type: 'restock_orders', entity_id: id, location_id, details: JSON.stringify(details) });

/** The restock list, without the numbers of what `user` has to count first. */
const listFor = async (user, locationId) => {
  const closed = await countModel.hidden(user);
  return (await restockModel.list(locationId)).map((row) => (closed.has(row.product.id) ? { ...row, on_hand: null, expired: null, amount: null } : row));
};

const requireSite = (raw) => {
  const id = siteId(raw);
  if (!id) throw new HttpError(400, 'Choose a site.', { code: 'INVALID_SITE' });
  return id;
};

/** GET /api/restock?location_id= : `data` is the list, `orders` everything still to come, also for items that are not on it. */
exports.list = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  const [data, orders] = await Promise.all([listFor(req.user, scope.locationId), restockModel.openOrders(scope.locationId)]);
  return res.json({ success: true, data, orders });
};

/** GET /api/restock.pdf?location_id= : the same list on paper, one part for each site. */
exports.pdf = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  const now = new Date();
  const pdf = await restockPdf(await listFor(req.user, scope.locationId), now);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="restock-${manilaToday(now)}.pdf"` });
  return res.send(pdf);
};

/** POST /api/restock/ordered { product_id, location_id, quantity, expected_date } */
exports.ordered = async (req, res) => {
  const product_id = requireId(req.body.product_id, 'product');
  const location_id = requireSite(req.body.location_id);
  const quantity = wholeNumber(req.body.quantity, 'How many were ordered', 1);
  const { expected_date } = req.body;
  if (!isDate(expected_date) || expected_date < manilaToday()) throw new HttpError(400, 'Choose when it is expected: today or later.');
  const order = await withTransaction(async (client) => {
    await stockModel.lockStock(client, [product_id], [location_id]); // a second admin waits here
    const now = await restockModel.stateOf(client, product_id, location_id);
    if (!now) throw new HttpError(409, 'This is not on the restock list any more.', { code: 'NOT_ON_LIST' });
    if (now.state === 'ordered') throw new HttpError(409, `Already marked as ordered by ${now.ordered_by}.`, { code: 'ALREADY_ORDERED' });
    const added = await restockModel.add(client, { product_id, location_id, quantity, expected_date, userId: req.user.id });
    await log(client, req, 'RESTOCK_ORDERED', { id: added.id, location_id, product_id, quantity, expected_date });
    return added;
  });
  notificationService.requestScan();
  return res.status(201).json({ success: true, data: order });
};

/** POST /api/restock/orders/:id/cancel : it will not come, or the rest of it will not. */
exports.cancel = async (req, res) => {
  const id = toId(req.params.id);
  const order = await withTransaction(async (client) => {
    const cancelled = id ? await restockModel.cancel(client, id) : undefined;
    if (cancelled === undefined) throw new HttpError(404, 'Order not found.');
    if (!cancelled) throw new HttpError(409, 'This order is closed already.', { code: 'ALREADY_CLOSED' });
    await log(client, req, 'RESTOCK_CANCELLED', { id, location_id: cancelled.location_id, product_id: cancelled.product_id, quantity: cancelled.quantity, received: cancelled.received });
    return cancelled;
  });
  notificationService.requestScan();
  return res.json({ success: true, data: order });
};

/** GET /api/restock/suggestions?location_id= */
exports.suggestions = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  return scope && res.json({ success: true, days: SUGGEST.days, ...await restockModel.suggestions(scope.locationId, manilaToday(), SUGGEST) });
};

/** POST /api/restock/levels { product_id, location_id, low_level, fill_level } */
exports.levels = async (req, res) => {
  const product_id = requireId(req.body.product_id, 'product');
  const location_id = requireSite(req.body.location_id);
  const levels = readLevel(req.body);
  await withTransaction(async (client) => {
    if (!await productModel.lockProduct(client, product_id)) throw new HttpError(404, 'Product not found.');
    if (!await locationModel.allActive(client, [location_id])) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
    await stockModel.setLevels(client, product_id, [{ location_id, ...levels }]);
    await activityLogModel.insertLog(client, { user_id: req.user.id, action: 'UPDATE_LEVELS', entity_type: 'products', entity_id: product_id, location_id,
      details: JSON.stringify(levels) });
  });
  notificationService.requestScan();
  return res.json({ success: true, data: { product_id, location_id, ...levels } });
};
