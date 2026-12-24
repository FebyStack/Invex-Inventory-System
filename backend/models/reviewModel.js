const { query } = require('../src/config/db');

// Things an admin has to look at (migration 020). `waiting` until one of these actions decides it:
//   write_off  pieces reported damaged or expired, still in stock: approve takes them out, refuse leaves them
//   held       a record that could not be saved: apply tries again, refuse drops it
//   separate_delivery  a stock in of a product that was also on its way here: accept keeps it, refuse undoes it
//   count_difference   a count that is far off: approve corrects the stock by the difference, refuse leaves it (countService);
//              transfer: the extra pieces are those of a transfer that was open then, which puts them in the stock itself
//   short, expired_lot, lot_changed, clock, person, no_barcode, other_product, label_used, transfer_difference, count_changed,
//   counted_twice   already saved, with something odd: checked. counted_twice is for admins only (countService.countedTwice)
//   pack_size  staff said how many are inside a barcode: checked, with another number when it was wrong
// The record of a review can be undone (recordService): then what still waits becomes `undone`, except a pack_size: that number stays.
const ACTIONS = {
  write_off: { approve: 'approved', refuse: 'refused' },
  held: { apply: 'approved', refuse: 'refused' },
  separate_delivery: { accept: 'approved', refuse: 'refused' },
  count_difference: { approve: 'approved', refuse: 'refused', transfer: 'checked' },
};
/** The status `action` gives a review of this kind, or undefined when it does not fit. */
const statusAfter = (kind, action) => new Map(Object.entries(ACTIONS[kind] || { checked: 'checked' })).get(action);

const insert = async (client, review) => {
  const { rows: [row] } = await client.query(
    `INSERT INTO invex.stock_reviews
       (kind, location_id, product_id, batch_id, label_id, order_id, transfer_id, submission_id, quantity, reason, note, user_id, device_id, made_at, details)
     VALUES ($1, (SELECT id FROM invex.locations WHERE id = $2), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
    [review.kind, review.location_id, review.product_id, review.batch_id, review.label_id, review.order_id, review.transfer_id, review.submission_id,
      review.quantity, review.reason, review.note, review.user_id, review.device_id, review.made_at, JSON.stringify(review.details ?? {})]);
  return row;
};

/** Locks a review until the transaction ends; the order it is about first, as undo does, and the stock of a count, as countService does. */
const lock = async (client, id) => {
  await client.query('SELECT 1 FROM invex.orders WHERE id = (SELECT order_id FROM invex.stock_reviews WHERE id = $1) FOR UPDATE', [id]);
  await client.query(
    `SELECT 1 FROM invex.product_stock WHERE (product_id, location_id) = (SELECT product_id, location_id FROM invex.stock_reviews WHERE id = $1 AND kind = 'count_difference') FOR UPDATE`, [id]);
  return (await client.query('SELECT * FROM invex.stock_reviews WHERE id = $1 FOR UPDATE', [id])).rows[0];
};

/** A review that waits says something else now. */
const change = (client, id, quantity, details) => client.query(
  'UPDATE invex.stock_reviews SET quantity = $2, details = details || $3::jsonb WHERE id = $1', [id, quantity, JSON.stringify(details)]);

/** Tells an admin that a count was corrected in another way, once per count until somebody looked: `was` stays what it was at first. */
async function countChanged(client, count, details) {
  const quantity = Math.abs(details.difference) || null;
  const { rows: [waiting] } = await client.query(
    `SELECT id FROM invex.stock_reviews WHERE kind = 'count_changed' AND status = 'waiting' AND details ->> 'count_id' = $1::text FOR UPDATE`, [count.id]);
  const { was, ...now } = details;
  if (waiting) return void await change(client, waiting.id, quantity, now);
  await insert(client, {
    kind: 'count_changed', location_id: count.location_id, product_id: count.product_id, submission_id: count.submission_id, quantity,
    user_id: count.counted_by, device_id: count.device_id, made_at: count.made_at, details,
  });
}

/** A count waits now: that review says it all, so "count changed" about the same count is done. */
const countWaits = (client, countId, userId) => client.query(
  `UPDATE invex.stock_reviews SET status = 'checked', decided_by = $2, decided_at = now(), decision_note = 'The count waits for a decision now.'
    WHERE kind = 'count_changed' AND status = 'waiting' AND details ->> 'count_id' = $1::text`, [countId, userId]);

// What was done, as "<who> already …" goes on.
const DID = {
  write_off: { approved: 'approved this write-off', refused: 'refused this write-off' },
  held: { approved: 'applied this record', refused: 'refused this record' },
  count_difference: { approved: 'approved this count', refused: 'refused this count', checked: 'said that these pieces are those of the transfer' },
  separate_delivery: { approved: 'accepted this delivery', refused: 'refused this delivery' },
};
/** Who decided a review and how, in words, for `userId`, who came second. */
const decision = async (client, { kind, status, decided_by, decision_note }, userId) => {
  const { rows: [who] } = await client.query(`SELECT COALESCE(NULLIF(full_name, ''), username) AS name FROM invex.users WHERE id = $1`, [decided_by]);
  const did = status === 'undone' ? 'undid this record' : DID[kind]?.[status] ?? 'marked this as checked';
  return `${decided_by === userId ? 'You' : who?.name ?? 'Someone'} already ${did}.${decision_note ? ` ${status === 'checked' ? 'Note' : 'Reason'}: ${decision_note}` : ''}`;
};

/** `back`: the names of deleted products that this brought back (productModel.bringBack). */
const decide = (client, id, { status, user_id, note = null, adjustment_id = null, order_id = null, transfer_id = null, back }) => client.query(
  `UPDATE invex.stock_reviews SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, adjustment_id = COALESCE($5, adjustment_id),
          order_id = COALESCE($6, order_id), transfer_id = COALESCE($7, transfer_id), details = details || $8::jsonb WHERE id = $1`,
  [id, status, user_id, note, adjustment_id, order_id, transfer_id, JSON.stringify(back ? { back } : {})]);

// The names of the deleted products of a held record that will have pieces once it is applied, so that they come back: of a sending
// all, because those are on their way, and of a count those that were sent.
const COMES_BACK = `SELECT jsonb_agg(invex.fn_product_label(p.name, p.strength) ORDER BY p.id) FROM invex.products p
    JOIN (SELECT (i ->> 'product_id')::int AS id, sum((i ->> 'quantity')::bigint) AS asked FROM jsonb_array_elements(r.details -> 'items') i GROUP BY 1) t ON t.id = p.id
    LEFT JOIN invex.product_stock ps ON ps.product_id = p.id AND ps.location_id = r.location_id
   WHERE p.is_deleted AND CASE r.details ->> 'kind' WHEN 'stock_in' THEN TRUE WHEN 'transfer_send' THEN TRUE
     WHEN 'transfer_receive' THEN EXISTS (SELECT 1 FROM invex.transfer_items i WHERE i.transfer_id = r.transfer_id AND i.product_id = p.id AND i.sent > 0)
     ELSE ps.quantity > t.asked END`;
// A write-off that waits: did a count since then leave these pieces out? If they stay after all, that count is compared again.
const ASSUMED = `r.kind = 'write_off' AND r.status = 'waiting' AND EXISTS (SELECT 1 FROM invex.counts n WHERE n.product_id = r.product_id AND n.location_id = r.location_id
     AND n.made_at >= r.made_at AND n.expected < n.stock AND n.status NOT IN ('refused', 'closed', 'undone'))`;
// `made_as`: the name on the device of somebody Invex does not know; `user_id` is then the admin who handed it in.
// `record` is what the device sent, unchecked: it never leaves the server. `pack_size` is the number the barcode has now.
const ROWS = `SELECT r.id, r.kind, r.status, r.location_id, l.name AS location_name, r.product_id, invex.fn_product_label(p.name, p.strength) AS product_name, p.sku,
         p.unit_of_measure, b.batch_no AS lot, b.expiry_date::text AS expiry, x.code AS label_code, r.quantity, r.reason, r.note, r.order_id,
         o.reference_no, r.transfer_id, t.status AS transfer_status, t.from_location_id, f.name AS from_location_name, r.adjustment_id, r.submission_id, r.user_id, COALESCE(r.details ->> 'made_as' || ' (not confirmed)', NULLIF(u.full_name, ''), u.username) AS made_by, r.device_id, v.name AS device,
         r.made_at, r.created_at, r.decided_by, COALESCE(NULLIF(d.full_name, ''), d.username) AS decided_by_name, r.decided_at,
         r.decision_note, c.pack_size, r.details - 'record' AS details,
         CASE WHEN r.kind = 'held' AND r.status = 'waiting' THEN (${COMES_BACK}) END AS comes_back, ${ASSUMED} AS count_assumed
    FROM invex.stock_reviews r
    LEFT JOIN invex.users u ON u.id = r.user_id
    LEFT JOIN invex.devices v ON v.id = r.device_id
    LEFT JOIN invex.users d ON d.id = r.decided_by
    LEFT JOIN invex.locations l ON l.id = r.location_id
    LEFT JOIN invex.products p ON p.id = r.product_id
    LEFT JOIN invex.product_batches b ON b.id = r.batch_id
    LEFT JOIN invex.box_labels x ON x.id = r.label_id
    LEFT JOIN invex.orders o ON o.id = r.order_id
    LEFT JOIN invex.transfers t ON t.id = r.transfer_id
    LEFT JOIN invex.locations f ON f.id = t.from_location_id
    LEFT JOIN invex.product_barcodes c ON r.kind = 'pack_size' AND c.id = (r.details->>'barcode_id')::int AND c.product_id = r.product_id`;
// `userId`: only what this person made, `all`: also what is for admins only. A filter that is empty is left out.
const FILTER = `($1::int IS NULL OR (r.user_id = $1 AND r.details ->> 'made_as' IS NULL)) AND ($2::int IS NULL OR r.location_id = $2)
     AND ($3::text IS NULL OR r.status = $3) AND ($4::text IS NULL OR r.kind = $4) AND ($5::int IS NULL OR r.device_id = $5) AND ($6::boolean OR r.kind <> 'counted_twice')`;
const filled = ({ userId, locationId, status, kind, deviceId, all = false }) => [userId, locationId, status, kind, deviceId, all];

const get = async (id) => (await query(`${ROWS} WHERE r.id = $1`, [id])).rows[0];

const count = async (filter) => (await query(
  `SELECT count(*)::int AS n FROM invex.stock_reviews r WHERE ${FILTER}`, filled(filter))).rows[0].n;

/** Newest first: { total, data }. */
const list = async (filter, { limit, offset }) => {
  const { rows: data } = await query(
    `${ROWS} WHERE ${FILTER} ORDER BY r.id DESC LIMIT $7 OFFSET $8`, [...filled(filter), limit, offset]);
  return { total: await count(filter), data };
};

/** Refuses the held records that wait and fit `filter`, up to review `upTo`: newer ones were not on the screen. Returns how many. */
const refuseHeld = async (client, filter, { upTo, user_id, note }) => (await client.query(
  `UPDATE invex.stock_reviews SET status = 'refused', decided_by = $8, decided_at = now(), decision_note = $9
    WHERE id IN (SELECT r.id FROM invex.stock_reviews r WHERE ${FILTER} AND r.id <= $7 ORDER BY r.id FOR UPDATE)`,
  [...filled({ ...filter, status: 'waiting', kind: 'held' }), upTo, user_id, note])).rowCount;

/**
 * How many records of others that `user` (a person or a shared device) handed over still `wait` for an admin, and how many
 * of `records` [{ key, other, hash }] would be held as `new` ones. As in syncService.keep: these
 * contents are not known under `key`, and not under `other` either, which counts only when `key` is taken by something else.
 * Counted before saving, so requests at the same moment may go a little over the limit.
 */
const leftBy = async ({ id, device }, records) => (await query(
  `SELECT (SELECT count(*)::int FROM invex.stock_reviews
            WHERE status = 'waiting' AND kind = 'held' AND details->>'sent_by' IS NOT DISTINCT FROM $1::text AND ($1::text IS NOT NULL OR details->>'sent_by_name' = $2)) AS wait,
          (SELECT count(*)::int FROM unnest($3::text[], $4::text[], $5::text[]) AS r(key, other, hash)
            LEFT JOIN invex.submissions s ON s.key = r.key AND s.result IS NOT NULL
            LEFT JOIN invex.submissions o ON o.key = r.other AND o.result IS NOT NULL
            WHERE s.request_hash IS DISTINCT FROM r.hash AND (s.key IS NULL OR o.request_hash IS DISTINCT FROM r.hash)) AS new`,
  [id == null ? null : String(id), device?.name ?? null, ...['key', 'other', 'hash'].map((k) => records.map((r) => r[k]))])).rows[0];

module.exports = { statusAfter, insert, lock, change, countChanged, countWaits, decision, decide, get, count, list, refuseHeld, leftBy };
