const recordModel = require('../models/recordModel');
const recordService = require('../services/recordService');
const { toId } = require('../src/utils/ids');
const { empty, isDate, optionalId } = require('../src/utils/input');
const { scopeLocation } = require('../src/utils/locationScope');
const { HttpError } = require('../src/utils/transaction');

/** A filter that may be left out: null then. */
const optional = (value, ok, message) => {
  if (empty(value)) return null;
  if (!ok(value)) throw new HttpError(400, message);
  return value;
};

/** GET /api/records?location_id=&kind=&user_id=&from=&to=&page=&limit= */
exports.list = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  const filter = {
    locationId: scope.locationId,
    kind: optional(req.query.kind, (kind) => recordModel.KINDS.includes(kind), 'Choose a kind of record from the list.'),
    userId: optionalId(req.query.user_id, 'person'),
    from: optional(req.query.from, isDate, 'Choose a real start date.'),
    to: optional(req.query.to, isDate, 'Choose a real end date.'),
  };
  const page = toId(req.query.page) || 1;
  const limit = Math.min(toId(req.query.limit) || 50, 200);
  const { total, data } = await recordModel.list(filter, { limit, offset: (page - 1) * limit });
  return res.json({ success: true, total, page, limit, data: data.map((record) => recordService.show(req.user, record)) });
};

/** POST /api/records/:kind/:id/undo { reason?, who? } */
exports.undo = async (req, res) => {
  const { kind, id } = req.params;
  return res.json({ success: true, data: await recordService.undo(req.user, kind, id, req.body.reason) });
};
