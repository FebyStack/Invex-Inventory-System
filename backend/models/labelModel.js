const { randomBytes } = require('node:crypto');
const { query } = require('../src/config/db');

// Box labels (migration 023): one sticker with its own code per box. printed → in_stock (its stock in) → empty; void at any time.
// in_transit: the whole box is in a transfer, and at neither site; location_id is still where it left.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const newCode = () => `IVX-${[...randomBytes(16)].map((byte) => LETTERS[byte % 32]).join('')}`;

/** A scanned or sent text as a label's code, or null when it is not one. */
const readCode = (text) => (typeof text === 'string' && /^\s*(IVX-[A-Z2-7]{16})\s*$/i.exec(text)?.[1].toUpperCase()) || null;

// The lot and the date are those the box was received with; before that, what is printed on it.
const LABEL = `SELECT b.id, b.code, b.product_id, b.pieces, b.pieces_left, COALESCE(l.batch_no, b.lot) AS lot, COALESCE(l.expiry_date, b.expiry)::text AS expiry,
         b.status, b.location_id, s.name AS location_name, b.received_at, b.created_at, g.name AS going_to, g.id AS going_to_id`;
const FROM = `FROM invex.box_labels b LEFT JOIN invex.product_batches l ON l.id = b.batch_id LEFT JOIN invex.locations s ON s.id = b.location_id
  LEFT JOIN LATERAL (SELECT t.to_location_id FROM invex.transfer_lots x JOIN invex.transfer_items i ON i.id = x.item_id JOIN invex.transfers t ON t.id = i.transfer_id
                      WHERE x.label_id = b.id ORDER BY x.id DESC LIMIT 1) y ON b.status = 'in_transit'
  LEFT JOIN invex.locations g ON g.id = y.to_location_id`;

/** Makes `count` labels and returns them. `here` { location_id, batch_id }: the boxes are in stock there already. */
const create = async (client, { product_id, count, pieces, lot, expiry, here, userId }) => {
  const { rows } = await client.query(
    `INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, lot, expiry, created_by)
     SELECT code, $2, $3, $3, $4, $5, $6 FROM unnest($1::text[]) AS code RETURNING id`,
    [Array.from({ length: count }, newCode), product_id, pieces, lot, expiry, userId]);
  if (here) await receive(client, rows.map(({ id }) => ({ id, batch_id: here.batch_id })), here.location_id, new Date());
  return (await client.query(`${LABEL} ${FROM} WHERE b.id = ANY($1::int[]) ORDER BY b.id`, [rows.map((r) => r.id)])).rows;
};

/** The newest labels of a product, at most 500. */
const list = async (productId) => (await query(`${LABEL} ${FROM} WHERE b.product_id = $1 ORDER BY b.id DESC LIMIT 500`, [productId])).rows;

/** The label with this code, of a product that is not deleted. */
const find = async (code) => (await query(
  `${LABEL} ${FROM} JOIN invex.active_products p ON p.id = b.product_id WHERE b.code = $1`, [code])).rows[0];

/** What is printed on these labels; a void one is left out. */
const forPrint = async (ids) => (await query(
  `${LABEL}, p.name, p.strength ${FROM} JOIN invex.products p ON p.id = b.product_id WHERE b.id = ANY($1::int[]) AND b.status <> 'void' ORDER BY b.id`, [ids])).rows;

/** Locks labels, always in the same order and after the stock rows: [label with batch_id and product_name]. */
async function lock(client, codes) {
  // First only the lock: who waited here for somebody else reads what that one has just saved, the site included.
  await client.query('SELECT 1 FROM invex.box_labels WHERE code = ANY($1::text[]) ORDER BY id FOR UPDATE', [codes]);
  return (await client.query(
    `${LABEL}, b.batch_id, invex.fn_product_label(p.name, p.strength) AS product_name
       ${FROM} JOIN invex.products p ON p.id = b.product_id WHERE b.code = ANY($1::text[]) ORDER BY b.id`, [codes])).rows;
}

/** A box is in stock now: `boxes` [{ id, batch_id }]. */
const receive = (client, boxes, locationId, madeAt) => client.query(
  `UPDATE invex.box_labels b SET status = 'in_stock', location_id = $2, received_at = $3, batch_id = x.batch_id
     FROM jsonb_to_recordset($1::jsonb) AS x(id int, batch_id int) WHERE b.id = x.id`, [JSON.stringify(boxes), locationId, madeAt]);

/** How many pieces of a lot (null: in no lot) at a site are in boxes with a label. */
const labelled = async (client, productId, locationId, batchId) => (await client.query(
  `SELECT COALESCE(sum(pieces_left), 0)::int AS pieces FROM invex.box_labels
    WHERE product_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3 AND status = 'in_stock'`, [productId, locationId, batchId])).rows[0].pieces;

/** How many pieces of a lot (null: in no lot) at a site wait to be written off, without those of a box with a label. */
const waiting = async (client, productId, locationId, batchId) => (await client.query(
  `SELECT COALESCE(sum(quantity), 0)::int AS pieces FROM invex.stock_reviews WHERE kind = 'write_off' AND status = 'waiting' AND label_id IS NULL
      AND product_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3`, [productId, locationId, batchId])).rows[0].pieces;

/** The boxes with a label that are in stock in a lot. */
const inLot = async (client, batchId) => (await client.query(
  `SELECT id, pieces_left FROM invex.box_labels WHERE batch_id = $1 AND status = 'in_stock' ORDER BY id`, [batchId])).rows;

/** Takes pieces out of a box. False when it has not that many. */
const take = async (client, id, quantity) => (await client.query(
  `UPDATE invex.box_labels SET pieces_left = pieces_left - $2, status = CASE WHEN status = 'in_stock' AND pieces_left = $2 THEN 'empty' ELSE status END
    WHERE id = $1 AND pieces_left >= $2`, [id, quantity])).rowCount === 1;

/** No box of a product at a site has more than its lot, or than the pieces in no lot when it is in none. Returns what this took off: [{ id, quantity }]. */
const fit = async (client, productId, locationId) => (await client.query(
  `WITH boxes AS (
     SELECT b.id, b.pieces_left, COALESCE(l.quantity, GREATEST(0, s.quantity - (SELECT COALESCE(sum(quantity), 0) FROM invex.product_batches
              WHERE product_id = $1 AND location_id = $2 AND NOT is_deleted)))::int AS room
       FROM invex.box_labels b JOIN invex.product_stock s ON s.product_id = b.product_id AND s.location_id = b.location_id
       LEFT JOIN invex.product_batches l ON l.id = b.batch_id
      WHERE b.product_id = $1 AND b.location_id = $2 AND b.status = 'in_stock' ORDER BY b.id FOR UPDATE OF b)
   UPDATE invex.box_labels b SET pieces_left = boxes.room, status = CASE boxes.room WHEN 0 THEN 'empty' ELSE b.status END
     FROM boxes WHERE b.id = boxes.id AND boxes.pieces_left > boxes.room RETURNING b.id, boxes.pieces_left - boxes.room AS quantity`, [productId, locationId])).rows;

/** What is left of a box at this site: nothing when it was sent to another one. */
const left = async (client, id, locationId) => {
  const { rows: [box] } = await client.query('SELECT pieces_left, status, location_id FROM invex.box_labels WHERE id = $1 FOR UPDATE', [id]);
  return box.location_id === locationId && box.status !== 'in_transit' ? box.pieces_left : 0;
};

/** Pieces of these boxes that wait to be written off: a Map of label id → pieces. */
const reported = async (client, ids) => new Map((await client.query(
  `SELECT label_id, sum(quantity)::int AS quantity FROM invex.stock_reviews
    WHERE label_id = ANY($1::int[]) AND kind = 'write_off' AND status = 'waiting' GROUP BY 1`, [ids])).rows.map((r) => [r.label_id, r.quantity]));

/**
 * Undo of what was taken: `boxes` [{ id, quantity }], the pieces are in the box again, unless it never came in or is at another site
 * since. Goes after the stock: a box never has more than its lot, which can be another one by now. A box that was in no lot, of a
 * product that keeps lots since, is where services/putBack put its pieces.
 */
const putBack = (client, boxes, locationId) => client.query(
  `WITH held AS (SELECT id, pieces_left, batch_id FROM invex.box_labels WHERE id IN (SELECT id FROM jsonb_to_recordset($1::jsonb) AS x(id int)) ORDER BY id FOR UPDATE),
        now AS (SELECT held.id, LEAST(held.pieces_left + x.quantity, l.quantity) AS pieces
                  FROM (SELECT id, sum(quantity)::int AS quantity FROM jsonb_to_recordset($1::jsonb) AS x(id int, quantity int) GROUP BY 1) x
                  JOIN held USING (id) LEFT JOIN invex.product_batches l ON l.id = held.batch_id)
   UPDATE invex.box_labels b SET pieces_left = now.pieces, status = CASE WHEN b.status = 'empty' AND now.pieces > 0 THEN 'in_stock' ELSE b.status END,
          batch_id = COALESCE(b.batch_id, (SELECT invex.fn_lot_for(p.id, $2, 'No date', NULL) FROM invex.products p WHERE p.id = b.product_id AND p.track_expiry AND now.pieces > 0))
     FROM now WHERE b.id = now.id AND b.location_id = $2 AND b.status <> 'in_transit'`, [JSON.stringify(boxes), locationId]);

/** Whole boxes leave with a transfer. */
const depart = (client, ids) => client.query(`UPDATE invex.box_labels SET status = 'in_transit' WHERE id = ANY($1::int[]) AND status = 'in_stock'`, [ids]);

/** Boxes of a transfer are at this site now, with these pieces: `boxes` [{ id, batch_id, pieces }]. A void one stays void. */
const arrive = (client, boxes, locationId) => client.query(
  `UPDATE invex.box_labels b SET pieces_left = x.pieces, location_id = $2, batch_id = x.batch_id,
          status = CASE WHEN b.status = 'void' THEN 'void' WHEN x.pieces = 0 THEN 'empty' ELSE 'in_stock' END
     FROM jsonb_to_recordset($1::jsonb) AS x(id int, batch_id int, pieces int) WHERE b.id = x.id`, [JSON.stringify(boxes), locationId]);

/** Locks these boxes: are they all in stock here with exactly these pieces? One that is void is only a sticker, and never in the way. */
const allThere = async (client, boxes, locationId) => (await client.query(
  `SELECT b.status, b.location_id, b.pieces_left, x.pieces FROM invex.box_labels b JOIN jsonb_to_recordset($1::jsonb) AS x(id int, pieces int) ON x.id = b.id
    ORDER BY b.id FOR UPDATE OF b`, [JSON.stringify(boxes)])).rows
  .every((b) => b.status === 'void' || (b.status === 'in_stock' && b.location_id === locationId && b.pieces_left === b.pieces));

/** Undo of a stock in: these boxes can come in again. False when something was taken from one, waits to be written off, or it left the site. */
async function sendBack(client, ids, locationId) {
  const { rows } = await client.query('SELECT pieces, pieces_left, status, location_id FROM invex.box_labels WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);
  if (rows.some((box) => box.pieces_left < box.pieces || box.status === 'in_transit' || box.location_id !== locationId) || (await reported(client, ids)).size) return false;
  await client.query(
    `UPDATE invex.box_labels SET status = CASE status WHEN 'void' THEN 'void' ELSE 'printed' END, location_id = NULL, received_at = NULL, batch_id = NULL
      WHERE id = ANY($1::int[])`, [ids]);
  return true;
}

/**
 * Undo of a stock in of pieces in no lot: full boxes that were marked as in stock (`here` in create) and have no room any more, the newest
 * first, can come in again. A box that came with a record stays.
 */
const unmark = (client, productId, locationId) => client.query(
  `WITH here AS (SELECT * FROM invex.box_labels WHERE product_id = $1 AND location_id = $2 AND batch_id IS NULL AND status = 'in_stock' ORDER BY id FOR UPDATE),
        marked AS (SELECT here.*, NOT EXISTS (SELECT 1 FROM invex.order_items i JOIN invex.orders o ON o.id = i.order_id AND o.order_type = 'IN' AND NOT o.is_deleted WHERE i.label_id = here.id)
                          AND NOT EXISTS (SELECT 1 FROM invex.transfer_lots x WHERE x.label_id = here.id) AS only_marked FROM here),
        boxes AS (SELECT *, sum(pieces_left) OVER (ORDER BY only_marked, id) AS upto FROM marked)
   UPDATE invex.box_labels b SET status = 'printed', location_id = NULL, received_at = NULL
     FROM boxes WHERE b.id = boxes.id AND only_marked AND boxes.pieces_left = boxes.pieces
      AND upto > (SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2)
                 - (SELECT COALESCE(sum(quantity), 0) FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND NOT is_deleted)`, [productId, locationId]);

/** The voided label; null when it was void already, undefined when there is none. */
async function cancel(client, id) {
  const { rows: [label] } = await client.query('SELECT status FROM invex.box_labels WHERE id = $1 FOR UPDATE', [id]);
  if (!label) return undefined;
  if (label.status === 'void') return null;
  await client.query(`UPDATE invex.box_labels SET status = 'void' WHERE id = $1`, [id]);
  return (await client.query(`${LABEL} ${FROM} WHERE b.id = $1`, [id])).rows[0];
}

module.exports = { readCode, create, list, find, forPrint, lock, receive, labelled, waiting, inLot, take, fit, left, reported, putBack, depart, arrive, allThere, sendBack, unmark, cancel };
