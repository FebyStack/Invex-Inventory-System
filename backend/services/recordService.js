// Undo: who may, and putting back exactly what a record did to the stock.
const recordModel = require('../models/recordModel');
const labelModel = require('../models/labelModel');
const restockModel = require('../models/restockModel');
const activityLogModel = require('../models/activityLogModel');
const productModel = require('../models/productModel');
const stockModel = require('../src/models/stockModel');
const notificationService = require('./notificationService');
const { can } = require('../src/utils/capabilities');
const { seesSite } = require('../src/utils/locationScope');
const { withTransaction, HttpError } = require('../src/utils/transaction');

const OWN_FOR = 5 * 60_000; // how long people can undo what they made themselves

const recent = (record) => Date.now() - record.made_at <= OWN_FOR;
const approved = (record) => record.items.some((item) => item.status === 'approved');

/** Throws unless `user` may undo this record now. */
function check(user, record) {
  if (record.kind === 'transfer') throw new HttpError(409, 'A transfer cannot be undone here.', { code: 'CANNOT_UNDO' });
  if (record.status === 'undone') throw new HttpError(409, 'This was already undone.', { code: 'ALREADY_UNDONE' });
  const anyones = can(user.role, 'records.undo');
  if (!anyones && !(can(user.role, 'records.undo.own') && record.by_id === user.id)) {
    throw new HttpError(403, 'Only the person who made this, or an admin, can undo it.', { code: 'NOT_YOURS' });
  }
  if (!anyones && !recent(record)) throw new HttpError(403, 'You can undo for 5 minutes. Ask an admin.', { code: 'UNDO_TOO_LATE' });
  if (record.status === 'refused') throw new HttpError(409, 'An admin refused this one: nothing left the stock.', { code: 'ALREADY_DECIDED' });
  if (!anyones && approved(record)) throw new HttpError(409, 'An admin already approved this one. Ask an admin to undo it.', { code: 'ALREADY_DECIDED' });
}

/** What people of the receiving site may know of a transfer before they counted it: which products, never how many. */
const withoutNumbers = (items) => [...new Map(items.map((i) => [i.product_id, { ...i, quantity: null, lot: null, expiry: null, label_code: null }])).values()];

/** A record as the API shows it. On a shared device nobody is known yet: `can_undo` is what any of its people could do. */
function show(user, { source, row_id, uncounted, ...record }) {
  if (uncounted && !seesSite(user, record.location_id)) Object.assign(record, { items: withoutNumbers(record.items), not_saved: [] });
  const asked = user.id ? user : { ...user, id: record.by_id };
  try {
    check(asked, record);
    return { ...record, can_undo: true };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return { ...record, can_undo: false };
  }
}

/** Did a movement of this type bring pieces in? */
const cameIn = (type) => ['IN', 'INCREASE'].includes(type);
const used = () => new HttpError(409, 'Some of it has been used. Count it instead.', { code: 'ALREADY_USED' });

/**
 * Are the pieces that are missing at these places ("lot 5", "none 7", see putBack) only in another lot? Since then (`since`) an admin
 * gave some of the lot a date, which leaves the lot itself without one, or the product began to keep lots.
 */
const movedSince = async (client, places, since) => (await client.query(
  `SELECT bool_and(CASE split_part(place, ' ', 1)
            WHEN 'lot' THEN EXISTS (SELECT 1 FROM invex.activity_logs l JOIN invex.product_batches b ON b.id = l.entity_id AND b.expiry_date IS NULL
              WHERE l.action = 'CHANGE_LOT_DATE' AND l.entity_id = split_part(place, ' ', 2)::int AND l.created_at::timestamptz >= $2)
            WHEN 'none' THEN EXISTS (SELECT 1 FROM invex.products WHERE id = split_part(place, ' ', 2)::int AND track_expiry)
            ELSE FALSE END) AS moved FROM unnest($1::text[]) AS place`, [places, since])).rows[0].moved;

/**
 * Does the opposite of `moves` (recordModel.movesOf) at one site, lot by lot, or refuses all of it: pieces that are used,
 * or reported and waiting to be written off, cannot be taken back. A lot that was deleted meanwhile comes back with only
 * these pieces.
 */
async function putBack(client, { location_id: locationId, at }, moves) {
  if (!moves.length) return;
  const ids = [...new Set(moves.map((move) => move.product_id))];
  const stock = await stockModel.lockStock(client, ids, [locationId]);
  const { rows: lots } = await client.query(
    `SELECT id, product_id, CASE WHEN is_deleted THEN 0 ELSE quantity END AS quantity FROM invex.product_batches
      WHERE product_id = ANY($1::int[]) AND location_id = $2 ORDER BY expiry_date, id FOR UPDATE`, [ids, locationId]);
  const { rows: reported } = await client.query(
    `SELECT product_id, batch_id, quantity FROM invex.stock_reviews
      WHERE kind = 'write_off' AND status = 'waiting' AND location_id = $2 AND product_id = ANY($1::int[])`, [ids, locationId]);

  // Pieces per place: a product at this site, one of its lots, or in none of its lots.
  const counter = () => { const map = new Map(); return { map, add: (key, n) => map.set(key, (map.get(key) ?? 0) + n) }; };
  const free = counter();
  for (const { product_id, quantity } of stock) { free.add(`all ${product_id}`, quantity); free.add(`none ${product_id}`, quantity); }
  for (const { id, product_id, quantity } of lots) { free.add(`lot ${id}`, quantity); free.add(`none ${product_id}`, -quantity); }
  for (const { product_id, batch_id, quantity } of reported) {
    free.add(`all ${product_id}`, -quantity);
    free.add(batch_id ? `lot ${batch_id}` : `none ${product_id}`, -quantity);
  }
  const change = counter();
  for (const { type, product_id, quantity, lots: moved } of moves.filter((move) => move.lots)) {
    const back = cameIn(type) ? -quantity : quantity;
    change.add(`all ${product_id}`, back);
    change.add(`none ${product_id}`, back + moved.reduce((sum, lot) => sum + lot.quantity, 0));
    for (const lot of moved) change.add(`lot ${lot.batch_id}`, -lot.quantity);
  }
  const short = [...change.map].filter(([place, pieces]) => pieces < 0 && (free.map.get(place) ?? 0) + pieces < 0).map(([place]) => place);
  if (short.length && await movedSince(client, short, at)) {
    throw new HttpError(409, 'Some of it was put in another lot since, by its expiry date. Count it instead.', { code: 'LOT_MOVED' });
  }
  if (short.length) throw used();

  const of = (what) => JSON.stringify([...change.map].filter(([place, pieces]) => pieces && place.startsWith(`${what} `))
    .map(([place, pieces]) => ({ id: Number(place.split(' ')[1]), pieces })));
  await client.query(
    `UPDATE invex.product_stock s SET quantity = s.quantity + x.pieces, last_updated = CURRENT_TIMESTAMP
       FROM jsonb_to_recordset($1::jsonb) AS x(id int, pieces int) WHERE s.product_id = x.id AND s.location_id = $2`, [of('all'), locationId]);
  await client.query(
    `UPDATE invex.product_batches b SET quantity = CASE WHEN b.is_deleted THEN 0 ELSE b.quantity END + x.pieces, is_deleted = FALSE, deleted_at = NULL
       FROM jsonb_to_recordset($1::jsonb) AS x(id int, pieces int) WHERE b.id = x.id`, [of('lot')]);
  // Pieces that were in no lot, of a product that keeps lots since: they wait for their date (nothing happens for any other product).
  for (const { id, pieces } of JSON.parse(of('none'))) await stockModel.syncBatches(client, 'add', id, locationId, pieces);

  // Nobody noted the lots of these: the rule that moved them chooses again.
  for (const { type, product_id, quantity, batch_id } of moves.filter((move) => !move.lots)) {
    const { rows: [left] } = await client.query(
      `UPDATE invex.product_stock SET quantity = quantity + $3, last_updated = CURRENT_TIMESTAMP
        WHERE product_id = $1 AND location_id = $2 AND quantity + $3 >= 0 RETURNING quantity`,
      [product_id, locationId, cameIn(type) ? -quantity : quantity]);
    if (!left) throw used();
    await stockModel.syncBatches(client, cameIn(type) ? 'remove' : 'add', product_id, locationId, quantity, { id: batch_id });
  }
}

/**
 * Undoes a record inside the caller's transaction. `why` may be null for who moves stock. Returns { record, back }: `back` has the
 * names of deleted products that are in Products again, as they have pieces now.
 */
async function undoIn(client, user, kind, id, why) {
  const found = await recordModel.get(kind, id, client);
  if (!found || !seesSite(user, found.location_id, found.to_location_id)) throw new HttpError(404, 'Record not found.');
  await recordModel.lock(client, found);
  check(user, await recordModel.get(kind, id, client)); // as it is now that nobody else can change it
  if (!why && !can(user.role, 'stock.move')) throw new HttpError(400, 'Say why you undo this.', { code: 'REASON_REQUIRED' });
  const moves = await recordModel.movesOf(client, found);
  const boxes = await recordModel.boxesOf(client, found);
  await recordModel.markUndone(client, found, user.id, why);
  await productModel.lockIfDeleted(client, moves.map((move) => move.product_id));
  await putBack(client, found, moves);
  const back = await productModel.bringBack(client, moves, found.location_id, user.id);
  if (kind === 'stock_in') await restockModel.giveBack(client, found.row_id);
  if (boxes.length && kind !== 'stock_in') await labelModel.putBack(client, boxes, found.location_id);
  else if (boxes.length && !await labelModel.sendBack(client, boxes.map((box) => box.id), found.location_id)) throw used();
  await activityLogModel.insertLog(client, {
    user_id: user.id, action: 'UNDO_RECORD', entity_type: found.source, entity_id: found.row_id, location_id: found.location_id,
    details: JSON.stringify({ kind, reference_no: found.reference_no, reason: why }),
  });
  return { record: await recordModel.get(kind, id, client), back };
}

/** Undoes a record and returns it, with `back` (undoIn). */
async function undo(user, kind, id, reason) {
  if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 500)) {
    throw new HttpError(400, 'The reason can have at most 500 characters.', { code: 'INVALID_REASON' });
  }
  const { record, back } = await withTransaction((client) => undoIn(client, user, kind, id, reason?.trim() || null));
  notificationService.requestScan();
  return { ...show(user, record), ...(back.length && { back }) };
}

module.exports = { show, undo, undoIn, putBack, used };
