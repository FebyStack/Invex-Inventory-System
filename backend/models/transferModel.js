const { query } = require('../src/config/db');
const photoModel = require('./productPhotoModel');
const { tookAll } = require('./countModel');

// Transfers between two sites (migration 025). requested → in_transit → received, or short while pieces are missing; the
// other ends are declined, cancelled (by way of cancelling when it was sent) and reversed. The transfer row is locked before
// anything else of it, and before any stock row.
const STATUSES = ['requested', 'declined', 'in_transit', 'received', 'short', 'cancelling', 'cancelled', 'reversed'];

const person = (id) => `(SELECT COALESCE(NULLIF(full_name, ''), username) FROM invex.users WHERE id = ${id})`;
const device = (id) => `(SELECT name FROM invex.devices WHERE id = ${id})`;
const site = (id) => `(SELECT json_build_object('id', id, 'name', name) FROM invex.locations WHERE id = ${id})`;

// The held record of the sending or the receipt of transfer `t` that an admin applied. `details.sent_by`: who handed it over, no
// number when that was a shared device.
const held = (kind) => `invex.stock_reviews h WHERE h.transfer_id = t.id AND h.kind = 'held' AND h.status = 'approved' AND h.details ->> 'kind' = '${kind}'`;
const handedBy = (kind) => `(SELECT max(h.details ->> 'sent_by_name') FROM ${held(kind)})`;
// In SQL: who else had a part in sending transfer `t`: handed its record over or applied it. null is somebody nobody knows.
const ALSO_SENT = `ARRAY(SELECT h.decided_by FROM ${held('transfer_send')} UNION SELECT (h.details ->> 'sent_by')::int FROM ${held('transfer_send')} AND h.details ? 'sent_by_name'
  UNION SELECT NULL::int FROM ${held('transfer_send')} AND h.details ? 'made_as')`;

// What was sent of an item by lot, however many boxes that was in, and what of it arrived.
const LOTS = `, 'lots', (SELECT COALESCE(json_agg(y ORDER BY y.expiry, y.lot), '[]') FROM (
    SELECT x.lot, x.expiry, sum(x.sent)::int AS sent, sum(x.received)::int AS received FROM invex.transfer_lots x WHERE x.item_id = i.id GROUP BY x.lot, x.expiry) y)`;

// Everything about a transfer, the numbers too: only services/transferService.show decides who sees what.
const rowsOf = (more = '') => `
  SELECT t.id, t.status, ${site('t.from_location_id')} AS "from", ${site('t.to_location_id')} AS "to", t.note,
         ${person('t.requested_by')} AS requested_by, t.requested_by AS requested_by_id, t.requested_at, ${device('t.requested_device_id')} AS requested_device,
         ${person('t.sent_by')} AS sent_by, t.sent_by AS sent_by_id, t.sent_at, ${device('t.sent_device_id')} AS sent_device,
         ${ALSO_SENT} AS also_sent, ${handedBy('transfer_send')} AS sending_handed_by, ${handedBy('transfer_receive')} AS receipt_handed_by,
         ${person('t.received_by')} AS received_by, t.received_by AS received_by_id, t.received_at, ${device('t.received_device_id')} AS received_device,
         t.override_reason, ${person('t.stopped_by')} AS stopped_by, t.stopped_at, t.stop_reason, ${device('t.stopped_device_id')} AS stopped_device,
         ${person('t.back_by')} AS back_by, t.back_at, ${device('t.back_device_id')} AS back_device,
         t.reversal_of, r.id AS reversed_by, r.sent_at AS reversed_at, ${person('r.sent_by')} AS reversed_name, r.override_reason AS reverse_reason,
         ${device('r.sent_device_id')} AS reversed_device,
         (SELECT COALESCE(json_agg(json_build_object('product_id', p.id, 'product_name', invex.fn_product_label(p.name, p.strength), 'sku', p.sku,
                   'unit_of_measure', p.unit_of_measure, 'photo_version', photo.version, 'requested', i.requested, 'sent', i.sent, 'received', i.received,
                   'outcome', i.missing_outcome,
                   'too_many', ${tookAll('i.product_id', 't.from_location_id', "'TRANSFER'", 't.id')}, 'resolved_by', ${person('i.resolved_by')}, 'resolved_at', i.resolved_at${more}) ORDER BY p.name, p.strength, p.id), '[]')
            FROM invex.transfer_items i JOIN invex.products p ON p.id = i.product_id ${photoModel.JOIN} WHERE i.transfer_id = t.id) AS items
    FROM invex.transfers t LEFT JOIN invex.transfers r ON r.reversal_of = t.id`;

const get = async (id) => (await query(`${rowsOf()} WHERE t.id = $1`, [id])).rows[0];

// A filter that is empty is left out. The day (Manila) is the one it was sent, or asked for while nothing was sent.
const DAY = "(COALESCE(t.sent_at, t.requested_at) AT TIME ZONE 'Asia/Manila')::date";
const FILTER = `($1::int IS NULL OR $1 IN (t.from_location_id, t.to_location_id)) AND ($2::text[] IS NULL OR t.status = ANY($2))
  AND ($3::date IS NULL OR ${DAY} >= $3) AND ($4::date IS NULL OR ${DAY} <= $4)`;
const filterValues = ({ locationId, statuses, from, to }) => [locationId, statuses, from, to];
/** Newest first: { total, data }. */
const list = async (filter, { limit, offset }) => {
  const { rows: [{ total }] } = await query(`SELECT count(*)::int AS total FROM invex.transfers t WHERE ${FILTER}`, filterValues(filter));
  const { rows: data } = await query(`${rowsOf()} WHERE ${FILTER} ORDER BY t.id DESC LIMIT $5 OFFSET $6::bigint`, [...filterValues(filter), limit, offset]);
  return { total, data };
};

/** At most `limit` transfers for a file, newest first, with the lots of each item. */
const forExport = async (filter, limit) => (await query(`${rowsOf(LOTS)} WHERE ${FILTER} ORDER BY t.id DESC LIMIT $5`, [...filterValues(filter), limit])).rows;

/** Transfers that wait for somebody at this site: asked of it, coming to it, or coming back to it. */
const waitingAt = async (locationId) => (await query(
  `SELECT count(*)::int AS n FROM invex.transfers
    WHERE (status IN ('requested', 'cancelling') AND from_location_id = $1) OR (status = 'in_transit' AND to_location_id = $1)`, [locationId])).rows[0].n;
/** Transfers with missing pieces that an admin has to decide, at one site or (null) all of them. */
const waitingForAdmin = async (locationId) => (await query(
  `SELECT count(*)::int AS n FROM invex.transfers t WHERE status = 'short' AND ($1::int IS NULL OR $1 IN (from_location_id, to_location_id))`, [locationId])).rows[0].n;

/** Locks a transfer until the transaction ends: its row with `from` and `to`, or undefined. With `sendId` the one that this record sent. */
const lock = async (client, id, sendId = null) => (await client.query(
  `SELECT t.*, ${ALSO_SENT} AS also_sent, ${site('t.from_location_id')} AS "from", ${site('t.to_location_id')} AS "to"
     FROM invex.transfers t WHERE t.id = $1 OR t.submission_id = $2 ORDER BY t.id LIMIT 1 FOR UPDATE`, [id, sendId])).rows[0];

/** The transfer a record is about, when this site is part of it: for the review that keeps the record. */
const idFor = async (client, { transfer_id, send_id, location_id }) => (await client.query(
  'SELECT id FROM invex.transfers WHERE (id = $1 OR submission_id = $2) AND $3 IN (from_location_id, to_location_id) ORDER BY id LIMIT 1', [transfer_id, send_id, location_id])).rows[0]?.id;

/** Saves a new transfer from its columns and returns its id. The names come from the code, never from a request. */
const insert = async (client, row) => {
  const columns = Object.keys(row);
  return (await client.query(
    `INSERT INTO invex.transfers (${columns}) VALUES (${columns.map((_, i) => `$${i + 1}`)}) RETURNING id`, Object.values(row))).rows[0].id;
};
const update = (client, id, row) => client.query(
  `UPDATE invex.transfers SET ${Object.keys(row).map((column, i) => `${column} = $${i + 2}`)} WHERE id = $1`, [id, ...Object.values(row)]);

/** Saves how many of each product were asked for or sent (`column`). `items`: [{ product_id, quantity }]. */
const saveItems = (client, id, column, items) => client.query(
  `INSERT INTO invex.transfer_items (transfer_id, product_id, ${column})
   SELECT $1, product_id, quantity FROM jsonb_to_recordset($2::jsonb) AS x(product_id int, quantity int) ORDER BY product_id
   ON CONFLICT (transfer_id, product_id) DO UPDATE SET ${column} = EXCLUDED.${column}`, [id, JSON.stringify(items)]);

/** Saves how many of each product arrived. */
const saveReceived = (client, id, items) => client.query(
  `UPDATE invex.transfer_items i SET received = x.quantity FROM jsonb_to_recordset($2::jsonb) AS x(product_id int, quantity int)
    WHERE i.transfer_id = $1 AND i.product_id = x.product_id`, [id, JSON.stringify(items)]);

/** What was sent of each product: [{ id, product_id, name, track_expiry, sent, received, missing_outcome }]. */
const sentItems = async (client, id) => (await client.query(
  `SELECT i.id, i.product_id, invex.fn_product_label(p.name, p.strength) AS name, p.track_expiry, i.sent, i.received, i.missing_outcome
     FROM invex.transfer_items i JOIN invex.products p ON p.id = i.product_id WHERE i.transfer_id = $1 AND i.sent IS NOT NULL ORDER BY i.id`, [id])).rows;

/** The lots that travel; those in no box first, then first-expiring first. */
const lots = async (client, id) => (await client.query(
  `SELECT x.id, i.product_id, p.track_expiry, x.batch_id, x.to_batch_id, x.lot, x.expiry::text AS expiry, x.label_id, x.sent, x.received
     FROM invex.transfer_lots x JOIN invex.transfer_items i ON i.id = x.item_id JOIN invex.products p ON p.id = i.product_id
    WHERE i.transfer_id = $1 ORDER BY x.label_id IS NOT NULL, x.expiry, x.id`, [id])).rows;

/** Saves what travels: [{ product_id, batch_id, to_batch_id, lot, expiry, label_id, sent, received }]. */
const saveLots = (client, id, rows) => client.query(
  `INSERT INTO invex.transfer_lots (item_id, batch_id, to_batch_id, lot, expiry, label_id, sent, received)
   SELECT i.id, x.batch_id, x.to_batch_id, x.lot, x.expiry, x.label_id, x.sent, x.received
     FROM jsonb_to_recordset($2::jsonb) AS x(product_id int, batch_id int, to_batch_id int, lot text, expiry date, label_id int, sent int, received int)
     JOIN invex.transfer_items i ON i.transfer_id = $1 AND i.product_id = x.product_id`, [id, JSON.stringify(rows)]);

/** Notes which lots at the receiving site the pieces went into, and how many arrived. */
const noteArrived = (client, rows) => client.query(
  `UPDATE invex.transfer_lots t SET to_batch_id = x.to_batch_id, received = x.received
     FROM jsonb_to_recordset($1::jsonb) AS x(id int, to_batch_id int, received int) WHERE t.id = x.id`, [JSON.stringify(rows)]);

const resolveItem = (client, itemId, outcome, userId) => client.query(
  'UPDATE invex.transfer_items SET missing_outcome = $2, resolved_by = $3, resolved_at = now() WHERE id = $1', [itemId, outcome, userId]);

/** Transfers that were on their way to a site at `at` and still are, by product: [{ product_id, id, from, sent_at }]. Never how many. */
const comingTo = async (client, locationId, productIds, at) => (await client.query(
  `SELECT i.product_id, t.id, ${site('t.from_location_id')} AS "from", t.sent_at FROM invex.transfers t JOIN invex.transfer_items i ON i.transfer_id = t.id
    WHERE t.status = 'in_transit' AND t.to_location_id = $1 AND t.sent_at <= $3 AND i.product_id = ANY($2::int[]) AND i.sent IS NOT NULL ORDER BY t.id`,
  [locationId, productIds, at])).rows;

/**
 * The transfers of a product that had pieces to come to a site, or back to it, at `made_at` ('infinity': that have some now), and were not
 * settled then: on their way, cancelled and not back yet, or missing: [{ id, from, to, sent_at, pieces }]. Such pieces can stand on the shelf already.
 */
const openAt = async (client, { product_id, location_id, made_at }) => (await client.query(
  `SELECT t.id, ${site('t.from_location_id')} AS "from", ${site('t.to_location_id')} AS "to", t.sent_at, x.pieces
     FROM invex.transfers t JOIN invex.transfer_items i ON i.transfer_id = t.id AND i.product_id = $1
    CROSS JOIN LATERAL (VALUES
      (t.to_location_id, i.sent, t.sent_at, COALESCE(t.received_at, t.back_at)),
      (t.from_location_id, i.sent, t.stopped_at, COALESCE(t.received_at, t.back_at)),
      (t.to_location_id, i.sent - i.received, t.received_at, i.resolved_at),
      (t.from_location_id, i.sent - i.received, t.received_at, i.resolved_at)) x(site, pieces, since, until)
    WHERE x.site = $2 AND x.pieces > 0 AND x.since <= $3::timestamptz AND (x.until IS NULL OR x.until > $3::timestamptz) ORDER BY t.id`,
  [product_id, location_id, made_at])).rows;

/** When pieces of a product that this site sent, or that were sent to it, before `at` came into a stock after `at`: [{ from_location_id, to_location_id, sent_at, site, pieces, at }]. */
const broughtAfter = async (client, { product_id, location_id }, at) => (await client.query(
  `SELECT t.from_location_id, t.to_location_id, t.sent_at, x.site, x.pieces, x.at
     FROM invex.transfers t JOIN invex.transfer_items i ON i.transfer_id = t.id AND i.product_id = $1 LEFT JOIN invex.transfers r ON r.reversal_of = t.id
    CROSS JOIN LATERAL (VALUES
      (t.to_location_id, i.received, t.received_at),
      (t.from_location_id, i.sent, t.back_at),
      (CASE i.missing_outcome WHEN 'found' THEN t.to_location_id WHEN 'returned' THEN t.from_location_id END, i.sent - i.received, i.resolved_at),
      (t.from_location_id, i.sent, r.sent_at)) x(site, pieces, at)
    WHERE $2 IN (t.from_location_id, t.to_location_id) AND t.sent_at < $3 AND x.at > $3 AND x.site IS NOT NULL AND x.pieces > 0 ORDER BY x.at`,
  [product_id, location_id, at])).rows;

/** The other site of a sending or a receipt that a device sends, and what is in it: { location_id, ids }, or undefined. */
const otherSite = async (client, { kind, data }, ids) => {
  if (kind === 'transfer_send') return { location_id: data.to_location_id, ids };
  if (kind !== 'transfer_receive') return undefined;
  return (await client.query(
    `SELECT t.from_location_id AS location_id, array_agg(i.product_id) AS ids FROM invex.transfers t JOIN invex.transfer_items i ON i.transfer_id = t.id
      WHERE t.id = $1 OR t.submission_id = $2 GROUP BY t.id ORDER BY t.id LIMIT 1`, [data.transfer_id, data.send_id])).rows[0];
};

/**
 * Claims the transfers that were sent a day or more before `now` and are not received, and that nobody was reminded of for a
 * day: [{ id, from, to }]. Two servers never get the same one.
 */
const claimLate = async (client, now) => (await client.query(
  `UPDATE invex.transfers t SET reminded_at = $1 WHERE t.status = 'in_transit' AND t.sent_at <= $1::timestamptz - INTERVAL '24 hours'
      AND (t.reminded_at IS NULL OR t.reminded_at <= $1::timestamptz - INTERVAL '24 hours')
   RETURNING t.id, ${site('t.from_location_id')} AS "from", ${site('t.to_location_id')} AS "to"`, [now])).rows;

module.exports = {
  STATUSES, ALSO_SENT, get, list, forExport, waitingAt, waitingForAdmin, lock, idFor, insert, update, saveItems, saveReceived, sentItems, lots, saveLots, noteArrived, resolveItem,
  comingTo, openAt, broughtAfter, otherSite, claimLate,
};
