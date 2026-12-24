const reviewModel = require('../models/reviewModel');
const countModel = require('../models/countModel');
const { tellForgotten } = require('../services/countService');
const syncService = require('../services/syncService');
const { everySite } = require('../src/utils/capabilities');
const { toId, siteId } = require('../src/utils/ids');
const { packSize } = require('../src/utils/productInput');
const { isDate } = require('../src/utils/input');

/** People of one site see only what they made themselves; a shared device shows everything of its site. */
const visible = (user) => (user.device ? { locationId: user.location_id } : everySite(user) ? { all: true } : { userId: user.id });

/** GET /api/reviews?status=&location_id=&kind=&user_id=&device_id=&limit=&offset= */
exports.list = async (req, res) => {
  const { status, kind, limit, offset, location_id, user_id, device_id } = req.query;
  const filter = { locationId: siteId(location_id), userId: toId(user_id), deviceId: toId(device_id), ...visible(req.user), status: status || null, kind: kind || null };
  if (filter.all) await tellForgotten();
  const { total, data } = await reviewModel.list(filter, { limit: Math.min(toId(limit) || 50, 200), offset: toId(offset) || 0 });
  const closed = await countModel.hidden(req.user);
  // What the counts of others add up to, and that somebody counted twice, is for admins.
  if (!everySite(req.user)) data.forEach(({ details }) => { delete details?.week; delete details?.twice; if (details?.count_id) delete details.transfers; });
  // "Person not confirmed" is about a whole record: only its items name products.
  const shown = (review) => (review.kind === 'person' && review.details.items
    ? { ...review, details: { ...review.details, items: countModel.blank(review.details.items, closed, ['quantity']) } } : review);
  return res.json({ success: true, total, data: data.map((review) => (closed.has(review.product_id) ? countModel.told('review', review) : shown(review))) });
};

/** GET /api/reviews/count: how many wait. */
exports.count = async (req, res) => {
  const filter = visible(req.user);
  if (filter.all) await tellForgotten();
  return res.json({ success: true, data: { waiting: await reviewModel.count({ ...filter, status: 'waiting' }) } });
};

const badNote = (note, res) => note != null && (typeof note !== 'string' || note.length > 500)
  && res.status(400).json({ success: false, code: 'INVALID_NOTE', message: 'The note can have at most 500 characters.' });

/** POST /api/reviews/refuse-held { user_id or device_id, up_to, note }: all held records of one person or device, up to review `up_to`. */
exports.refuseHeld = async (req, res) => {
  const { note } = req.body;
  const [userId, deviceId, upTo] = [toId(req.body.user_id), toId(req.body.device_id), toId(req.body.up_to)];
  if (Boolean(userId) === Boolean(deviceId) || !upTo) {
    return res.status(400).json({ success: false, code: 'INVALID_REQUEST', message: 'Choose one person or one device.' });
  }
  if (badNote(note, res)) return undefined;
  if (!note?.trim()) return res.status(400).json({ success: false, code: 'NOTE_REQUIRED', message: 'Say why these records are not saved.' });
  return res.json({ success: true, data: { refused: await syncService.refuseHeld({ ...visible(req.user), userId, deviceId }, upTo, note.trim(), req.user) } });
};

const isDateFor = (value) => Number.isInteger(value?.item) && value.item >= 0 && isDate(value.expiry);

/**
 * POST /api/reviews/:id/decide { action, note?, override_reason?, pack_size?, items?, again?, who? }. `items`: expiry dates that were missing in
 * a held record, [{ item, expiry }]. `again`: records that may be the same, which this admin saw (services/entered.js). `override_reason`: why one person may send and receive a transfer.
 */
exports.decide = async (req, res) => {
  const { action, note, override_reason, pack_size, items, again } = req.body;
  const id = toId(req.params.id);
  if (!id) return res.status(404).json({ success: false, message: 'Review not found.' });
  if (badNote(note, res) || badNote(override_reason, res)) return undefined;
  if (items != null && !(Array.isArray(items) && items.length <= 100 && items.every(isDateFor))) {
    return res.status(400).json({ success: false, code: 'INVALID_ITEMS', message: 'Enter a real expiry date.' });
  }
  const result = await syncService.decide(id, {
    action, note: note?.trim() || null, override_reason: override_reason?.trim() || null, pack_size: pack_size == null ? undefined : packSize(pack_size), dates: items?.map(({ item, expiry }) => ({ item, expiry })), again,
  }, req.user);
  return res.json({ success: true, data: await reviewModel.get(id), ...(result && { result }) });
};
