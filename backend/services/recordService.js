// Undo: who may, and what goes with it. The pieces themselves: ./putBack.
const recordModel = require('../models/recordModel');
const labelModel = require('../models/labelModel');
const restockModel = require('../models/restockModel');
const activityLogModel = require('../models/activityLogModel');
const productModel = require('../models/productModel');
const countModel = require('../models/countModel');
const notificationService = require('./notificationService');
const countService = require('./countService');
const { putBack, used } = require('./putBack');
const { can, everySite } = require('../src/utils/capabilities');
const { toId } = require('../src/utils/ids');
const { seesSite } = require('../src/utils/locationScope');
const { withTransaction, HttpError } = require('../src/utils/transaction');

const OWN_FOR = 5 * 60_000; // how long people can undo what they made themselves

const recent = (record) => Date.now() - record.made_at <= OWN_FOR;
// An admin decided it, or the count whose correction it is.
const approved = (record) => record.decided || record.items.some((item) => item.status === 'approved');

/** Throws unless `user` may undo this record now. */
function check(user, record) {
  if (record.kind === 'transfer') throw new HttpError(409, 'A transfer cannot be undone here.', { code: 'CANNOT_UNDO' });
  if (record.status === 'undone') throw new HttpError(409, 'This was already undone.', { code: 'ALREADY_UNDONE' });
  const anyones = can(user.role, 'records.undo');
  if (!anyones && !(can(user.role, 'records.undo.own') && record.by_id === user.id)) {
    throw new HttpError(403, 'Only the person who made this, or an admin, can undo it.', { code: 'NOT_YOURS' });
  }
  if (!anyones && !recent(record)) throw new HttpError(403, 'You can undo for 5 minutes. Ask an admin.', { code: 'UNDO_TOO_LATE' });
  if (record.status === 'closed') throw new HttpError(409, 'An admin already closed this count: it changed nothing.', { code: 'ALREADY_DECIDED' });
  if (record.status === 'refused') throw new HttpError(409, 'An admin refused this one: nothing left the stock.', { code: 'ALREADY_DECIDED' });
  if (!anyones && approved(record)) throw new HttpError(409, 'An admin already approved this one. Ask an admin to undo it.', { code: 'ALREADY_DECIDED' });
}

/** What people of the receiving site may know of a transfer before they counted it: which products, never how many. */
const withoutNumbers = (items) => [...new Map(items.map((i) => [i.product_id, { ...i, quantity: null, lot: null, expiry: null, label_code: null }])).values()];

/** Lines (recordModel, orderModel, transferModel) as `user` may read them: without the numbers of one that took all there was (countModel.tookAll). */
const readable = (user, locationId, lines) => lines.map(({ too_many, ...line }) => (
  too_many && !everySite(user) && seesSite(user, locationId) ? countModel.told('line', { ...line, too_many }) : line));

/** On a shared device nobody is known yet: what any of its people could do. */
function mayUndo(user, record) {
  try {
    check(user.id ? user : { ...user, id: record.by_id }, record);
    return true;
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return false;
  }
}

/** A record as the API shows it. */
function show(user, { source, row_id, uncounted, decided, ...record }) {
  if (uncounted && !seesSite(user, record.location_id)) Object.assign(record, { items: withoutNumbers(record.items), not_saved: [] });
  const lines = (items) => readable(user, record.location_id, items);
  Object.assign(record, { items: lines(record.items), saved_later: record.saved_later.map((later) => ({ ...later, items: lines(later.items) })) });
  return { ...record, can_undo: mayUndo(user, { ...record, decided }) };
}

/**
 * Undoes a record inside the caller's transaction. `why` may be null for who moves stock. Returns { record, back, counts }: `back` has the
 * names of deleted products that are in Products again, as they have pieces now, `counts` those that say something else now
 * (countService.around).
 */
async function undoIn(client, user, kind, id, why) {
  const read = async () => {
    const found = await recordModel.get(kind, id, client);
    if (found && seesSite(user, found.location_id, found.to_location_id)) return found;
    // A count is a record of its own only while it changed nothing.
    const count = kind === 'count' && toId(id) && await countModel.get(client, id);
    if (count && seesSite(user, count.location_id)) throw new HttpError(409, 'This count does not wait any more. Look at it in Counts.', { code: 'ALREADY_DECIDED' });
    throw new HttpError(404, 'Record not found.');
  };
  const found = await read();
  await recordModel.lock(client, found);
  check(user, await read()); // as it is now that nobody else can change it
  if (!why && !can(user.role, 'stock.move')) throw new HttpError(400, 'Say why you undo this.', { code: 'REASON_REQUIRED' });
  const moves = await recordModel.movesOf(client, found);
  const boxes = await recordModel.boxesOf(client, found);
  const ids = [...new Set(found.items.map((item) => item.product_id))]; // also of a write-off that still waits: a count can have left those pieces out
  await productModel.lockIfDeleted(client, ids);
  const { counts } = await countService.around(client, { user, location_id: found.location_id, ids, made_at: found.made_at }, async () => {
    await recordModel.markUndone(client, found, user.id, why);
    await countModel.markUndone(client, found, !can(user.role, 'reviews.decide'));
    await putBack(client, found, moves);
    if (kind === 'stock_in') await restockModel.giveBack(client, found.row_id);
    if (boxes.length && kind !== 'stock_in') await labelModel.putBack(client, boxes, found.location_id);
    else if (boxes.length && !await labelModel.sendBack(client, boxes.map((box) => box.id), found.location_id)) throw used();
    if (kind === 'stock_in') for (const id of ids) await labelModel.unmark(client, id, found.location_id);
  });
  const back = await productModel.bringBack(client, moves, found.location_id, user.id);
  await activityLogModel.insertLog(client, {
    user_id: user.id, action: 'UNDO_RECORD', entity_type: found.source, entity_id: found.row_id, location_id: found.location_id,
    details: JSON.stringify({ kind, reference_no: found.reference_no, reason: why }),
  });
  return { record: await recordModel.get(kind, id, client), back, counts };
}

/** Undoes a record and returns it, with `back` and `counts` (undoIn). */
async function undo(user, kind, id, reason) {
  if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 500)) {
    throw new HttpError(400, 'The reason can have at most 500 characters.', { code: 'INVALID_REASON' });
  }
  const { record, back, counts } = await withTransaction((client) => undoIn(client, user, kind, id, reason?.trim() || null), { again: true });
  notificationService.requestScan();
  return { ...show(user, record), ...(back.length && { back }), counts: await countModel.hide(user, counts, ['counted', 'expected', 'difference', 'taken_back']) };
}

module.exports = { readable, mayUndo, show, undo, undoIn };
