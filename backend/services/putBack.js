// Puts back exactly what was done to the stock of a site, lot by lot.
const stockModel = require('../src/models/stockModel');
const { HttpError } = require('../src/utils/transaction');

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

module.exports = { putBack, used };
