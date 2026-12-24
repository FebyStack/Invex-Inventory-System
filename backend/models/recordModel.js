const { query } = require('../src/config/db');
const { tookAll, decided } = require('./countModel');

// Everything that changed the stock, as one list. Each row comes from one place (`source`, `row_id`):
//   orders                   stock in, stock out, older transfers
//   transfers                transfers, from the moment they are sent (migration 025); undone when cancelled or taken back
//   stock_adjustments        corrections and older transfers. One that an approved write-off made is part of that write-off.
//   location_transfer_logs   older transfers
//   stock_reviews            a write-off: the lots reported in one record, whose id it has
//   counts                   a count that waits for an admin, or did and changed nothing. What a count corrected is an adjustment or an order.
const KINDS = ['stock_in', 'stock_out', 'correction', 'transfer', 'write_off', 'count'];

const RECORDS = `
  SELECT CASE o.order_type WHEN 'IN' THEN 'stock_in' WHEN 'OUT' THEN 'stock_out' ELSE 'transfer' END AS kind,
         CASE o.order_type WHEN 'TRANSFER' THEN 'order-' ELSE '' END || o.id AS id, 'orders' AS source, o.id AS row_id,
         COALESCE(o.made_at, o.order_date::timestamptz) AS made_at, o.created_at::timestamptz AS at,
         COALESCE(o.source_location_id, o.destination_location_id) AS location_id,
         CASE o.order_type WHEN 'TRANSFER' THEN o.destination_location_id END AS to_location_id,
         o.user_id AS by_id, o.device_id, o.reference_no, o.reason, o.notes AS note,
         CASE WHEN o.is_deleted THEN 'undone' ELSE 'saved' END AS status, o.undone_by, o.undone_at, o.undo_reason
    FROM invex.orders o
  UNION ALL
  SELECT CASE a.adjustment_type WHEN 'TRANSFER' THEN 'transfer' ELSE 'correction' END,
         CASE a.adjustment_type WHEN 'TRANSFER' THEN 'adjustment-' ELSE '' END || a.id, 'stock_adjustments', a.id,
         a.adjustment_date::timestamptz, a.adjustment_date::timestamptz, a.location_id, a.to_location_id,
         a.user_id, a.device_id, NULL, c.description, a.notes,
         CASE WHEN a.is_deleted THEN 'undone' ELSE 'saved' END, a.undone_by, a.undone_at, a.undo_reason
    FROM invex.stock_adjustments a JOIN invex.reason_codes c ON c.id = a.reason_code_id
   WHERE NOT EXISTS (SELECT 1 FROM invex.stock_reviews r WHERE r.adjustment_id = a.id)
  UNION ALL
  SELECT 'transfer', 'log-' || t.id, 'location_transfer_logs', t.id, t.transferred_at::timestamptz, t.transferred_at::timestamptz,
         t.from_location_id, t.to_location_id, t.transferred_by, NULL, NULL, NULL, t.notes,
         CASE WHEN t.is_deleted THEN 'undone' ELSE 'saved' END, NULL, NULL, NULL
    FROM invex.location_transfer_logs t
  UNION ALL
  SELECT 'transfer', 'transfer-' || t.id, 'transfers', t.id, t.sent_at, t.sent_at, t.from_location_id, t.to_location_id, t.sent_by, t.sent_device_id,
         NULL, NULL, t.note, CASE WHEN x.at IS NULL THEN 'saved' ELSE 'undone' END, x.by, x.at, x.reason
    FROM invex.transfers t LEFT JOIN invex.transfers v ON v.reversal_of = t.id
   CROSS JOIN LATERAL (SELECT CASE t.status WHEN 'cancelled' THEN t.back_at WHEN 'reversed' THEN v.sent_at END AS at,
                              CASE t.status WHEN 'cancelled' THEN t.stopped_by WHEN 'reversed' THEN v.sent_by END AS by,
                              CASE t.status WHEN 'cancelled' THEN t.stop_reason WHEN 'reversed' THEN v.override_reason END AS reason) x
   WHERE t.sent_at IS NOT NULL
  UNION ALL
  SELECT 'write_off', r.submission_id, 'stock_reviews', min(r.id), min(r.made_at), min(r.created_at), min(r.location_id), NULL,
         min(r.user_id), min(r.device_id), NULL, min(r.reason), min(r.note),
         CASE WHEN bool_or(r.status = 'waiting') THEN 'waiting' WHEN bool_or(r.status = 'approved') THEN 'approved'
              WHEN bool_or(r.status = 'undone') THEN 'undone' ELSE 'refused' END,
         min(r.decided_by) FILTER (WHERE r.status = 'undone'), min(r.decided_at) FILTER (WHERE r.status = 'undone'),
         min(r.decision_note) FILTER (WHERE r.status = 'undone')
    FROM invex.stock_reviews r WHERE r.kind = 'write_off' GROUP BY r.submission_id
  UNION ALL
  SELECT 'count', c.id::text, 'counts', c.id, c.made_at, r.created_at, c.location_id, NULL, c.counted_by, c.device_id, NULL, NULL, NULL,
         c.status, CASE c.status WHEN 'undone' THEN r.decided_by END, CASE c.status WHEN 'undone' THEN r.decided_at END, CASE c.status WHEN 'undone' THEN r.decision_note END
    FROM invex.counts c JOIN invex.stock_reviews r ON r.id = c.review_id
   WHERE c.status IN ('waiting', 'refused', 'closed', 'undone') AND c.order_id IS NULL AND c.adjustment_id IS NULL`;

const SOURCE = `CASE r.source WHEN 'orders' THEN 'ORDER' WHEN 'transfers' THEN 'TRANSFER' WHEN 'stock_adjustments' THEN 'ADJUSTMENT' ELSE 'WRITE_OFF' END`;
// `too_many`: see countModel.tookAll. Also of a count while its product is to be counted: both say how many there were.
const TOO_MANY = (product) => `CASE r.source WHEN 'counts' THEN EXISTS (SELECT 1 FROM invex.open_counts o WHERE o.product_id = ${product} AND o.location_id = r.location_id)
  ELSE ${tookAll(product, 'r.location_id', SOURCE, "CASE r.source WHEN 'stock_reviews' THEN r.id ELSE r.row_id::text END")} END`;

const SIGNED = `CASE adjustment_type WHEN 'DECREASE' THEN -quantity_change ELSE quantity_change END`;
// A correction as one line, with its lot when there was only one; or a line for each lot, and one for pieces that were in none.
const IN_ONE = `SELECT id, product_id, COALESCE(batch_id, CASE jsonb_array_length(lots) WHEN 1 THEN (lots -> 0 ->> 'batch_id')::int END), NULL,
                 ${SIGNED}, 0, NULL, NULL FROM invex.stock_adjustments`;
const BY_LOT = `SELECT id, product_id, part.batch_id, NULL, part.quantity, 0, NULL, NULL FROM invex.stock_adjustments
            CROSS JOIN LATERAL (
              SELECT x.batch_id, x.quantity FROM jsonb_to_recordset(lots) x(batch_id int, quantity int)
              UNION ALL
              SELECT CASE WHEN lots IS NULL THEN stock_adjustments.batch_id END, ${SIGNED} - COALESCE(sum(x.quantity), 0)::int
                FROM jsonb_to_recordset(lots) x(quantity int) HAVING ${SIGNED} <> COALESCE(sum(x.quantity), 0)) part`;

// What was in record `r`. A correction shows what it added or took away, a count what it would; a write-off how far each lot is;
// a transfer what was sent, by lot, and what of it arrived.
const items = (corrections) => `
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'product_name', invex.fn_product_label(p.name, p.strength), 'sku', p.sku,
                    'quantity', i.quantity, 'short', i.short, 'lot', b.batch_no, 'expiry', b.expiry_date, 'label_code', x.code, 'too_many', ${TOO_MANY('i.product_id')})
                  || CASE WHEN i.status IS NULL THEN '{}' ELSE jsonb_build_object('status', i.status) END
                  || CASE WHEN r.source = 'transfers' THEN jsonb_build_object('received', i.received) ELSE '{}' END ORDER BY i.id), '[]') AS items
    FROM (SELECT id, product_id, batch_id, label_id, quantity, short_quantity AS short, NULL AS status, NULL::int AS received FROM invex.order_items
           WHERE r.source = 'orders' AND order_id = r.row_id
          UNION ALL
          ${corrections} WHERE r.source = 'stock_adjustments' AND id = r.row_id
          UNION ALL
          SELECT id, product_id, batch_id, NULL, quantity, 0, NULL, NULL FROM invex.location_transfer_logs
           WHERE r.source = 'location_transfer_logs' AND id = r.row_id
          UNION ALL
          SELECT y.id, z.product_id, y.batch_id, y.label_id, y.sent, 0, NULL, y.received FROM invex.transfer_lots y JOIN invex.transfer_items z ON z.id = y.item_id
           WHERE r.source = 'transfers' AND z.transfer_id = r.row_id
          UNION ALL
          SELECT id, product_id, batch_id, label_id, quantity, 0, status, NULL FROM invex.stock_reviews
           WHERE r.source = 'stock_reviews' AND submission_id = r.id AND kind = 'write_off'
          UNION ALL
          SELECT id, product_id, NULL, NULL, difference, 0, NULL, NULL FROM invex.counts c
           WHERE r.source = 'counts' AND c.id = r.row_id) i
    JOIN invex.products p ON p.id = i.product_id
    LEFT JOIN invex.product_batches b ON b.id = i.batch_id
    LEFT JOIN invex.box_labels x ON x.id = i.label_id`;

const ORDER = 'ORDER BY r.made_at DESC, r.at DESC, r.source, r.row_id DESC';
const name = (table) => `COALESCE(NULLIF(${table}.full_name, ''), ${table}.username)`;
// What of record `r` an admin has to look at first, so it is not saved, and what an admin saved of it later: records of their
// own, which stay when `r` is undone (a write-off is one record with its rest). `rest_of` is the order that was saved first. What is
// saved later of a transfer is another transfer.
const REST = `
  SELECT (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', i -> 'name', 'quantity', i -> 'quantity', 'lot', i -> 'lot', 'label_code', i -> 'label_code') ORDER BY h.id, n), '[]')
            FROM invex.stock_reviews h, jsonb_array_elements(h.details -> 'items') WITH ORDINALITY AS e(i, n)
           WHERE h.kind = 'held' AND h.status = 'waiting'
             AND ((r.source = 'orders' AND h.details ->> 'rest_of' = r.row_id::text) OR (r.source = 'stock_reviews' AND h.submission_id = r.id)
               OR (r.source = 'transfers' AND h.transfer_id = r.row_id AND h.details ? 'partly' AND h.details ->> 'kind' = 'transfer_send'))) AS not_saved,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', r.kind, 'id', o.id::text, 'reference_no', o.reference_no, 'items',
                    (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', invex.fn_product_label(p.name, p.strength), 'quantity', i.quantity, 'too_many', ${tookAll('p.id', 'r.location_id', "'ORDER'", 'o.id')}) ORDER BY i.id), '[]')
                       FROM invex.order_items i JOIN invex.products p ON p.id = i.product_id WHERE i.order_id = o.id AND i.quantity > 0)) ORDER BY o.id), '[]')
            FROM invex.stock_reviews h JOIN invex.orders o ON o.id = h.order_id AND NOT o.is_deleted
           WHERE r.source = 'orders' AND h.kind = 'held' AND h.status = 'approved' AND h.details ->> 'rest_of' = r.row_id::text) AS saved_later`;

/**
 * The records that match `where`, with names and items. `source`, `row_id`, `uncounted` (sent, and not received) and `too_many` of an item
 * are for the server only, as is `decided`: an admin applied or accepted it, or it is a count that an admin decided, or its correction. What its reviews know about who made it: `picked_by`, chosen on a shared device but not confirmed, and `sent_by`, who handed
 * it over for them; `by` is the name on the device when Invex does not know the account.
 */
const rowsOf = (where, page = '', corrections = IN_ONE) => `
  SELECT r.kind, r.id, r.source, r.row_id, r.at, r.made_at, r.location_id, l.name AS location_name, r.to_location_id, tl.name AS to_location_name,
         COALESCE(w.made_as || ' (not confirmed)', ${name('u')}) AS by, r.by_id, CASE WHEN r.by_id IS NULL THEN w.picked_by END AS picked_by, w.sent_by, v.name AS device, r.reference_no, r.reason, r.note, x.items, k.not_saved, k.saved_later, r.status,
         ${name('d')} AS undone_by, r.undone_at, r.undo_reason, t.id AS transfer_id, t.id IS NOT NULL AND t.received_at IS NULL AS uncounted,
         EXISTS (SELECT 1 FROM invex.stock_reviews h WHERE r.source = 'orders' AND h.order_id = r.row_id AND h.kind IN ('held', 'separate_delivery') AND h.status = 'approved')
           OR EXISTS (SELECT 1 FROM invex.counts c WHERE ((r.source = 'orders' AND c.order_id = r.row_id) OR (r.source = 'stock_adjustments' AND c.adjustment_id = r.row_id)
                    OR (r.source = 'counts' AND c.id = r.row_id))
                    AND ${decided('c')}) AS decided
    FROM (SELECT * FROM (${RECORDS}) r WHERE ${where} ${ORDER} ${page}) r
    LEFT JOIN invex.transfers t ON r.source = 'transfers' AND t.id = r.row_id
    LEFT JOIN invex.locations l ON l.id = r.location_id
    LEFT JOIN invex.locations tl ON tl.id = r.to_location_id
    LEFT JOIN invex.users u ON u.id = r.by_id
    LEFT JOIN invex.users d ON d.id = r.undone_by
    LEFT JOIN invex.devices v ON v.id = r.device_id
   CROSS JOIN LATERAL (
     SELECT max(h.details ->> 'picked_name') AS picked_by, max(h.details ->> 'sent_by_name') AS sent_by, max(h.details ->> 'made_as') AS made_as FROM invex.stock_reviews h
      WHERE h.kind IN ('person', 'held') AND ((r.source = 'orders' AND h.order_id = r.row_id) OR (r.source = 'stock_reviews' AND h.submission_id = r.id)
        OR (r.source = 'transfers' AND h.submission_id = t.submission_id))) w
   CROSS JOIN LATERAL (${items(corrections)}) x
   CROSS JOIN LATERAL (${REST}) k ${ORDER}`;

// A filter that is empty is left out. `from` and `to` are days in Manila, both included.
const FILTER = `($1::int IS NULL OR $1 IN (r.location_id, r.to_location_id)) AND ($2::text[] IS NULL OR r.kind = ANY($2)) AND ($3::int IS NULL OR r.by_id = $3)
  AND ($4::date IS NULL OR (r.made_at AT TIME ZONE 'Asia/Manila')::date >= $4) AND ($5::date IS NULL OR (r.made_at AT TIME ZONE 'Asia/Manila')::date <= $5)`;

const valuesOf = ({ locationId, kinds, userId, from, to }) => [locationId, kinds, userId, from, to];

/** Newest first: { total, data }. */
const list = async (wanted, { limit, offset }) => {
  const filter = valuesOf(wanted);
  const { rows: [{ total }] } = await query(`SELECT count(*)::int AS total FROM (${RECORDS}) r WHERE ${FILTER}`, filter);
  const { rows: data } = await query(rowsOf(FILTER, 'LIMIT $6 OFFSET $7::bigint'), [...filter, limit, offset]);
  return { total, data };
};

/** At most `limit` records for a file, newest first, with a line for every lot. */
const forExport = async (wanted, limit) => (await query(rowsOf(FILTER, 'LIMIT $6', BY_LOT), [...valuesOf(wanted), limit])).rows;

const get = async (kind, id, client = { query }) => (await client.query(rowsOf('r.kind = $1 AND r.id = $2'), [kind, id])).rows[0];

// The count that a record is, or whose correction it is.
const COUNT_OF = { orders: 'order_id', stock_adjustments: 'adjustment_id', counts: 'id' };

/**
 * Holds a record until the transaction ends, so that it is undone or decided once. The stock first when it is about a count: who has the
 * stock may change that one (countService.around, reviewModel.lock).
 */
async function lock(client, { source, row_id, id }) {
  if (COUNT_OF[source]) {
    await client.query(`SELECT 1 FROM invex.product_stock WHERE (product_id, location_id) IN (SELECT product_id, location_id FROM invex.counts WHERE ${COUNT_OF[source]} = $1) FOR UPDATE`, [row_id]);
  }
  await (source === 'stock_reviews'
    ? client.query('SELECT 1 FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id FOR UPDATE', [id])
    : client.query(`SELECT 1 FROM invex.${source} WHERE id = $1 FOR UPDATE`, [row_id]));
}

// The adjustments of a record: itself, or the ones an approved write-off made.
const ADJUSTMENTS = {
  stock_adjustments: 'id = $1',
  stock_reviews: `id IN (SELECT adjustment_id FROM invex.stock_reviews WHERE submission_id = $1 AND kind = 'write_off')`,
};

/**
 * What a record did to the stock of its site: [{ type, product_id, batch_id, quantity, lots }], for services/putBack.
 * `lots`: [{ batch_id, quantity }], with its sign; null when nobody noted it (records from before migrations 020 and 022). A count that
 * waits did nothing.
 */
const movesOf = async (client, { source, row_id, id }) => (source === 'counts' ? [] : (await client.query(source === 'orders'
  // What was taken from a box out of no lot, or out of one without a date, belongs where the box is now: that has the date since.
  ? `SELECT o.order_type AS type, i.product_id, i.batch_id, i.quantity,
            CASE WHEN o.made_at IS NULL THEN NULL WHEN COALESCE(now.id, i.batch_id) IS NULL THEN '[]'
                 ELSE jsonb_build_array(jsonb_build_object('batch_id', COALESCE(now.id, i.batch_id), 'quantity', CASE o.order_type WHEN 'IN' THEN i.quantity ELSE -i.quantity END)) END AS lots
       FROM invex.orders o JOIN invex.order_items i ON i.order_id = o.id
       LEFT JOIN invex.product_batches l ON l.id = i.batch_id
       LEFT JOIN invex.box_labels b ON b.id = i.label_id AND b.status IN ('in_stock', 'empty') AND o.order_type = 'OUT' AND l.expiry_date IS NULL
       LEFT JOIN invex.product_batches now ON now.id = b.batch_id AND now.location_id = o.source_location_id AND NOT now.is_deleted
      WHERE o.id = $1 AND i.quantity > 0 ORDER BY i.id`
  : `SELECT adjustment_type AS type, product_id, batch_id, quantity_change AS quantity, lots FROM invex.stock_adjustments
      WHERE ${ADJUSTMENTS[source]} ORDER BY id`, [source === 'stock_reviews' ? id : row_id])).rows);

/** The boxes a record moved pieces of: [{ id, quantity }]; those of a correction are in its count. */
const boxesOf = async (client, { source, row_id, id }) => (await client.query(source === 'stock_reviews'
  ? `SELECT label_id AS id, quantity FROM invex.stock_reviews WHERE submission_id = $1 AND kind = 'write_off' AND status = 'approved' AND label_id IS NOT NULL`
  : `SELECT label_id AS id, quantity FROM invex.order_items WHERE $1 = 'orders' AND order_id = $2 AND label_id IS NOT NULL
     UNION ALL SELECT b.id, b.quantity FROM invex.counts c, jsonb_to_recordset(c.boxes) AS b(id int, quantity int)
      WHERE $2 = CASE $1 WHEN 'orders' THEN c.order_id WHEN 'stock_adjustments' THEN c.adjustment_id END`,
source === 'stock_reviews' ? [id] : [source, row_id])).rows;

/** Leaves an order or an adjustment out of the movements (`aside`) while its pieces are back, or puts it in again. */
const setAside = (client, { source, row_id }, aside) => client.query(`UPDATE invex.${source} SET is_deleted = $2 WHERE id = $1`, [row_id, aside]);

/** Marks a record undone, with its adjustments and with the reviews nobody has to look at any more, those of its rest too. */
const markUndone = async (client, { source, row_id, id }, userId, reason) => {
  if (source === 'counts') {
    return void await client.query(
      `UPDATE invex.stock_reviews SET status = 'undone', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = (SELECT review_id FROM invex.counts WHERE id = $1)`,
      [row_id, userId, reason]);
  }
  const table = source === 'orders' ? 'orders' : 'stock_adjustments';
  await client.query(
    `UPDATE invex.${table} SET is_deleted = TRUE, undone_at = now(), undone_by = $2, undo_reason = $3 WHERE ${ADJUSTMENTS[source] ?? 'id = $1'}`,
    [source === 'stock_reviews' ? id : row_id, userId, reason]);
  if (source === 'stock_adjustments') return;
  await client.query(
    `UPDATE invex.stock_reviews SET status = 'undone', decided_by = $2, decided_at = now(), decision_note = $3
      WHERE ${source === 'orders' ? "(order_id = $1 OR details ->> 'rest_of' = $1::text)" : 'submission_id = $1'} AND ((status = 'waiting' AND kind <> 'pack_size') OR (kind = 'write_off' AND status = 'approved'))`,
    [source === 'orders' ? row_id : id, userId, reason]);
};

module.exports = { KINDS, list, forExport, get, lock, movesOf, boxesOf, setAside, markUndone };
