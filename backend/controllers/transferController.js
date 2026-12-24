const transferModel = require('../models/transferModel');
const transferService = require('../services/transferService');
const { empty, isDate, optional, requireId } = require('../src/utils/input');
const { toId } = require('../src/utils/ids');
const { scopeLocation } = require('../src/utils/locationScope');

/** GET /api/transfers?location_id=&status=requested,in_transit&from=&to=&page=&limit= */
exports.list = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  const statuses = empty(req.query.status) ? null : String(req.query.status).split(',');
  if (statuses?.some((status) => !transferModel.STATUSES.includes(status))) {
    return res.status(400).json({ success: false, message: 'Choose a status from the list.' });
  }
  const page = toId(req.query.page) || 1;
  const limit = Math.min(toId(req.query.limit) || 50, 200);
  const [from, to] = [optional(req.query.from, isDate, 'Choose a real start date.'), optional(req.query.to, isDate, 'Choose a real end date.')];
  const { total, data } = await transferService.list(req.user, { locationId: scope.locationId, statuses, from, to }, { limit, offset: (page - 1) * limit });
  return res.json({ success: true, total, page, limit, data });
};

/** GET /api/transfers/count?location_id=: how many wait for this person. */
exports.count = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  return res.json({ success: true, data: { to_do: await transferService.toDo(req.user, scope.locationId) } });
};

/** GET /api/transfers/:id */
exports.get = async (req, res) => res.json({ success: true, data: await transferService.get(req.user, requireId(req.params.id, 'transfer')) });

/** GET /api/transfers/:id/sent: the same with the number sent, before the count. */
exports.sent = async (req, res) => res.json({ success: true, data: await transferService.get(req.user, requireId(req.params.id, 'transfer'), true) });

/** POST /api/transfers/request { from_location_id, to_location_id?, note?, items: [{ product_id, quantity }], who? } */
exports.request = async (req, res) => {
  const scope = scopeLocation(req, res, req.body.to_location_id);
  if (!scope) return undefined;
  return res.status(201).json({ success: true, data: await transferService.request(req.user, req.body, scope.locationId) });
};

/** POST /api/transfers/:id/<step>: `step` is a function of transferService. */
exports.step = (step) => async (req, res) => res.json({ success: true, data: await transferService[step](req.user, requireId(req.params.id, 'transfer'), req.body) });
