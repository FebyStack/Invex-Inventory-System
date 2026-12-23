const reviewModel = require('../models/reviewModel');
const syncService = require('../services/syncService');
const { everySite } = require('../src/utils/capabilities');
const { toId, siteId } = require('../src/utils/ids');
const { packSize } = require('../src/utils/productInput');

/** People of one site see only what they made themselves; a shared device shows everything of its site. */
const visible = (user) => (user.device ? { locationId: user.location_id } : everySite(user) ? {} : { userId: user.id });

/** GET /api/reviews?status=&location_id=&kind=&limit=&offset= */
exports.list = async (req, res) => {
  const { status, kind, limit, offset, location_id } = req.query;
  const filter = { locationId: siteId(location_id), ...visible(req.user), status: status || null, kind: kind || null };
  const { total, data } = await reviewModel.list(filter, { limit: Math.min(toId(limit) || 50, 200), offset: toId(offset) || 0 });
  return res.json({ success: true, total, data });
};

/** GET /api/reviews/count: how many wait. */
exports.count = async (req, res) =>
  res.json({ success: true, data: { waiting: await reviewModel.count({ ...visible(req.user), status: 'waiting' }) } });

/** POST /api/reviews/:id/decide { action, note?, pack_size?, who? } */
exports.decide = async (req, res) => {
  const { action, note, pack_size } = req.body;
  const id = toId(req.params.id);
  if (!id) return res.status(404).json({ success: false, message: 'Review not found.' });
  if (note != null && (typeof note !== 'string' || note.length > 500)) {
    return res.status(400).json({ success: false, code: 'INVALID_NOTE', message: 'The note can have at most 500 characters.' });
  }
  const result = await syncService.decide(id, { action, note: note?.trim() || null, pack_size: pack_size == null ? undefined : packSize(pack_size) }, req.user);
  return res.json({ success: true, data: await reviewModel.get(id), ...(result && { result }) });
};
