const { query } = require('../src/config/db');
const photoModel = require('./productPhotoModel');
const { MAX_INT } = require('../src/utils/input');

// What to order, and what is on its way (migrations 023 and 024). invex.fn_restock says what is low, invex.open_restock_orders
// what is still to come; everything here asks them.

const PRODUCT = `json_build_object('id', p.id, 'name', p.name, 'strength', p.strength, 'sku', p.sku,
                                   'unit_of_measure', p.unit_of_measure, 'photo_version', photo.version) AS product`;
const NAME = `COALESCE(NULLIF(u.full_name, ''), u.username)`;

/**
 * The restock list of one site, or of all of them: by site, late orders first. `transfers` are on their way there with this product;
 * how much is in them is not said, and not counted in `amount`.
 */
const list = async (locationId) => (await query(
  `SELECT ${PRODUCT}, r.location_id, l.name AS location_name, r.low_level, r.fill_level, r.on_hand, r.expired, r.on_order, r.amount,
          r.state, r.order_id, o.quantity AS ordered, o.received, r.expected_date::text AS expected_date, ${NAME} AS ordered_by, r.ordered_at,
          (SELECT COALESCE(json_agg(json_build_object('id', t.id, 'from', json_build_object('id', f.id, 'name', f.name), 'sent_at', t.sent_at) ORDER BY t.id), '[]')
             FROM invex.transfers t JOIN invex.transfer_items i ON i.transfer_id = t.id JOIN invex.locations f ON f.id = t.from_location_id
            WHERE t.status = 'in_transit' AND t.to_location_id = r.location_id AND i.product_id = r.product_id AND i.sent IS NOT NULL) AS transfers
     FROM invex.fn_restock($1) r
     JOIN invex.products p ON p.id = r.product_id
     JOIN invex.locations l ON l.id = r.location_id
     LEFT JOIN invex.restock_orders o ON o.id = r.order_id
     LEFT JOIN invex.users u ON u.id = r.ordered_by
     ${photoModel.JOIN}
    ORDER BY l.name, l.id, array_position(ARRAY['late', 'to_order', 'ordered'], r.state), p.name, p.strength, p.id`, [locationId])).rows;

/** Every order still to come, whether its item is on the list or not: the one expected first comes first. */
const openOrders = async (locationId) => (await query(
  `SELECT o.id, ${PRODUCT}, o.location_id, l.name AS location_name, o.quantity, o.received, o.expected_date::text AS expected_date
     FROM invex.open_restock_orders o
     JOIN invex.active_products p ON p.id = o.product_id
     JOIN invex.active_locations l ON l.id = o.location_id
     ${photoModel.JOIN}
    WHERE $1::int IS NULL OR o.location_id = $1
    ORDER BY o.expected_date, o.id`, [locationId])).rows;

/** The sites where somebody has something to order or to ask after: [{ location_id, location_name, items }]. `today` is the day in Manila. */
const waiting = async (today, locationId = null, client = { query }) => (await client.query(
  `SELECT l.id AS location_id, l.name AS location_name, count(*)::int AS items
     FROM invex.fn_restock($1, $2) r JOIN invex.locations l ON l.id = r.location_id WHERE r.state <> 'ordered' GROUP BY l.id`,
  [locationId, today])).rows;

/** Sites whose message of this hour nobody has claimed yet, with their opening hours ('09:00'). */
const unsent = async (hour) => (await query(
  `SELECT l.id, to_char(l.open_time, 'HH24:MI') AS open_time, to_char(l.close_time, 'HH24:MI') AS close_time FROM invex.locations l
    WHERE NOT l.is_deleted AND NOT EXISTS (SELECT 1 FROM invex.restock_sends s WHERE s.location_id = l.id AND s.hour = $1) ORDER BY l.id`, [hour])).rows;

/** Claims a site's hour: true for the one who does it first. With nothing to send it is done right away. */
const claim = async (client, locationId, hour, items) => (await client.query(
  `INSERT INTO invex.restock_sends (location_id, hour, items, sent, failed) VALUES ($1, $2, $3, $4, $4) ON CONFLICT DO NOTHING`,
  [locationId, hour, items, items ? null : 0])).rowCount === 1;

const finish = (locationId, hour, { sent, failed }) => query(
  'UPDATE invex.restock_sends SET sent = $3, failed = $4 WHERE location_id = $1 AND hour = $2', [locationId, hour, sent, failed]);

/** How one product stands at one site: { state, ordered_by }, or undefined when it is not on the list. */
const stateOf = async (client, productId, locationId) => (await client.query(
  `SELECT r.state, ${NAME} AS ordered_by FROM invex.fn_restock($2) r LEFT JOIN invex.users u ON u.id = r.ordered_by WHERE r.product_id = $1`,
  [productId, locationId])).rows[0];

const ORDER = 'id, product_id, location_id, quantity, received, expected_date::text AS expected_date, ordered_at, status, closed_at';

const add = async (client, { product_id, location_id, quantity, expected_date, userId }) => (await client.query(
  `INSERT INTO invex.restock_orders (product_id, location_id, quantity, expected_date, ordered_by) VALUES ($1, $2, $3, $4, $5) RETURNING ${ORDER}`,
  [product_id, location_id, quantity, expected_date, userId])).rows[0];

/** Closes an open order: it, or the rest of it, will not come. Returns it, null when it was closed already, undefined when there is none. */
async function cancel(client, id) {
  const { rows: [order] } = await client.query('SELECT status FROM invex.restock_orders WHERE id = $1 FOR UPDATE', [id]);
  if (order?.status !== 'open') return order && null;
  return (await client.query(`UPDATE invex.restock_orders SET status = 'cancelled', closed_at = now() WHERE id = $1 RETURNING ${ORDER}`, [id])).rows[0];
}

/**
 * Pieces came in with stock in `orderId`: they fill the open orders of that product at that site, the oldest first. What
 * arrived before an order was placed is not part of it. `lines`: [{ product_id, quantity }]. The caller holds the stock rows.
 */
async function receive(client, orderId, locationId, madeAt, lines) {
  const left = new Map();
  for (const { product_id, quantity } of lines) left.set(product_id, (left.get(product_id) ?? 0) + quantity);
  const { rows: open } = await client.query(
    `SELECT id, product_id, quantity - received AS missing FROM invex.open_restock_orders
      WHERE location_id = $1 AND product_id = ANY($2::int[]) AND ordered_at <= $3
      ORDER BY product_id, ordered_at, id FOR UPDATE`, [locationId, [...left.keys()], madeAt]);
  const filled = open.map(({ id, product_id, missing }) => {
    const quantity = Math.min(missing, left.get(product_id));
    left.set(product_id, left.get(product_id) - quantity);
    return { id, quantity };
  }).filter((o) => o.quantity > 0);
  if (!filled.length) return;
  await client.query(
    `WITH x AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(id int, quantity int)),
          noted AS (INSERT INTO invex.restock_receipts (restock_order_id, order_id, quantity) SELECT id, $1, quantity FROM x)
     UPDATE invex.restock_orders o
        SET received = o.received + x.quantity,
            status = CASE WHEN o.received + x.quantity = o.quantity THEN 'arrived' ELSE 'open' END,
            closed_at = CASE WHEN o.received + x.quantity = o.quantity THEN now() END
       FROM x WHERE o.id = x.id`, [orderId, JSON.stringify(filled)]);
}

/** Stock in `orderId` is undone: what it filled is still to come, and the orders it closed are open again. A cancelled order stays cancelled. */
const giveBack = (client, orderId) => client.query(
  `WITH back AS (DELETE FROM invex.restock_receipts WHERE order_id = $1 RETURNING restock_order_id AS id, quantity)
   UPDATE invex.restock_orders o
      SET received = o.received - back.quantity,
          status = CASE o.status WHEN 'arrived' THEN 'open' ELSE o.status END,
          closed_at = CASE o.status WHEN 'cancelled' THEN o.closed_at END
     FROM back WHERE o.id = back.id`, [orderId]);

/**
 * Levels that fit what is used: `low` days of use is low, `fill` days is full, from the last `days` days, or since the product
 * first came in or went out at that site. Only where they differ from the levels there are: { data }. With fewer than `least`
 * days there is none yet, and `waiting` says from which day there will be.
 */
const suggestions = async (locationId, today, { days, least, low, fill }) => {
  const { rows } = await query(
    `WITH moves AS (
       SELECT i.product_id, site.id AS location_id, i.quantity, o.order_type = 'OUT' AND o.reason = 'used' AS used,
              (COALESCE(o.made_at, o.order_date::timestamptz) AT TIME ZONE 'Asia/Manila')::date AS day
         FROM invex.orders o
         JOIN invex.order_items i ON i.order_id = o.id AND NOT i.is_deleted
        CROSS JOIN LATERAL (VALUES (o.source_location_id), (o.destination_location_id)) site(id)
        WHERE NOT o.is_deleted AND site.id IS NOT NULL AND ($1::int IS NULL OR site.id = $1)),
     in_use AS (
       SELECT product_id, location_id, min(day) AS since, LEAST($2::date - min(day), $3::int) AS days,
              sum(quantity) FILTER (WHERE used AND day > $2::date - $3::int AND day <= $2::date) AS used
         FROM moves GROUP BY 1, 2),
     fitting AS (
       SELECT *, LEAST(ceil(used * $5::numeric / NULLIF(days, 0)), ${MAX_INT})::int AS suggested_low, LEAST(ceil(used * $6::numeric / NULLIF(days, 0)), ${MAX_INT})::int AS suggested_fill
         FROM in_use WHERE used > 0)
     SELECT ${PRODUCT}, f.location_id, l.name AS location_name, COALESCE(ps.low_level, 0) AS low_level, COALESCE(ps.fill_level, 0) AS fill_level,
            f.suggested_low, f.suggested_fill, f.used::float8 AS used, CASE WHEN f.days < $4 THEN (f.since + $4::int)::text END AS ready_on
       FROM fitting f
       JOIN invex.active_products p ON p.id = f.product_id
       JOIN invex.active_locations l ON l.id = f.location_id
       LEFT JOIN invex.product_stock ps ON ps.product_id = f.product_id AND ps.location_id = f.location_id
       ${photoModel.JOIN}
      WHERE f.days < $4 OR (COALESCE(ps.low_level, 0), COALESCE(ps.fill_level, 0)) IS DISTINCT FROM (f.suggested_low, f.suggested_fill)
      ORDER BY l.name, l.id, p.name, p.strength, p.id`, [locationId, today, days, least, low, fill]);
  return {
    data: rows.filter((r) => !r.ready_on).map(({ ready_on, ...r }) => r),
    waiting: rows.filter((r) => r.ready_on).map(({ product, location_id, location_name, ready_on }) => ({ product, location_id, location_name, ready_on })),
  };
};

module.exports = { list, openOrders, waiting, unsent, claim, finish, stateOf, add, cancel, receive, giveBack, suggestions };
