const countModel = require('../models/countModel');
const recordService = require('../services/recordService');
const { undoOf } = require('../services/countService');
const { toId } = require('../src/utils/ids');
const { isDate, optional, optionalId } = require('../src/utils/input');
const { scopeLocation } = require('../src/utils/locationScope');
const { HttpError } = require('../src/utils/transaction');

const STATUSES = ['matched', 'corrected', 'waiting', 'approved', 'refused', 'closed', 'undone'];

/** GET /api/counts/today?location_id= : which products, never how many there should be. */
exports.today = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  if (!scope.locationId) throw new HttpError(400, 'Choose a site.', { code: 'INVALID_SITE' });
  const { day, items } = await countModel.today(scope.locationId);
  return res.json({ success: true, data: { day, total: items.length, done: items.filter((item) => item.done).length, items } });
};

/** How `user` can undo this count now, or null. */
const undoFor = (user, count) => (['corrected', 'approved', 'waiting'].includes(count.status)
  && recordService.mayUndo(user, { kind: 'correction', status: 'saved', by_id: count.by_id, decided: count.decided, made_at: count.made_at, items: [] }) ? undoOf(count) : null);

/** GET /api/counts?location_id=&product_id=&status=&from=&to=&page=&limit= */
exports.list = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  const filter = {
    locationId: scope.locationId,
    productId: optionalId(req.query.product_id, 'product'),
    status: optional(req.query.status, (status) => STATUSES.includes(status), 'Choose a result from the list.'),
    from: optional(req.query.from, isDate, 'Choose a real start date.'),
    to: optional(req.query.to, isDate, 'Choose a real end date.'),
  };
  const page = toId(req.query.page) || 1;
  const limit = Math.min(toId(req.query.limit) || 50, 200);
  const { total, data: rows } = await countModel.list(filter, { limit, offset: (page - 1) * limit });
  const data = await countModel.hide(req.user, rows, ['counted', 'expected', 'difference', 'reported']); // what is to be counted again today
  return res.json({ success: true, total, page, limit, data: data.map(({ order_id, adjustment_id, by_id, decided, ...count }) =>
    ({ ...count, undo: undoFor(req.user, { ...count, order_id, adjustment_id, by_id, decided }) })) });
};
