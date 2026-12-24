// What was recorded at a site around a moment, to see whether the same thing is entered twice (services/entered.js).

const NAME = `COALESCE(NULLIF(u.full_name, ''), u.username)`;
const BY = (row, user, device) => `LEFT JOIN invex.users u ON u.id = ${row}.${user} LEFT JOIN invex.devices v ON v.id = ${row}.${device}`;
const lines = (row, quantity, label = 'x.code', expiry = 'NULL') => `jsonb_agg(jsonb_build_object('product_id', ${row}.product_id, 'name', invex.fn_product_label(p.name, p.strength),
  'quantity', ${quantity}, 'label_code', ${label}, 'expiry', ${expiry}) ORDER BY ${row}.id)`;
const PRODUCT = (row) => `JOIN invex.products p ON p.id = ${row}.product_id`;

/** One item for each product, with how many somebody said in all. From which lots they came, or how many were there, is not for everybody (countModel). A box that came in by its label is left out (services/entered.js). */
function byProduct(kind, items) {
  const products = new Map();
  for (const { product_id, name, quantity, label_code, expiry } of items) {
    if (kind === 'stock_in' && label_code) continue;
    if (!products.has(product_id)) products.set(product_id, { product_id, name, quantity: 0, label_code: [], expiry: [] });
    const sum = products.get(product_id);
    sum.quantity += quantity ?? 0;
    if (label_code && !sum.label_code.includes(label_code)) sum.label_code.push(label_code);
    if (expiry && !sum.expiry.includes(expiry)) sum.expiry.push(expiry);
  }
  return [...products.values()];
}

/**
 * [{ id, kind, made_at, by, to, items: [{ product_id, name, quantity, label_code: [], expiry: [] }] }], the newest first: stock in and out, write-offs
 * (as the stock out they were recorded with), sendings, and what waits for an admin as maybe twice. One that waits for another reason may be of somebody who has no rights here; it is
 * compared when an admin applies it. Not what was undone or refused, nor what a count
 * corrected. `quantity` is what somebody said, also when Invex had less. `id` tells them apart (idsOf).
 */
const near = async (client, locationId, from, to) => (await client.query(
  `SELECT * FROM (
     SELECT 'order:' || o.id AS id, CASE o.order_type WHEN 'IN' THEN 'stock_in' ELSE 'stock_out' END AS kind, o.made_at, COALESCE(${NAME}, v.name) AS by, NULL::int AS to,
            (SELECT ${lines('i', 'i.quantity + i.short_quantity', 'x.code', `CASE o.order_type WHEN 'IN' THEN b.expiry_date END`)}
               FROM invex.order_items i ${PRODUCT('i')} LEFT JOIN invex.product_batches b ON b.id = i.batch_id LEFT JOIN invex.box_labels x ON x.id = i.label_id
              WHERE i.order_id = o.id) AS items
       FROM invex.orders o ${BY('o', 'user_id', 'device_id')}
      WHERE o.made_at BETWEEN $2 AND $3 AND $1 = CASE o.order_type WHEN 'IN' THEN o.destination_location_id WHEN 'OUT' THEN o.source_location_id END
        AND NOT o.is_deleted AND NOT EXISTS (SELECT 1 FROM invex.counts c WHERE c.order_id = o.id)
     UNION ALL
     SELECT r.submission_id, 'stock_out', min(r.made_at), min(COALESCE(${NAME}, v.name)), NULL, ${lines('r', 'r.quantity')}
       FROM invex.stock_reviews r ${PRODUCT('r')} LEFT JOIN invex.box_labels x ON x.id = r.label_id ${BY('r', 'user_id', 'device_id')}
      WHERE r.made_at BETWEEN $2 AND $3 AND r.location_id = $1 AND r.order_id IS NULL AND r.transfer_id IS NULL AND r.kind IN ('write_off', 'short') AND r.status NOT IN ('refused', 'undone')
      GROUP BY r.submission_id HAVING bool_or(r.kind = 'write_off')
     UNION ALL
     SELECT 'transfer:' || t.id, 'transfer_send', t.sent_at, COALESCE(${NAME}, v.name), t.to_location_id,
            (SELECT ${lines('i', 'i.quantity')}
               FROM (SELECT y.id, z.product_id, y.sent AS quantity, y.label_id FROM invex.transfer_items z JOIN invex.transfer_lots y ON y.item_id = z.id WHERE z.transfer_id = t.id
                     UNION ALL
                     SELECT s.id, s.product_id, s.quantity, s.label_id FROM invex.stock_reviews s WHERE s.transfer_id = t.id AND s.kind = 'short' AND s.location_id = $1) i
               ${PRODUCT('i')} LEFT JOIN invex.box_labels x ON x.id = i.label_id)
       FROM invex.transfers t ${BY('t', 'sent_by', 'sent_device_id')}
      WHERE t.sent_at BETWEEN $2 AND $3 AND t.from_location_id = $1 AND t.reversal_of IS NULL AND t.status IN ('in_transit', 'received', 'short')
     UNION ALL
     SELECT r.submission_id, r.details ->> 'kind', r.made_at, COALESCE(r.details ->> 'made_as', ${NAME}, r.details ->> 'picked_name', v.name),
            CASE WHEN r.details #>> '{record,data,to_location_id}' ~ '^[0-9]{1,9}$' THEN (r.details #>> '{record,data,to_location_id}')::int END,
            (SELECT ${lines('i', 'i.quantity', 'i.label_code', `CASE WHEN r.details ->> 'kind' = 'stock_in' AND i.expiry ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN i.expiry END`)}
               FROM (SELECT n AS id, (e ->> 'product_id')::int AS product_id, e -> 'quantity' AS quantity, e ->> 'label_code' AS label_code,
                            r.details #>> ARRAY['record', 'data', 'items', (n - 1)::text, 'expiry'] AS expiry
                       FROM jsonb_array_elements(r.details -> 'items') WITH ORDINALITY AS e(e, n)) i ${PRODUCT('i')})
       FROM invex.stock_reviews r ${BY('r', 'user_id', 'device_id')}
      WHERE r.made_at BETWEEN $2 AND $3 AND r.location_id = $1 AND r.kind = 'held' AND r.status = 'waiting' AND r.reason = 'maybe_twice' AND r.details ->> 'kind' IN ('stock_in', 'stock_out', 'transfer_send')
   ) e WHERE items IS NOT NULL ORDER BY made_at DESC, id`, [locationId, from, to])).rows.map((row) => ({ ...row, items: byProduct(row.kind, row.items) })).filter((row) => row.items.length);

/** The ids of `near` that these records have by now. A device knows its own records by the number it gave them. */
const idsOf = async (client, ids) => new Set([...ids, ...(await client.query(
  `SELECT CASE result -> 'record' ->> 'kind' WHEN 'transfer_send' THEN 'transfer:' ELSE 'order:' END || (result -> 'record' ->> 'id') AS id FROM invex.submissions
    WHERE key = ANY($1::text[]) AND result -> 'record' ->> 'id' IS NOT NULL
   UNION ALL
   SELECT 'order:' || order_id FROM invex.stock_reviews WHERE submission_id = ANY($1::text[]) AND order_id IS NOT NULL
   UNION ALL
   SELECT 'transfer:' || transfer_id FROM invex.stock_reviews WHERE submission_id = ANY($1::text[]) AND transfer_id IS NOT NULL AND details ->> 'kind' = 'transfer_send'`, [ids])).rows.map((r) => r.id)]);

/** Until the transaction ends nobody else saves something at this site: two that say the same are seen one after the other. */
const oneAtATime = (client, locationId) => client.query("SELECT pg_advisory_xact_lock(hashtext('invex.entered'), $1)", [locationId]);

module.exports = { near, idsOf, oneAtATime };
