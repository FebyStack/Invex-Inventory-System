const { query } = require('../src/config/db');
const { manilaDate } = require('./askModel');
const { known, movedAll } = require('./countModel');

// The dashboard numbers take a `locationId` that keeps them to one site; null means every site.
const AT_SITE = (column) => `($1::int IS NULL OR ${column} = $1)`;
// The status of the transfer that movement `sm` is of, while nobody has counted it. Who works at every site may count it
// themselves, so for them (`blind`) the dashboard leaves its number out: they find it where they look it up.
const UNCOUNTED = `(SELECT t.status FROM invex.transfers t
         JOIN invex.transfer_items i ON i.transfer_id = t.id
         JOIN invex.transfer_lots x ON x.item_id = i.id
        WHERE sm.source_type IN ('TRANSFER_IN', 'TRANSFER_OUT') AND t.id = sm.source_id AND x.id = sm.movement_id AND t.received_at IS NULL
          AND sm.movement_date IN (t.sent_at::timestamp, t.back_at::timestamp))`;

/**
 * Active product count plus how many were added in the last 7 days. For one site: the products stocked there.
 */
const getTotalProducts = async (locationId) => {
  const result = await query(`
    SELECT
      COUNT(*)::int                                                          AS total,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int   AS added_7d
    FROM invex.active_products p
    WHERE $1::int IS NULL
       OR EXISTS (SELECT 1 FROM invex.product_stock ps WHERE ps.product_id = p.id AND ps.location_id = $1)
  `, [locationId]);
  return result.rows[0];
};

/**
 * How many are low (on the restock list with some left) and out (nothing to use), one per product and site. Nothing to use
 * is out even where the product has no levels. Keeps to `locationId` when given.
 */
const getStockStatusCounts = async (locationId) => {
  const result = await query(`
    SELECT
      COUNT(*) FILTER (WHERE r.usable > 0)::int    AS low_stock,
      COUNT(*) FILTER (WHERE ps.usable = 0)::int   AS out_of_stock
    FROM invex.active_products p
    JOIN invex.vw_usable_stock ps ON p.id = ps.product_id
    JOIN invex.active_locations l ON l.id = ps.location_id
    LEFT JOIN invex.fn_restock($1) r ON r.product_id = ps.product_id AND r.location_id = ps.location_id
    WHERE ${AT_SITE('ps.location_id')}
  `, [locationId]);
  return result.rows[0];
};

/**
 * Total inventory value across all stocked locations; with `hide` without what is still to be counted today.
 */
const getTotalInventoryValue = async (locationId, hide = false) => {
  const result = await query(`
    SELECT COALESCE(SUM(p.unit_price * ps.quantity), 0)::numeric AS total_value
    FROM invex.active_products p
    JOIN invex.product_stock ps ON p.id = ps.product_id
    WHERE ${AT_SITE('ps.location_id')} AND ${known('ps', '$2')}
  `, [locationId, hide]);
  return parseFloat(result.rows[0].total_value);
};

/**
 * Count of active locations.
 */
const getActiveLocationsCount = async (locationId) => {
  const result = await query(`
    SELECT COUNT(*)::int AS total FROM invex.active_locations WHERE ${AT_SITE('id')}
  `, [locationId]);
  return result.rows[0].total;
};

/**
 * Orders placed this week vs last week, for delta calculations.
 */
const getOrdersWeekComparison = async (locationId) => {
  const result = await query(`
    SELECT
      COUNT(*) FILTER (WHERE order_date >= NOW() - INTERVAL '7 days')::int                                                 AS this_week,
      COUNT(*) FILTER (WHERE order_date >= NOW() - INTERVAL '14 days' AND order_date < NOW() - INTERVAL '7 days')::int     AS last_week
    FROM invex.active_orders
    WHERE $1::int IS NULL OR $1 IN (source_location_id, destination_location_id)
  `, [locationId]);
  return result.rows[0];
};

/**
 * Latest stock movements (orders + adjustments + transfers), most recent first. With `hide`, here and below, a movement that took all there
 * was has no number (countModel.tookAll).
 */
const getRecentActivity = async (locationId, limit, hide = false, blind = false) => {
  const result = await query(
    `SELECT
       sm.movement_date,
       invex.fn_product_label(p.name, p.strength) AS product_name,
       p.sku,
       CASE WHEN c.uncounted IS NULL AND NOT ${movedAll('sm', '$4')} THEN sm.quantity_change END AS quantity_change,
       sm.source_type,
       (SELECT code FROM invex.reason_codes WHERE id = sm.reason_code_id) AS reason_code,
       c.uncounted,
       l.name AS location_name,
       COALESCE(NULLIF(u.full_name, ''), u.username) AS performed_by
     FROM invex.stock_movements sm
     CROSS JOIN LATERAL (SELECT CASE WHEN $3 THEN ${UNCOUNTED} END AS uncounted) c
     JOIN invex.products p ON sm.product_id = p.id
     JOIN invex.locations l ON sm.location_id = l.id
     LEFT JOIN invex.users u ON sm.user_id = u.id
     WHERE ${AT_SITE('sm.location_id')}
     ORDER BY sm.movement_date DESC, sm.source_type, sm.movement_id DESC, sm.location_id
     LIMIT $2`,
    [locationId, limit, blind, hide]
  );
  return result.rows;
};

/**
 * Pieces that can be used, by category; with `hide` without what is still to be counted today.
 */
const getStockByCategory = async (locationId, hide = false) => {
  const result = await query(`
    SELECT
      c.name AS category_name,
      c.color AS category_color,
      COALESCE(SUM(ps.usable), 0)::bigint AS total_quantity
    FROM invex.categories c
    LEFT JOIN invex.products p ON c.id = p.category_id AND p.is_deleted = FALSE
    LEFT JOIN invex.vw_usable_stock ps ON p.id = ps.product_id AND ${AT_SITE('ps.location_id')} AND ${known('ps', '$2')}
    WHERE c.is_deleted = FALSE
    GROUP BY c.id, c.name, c.color
    ORDER BY total_quantity DESC, c.name ASC
  `, [locationId, hide]);
  return result.rows;
};

/**
 * Daily in/out stock-movement series for the last `days` days. Uses
 * generate_series so zero-activity days still appear with zeros.
 */
const getStockMovementSeries = async (locationId, days, hide = false, blind = false) => {
  const result = await query(
    `
    WITH days AS (
      SELECT generate_series(
        ((now() AT TIME ZONE 'Asia/Manila')::date - ($2::int - 1) * INTERVAL '1 day')::date,
        (now() AT TIME ZONE 'Asia/Manila')::date,
        INTERVAL '1 day'
      )::date AS day
    ),
    moves AS (
      SELECT
        ${manilaDate('sm.movement_date')} AS day,
        SUM(GREATEST(sm.quantity_change, 0))::bigint  AS in_qty,
        SUM(GREATEST(-sm.quantity_change, 0))::bigint AS out_qty
      FROM invex.stock_movements sm
      WHERE ${manilaDate('sm.movement_date')} > (now() AT TIME ZONE 'Asia/Manila')::date - $2::int
        AND ${AT_SITE('sm.location_id')}
        AND NOT ($3 AND ${UNCOUNTED} IS NOT NULL) AND NOT ${movedAll('sm', '$4')}
      GROUP BY 1
    )
    SELECT
      d.day,
      COALESCE(m.in_qty, 0)::float8  AS in_qty,
      COALESCE(m.out_qty, 0)::float8 AS out_qty
    FROM days d
    LEFT JOIN moves m ON m.day = d.day
    ORDER BY d.day ASC
  `,
    [locationId, days, blind, hide]
  );
  return result.rows;
};

/**
 * Per-location low-stock rows. If `location_id` is supplied, the result is
 * scoped to that location; otherwise it spans every location.
 */
const getLowStock = async ({ location_id } = {}) => {
  const result = await query('SELECT * FROM invex.fn_get_low_stock($1)', [location_id || null]);
  return result.rows;
};

/**
 * Batches with pieces that expire within `days` days, and those that have expired. Optionally scoped to a location.
 */
const getExpiringBatches = async ({ days, location_id } = {}) => {
  const result = await query(
    `SELECT batch_no, sku, product_name, location_name, quantity, expiry_date, today, days_until_expiry
     FROM invex.fn_get_expiring_batches($1, $2) WHERE quantity > 0 ORDER BY expiry_date`,
    [days, location_id || null]
  );
  return result.rows;
};

/**
 * Per-location summary: distinct products with stock, total items, total value.
 */
const getStockSummary = async () => {
  const result = await query(`
    SELECT
      l.id as location_id,
      l.name as location_name,
      COUNT(DISTINCT p.id) FILTER (WHERE ps.quantity > 0) as total_unique_products,
      COALESCE(SUM(ps.quantity) FILTER (WHERE p.id IS NOT NULL), 0) as total_items,
      COALESCE(SUM(ps.quantity * p.unit_price) FILTER (WHERE p.id IS NOT NULL), 0) as total_value
    FROM invex.active_locations l
    LEFT JOIN invex.product_stock ps ON l.id = ps.location_id
    LEFT JOIN invex.active_products p ON ps.product_id = p.id
    GROUP BY l.id, l.name
    ORDER BY l.name ASC
  `);
  return result.rows;
};

/**
 * Stock movement log (orders, adjustments, transfers). Paged via
 * `limit` / `offset`; can be scoped to a location.
 */
const getMovementLog = async ({ limit = 100, offset = 0, location_id } = {}) => {
  const conditions = [];
  const values = [];
  let idx = 1;

  if (location_id) {
    conditions.push(`sm.location_id = $${idx++}`);
    values.push(location_id);
  }

  values.push(limit);
  const limitParam = idx++;
  values.push(offset);
  const offsetParam = idx++;

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const result = await query(`
    SELECT
      sm.movement_id,
      sm.movement_date,
      p.sku,
      invex.fn_product_label(p.name, p.strength) as product_name,
      sm.quantity_change,
      l.name as location_name,
      COALESCE(NULLIF(u.full_name, ''), u.username) as performed_by,
      sm.source_type,
      (SELECT code FROM invex.reason_codes WHERE id = sm.reason_code_id) AS reason_code,
      sm.notes
    FROM invex.stock_movements sm
    JOIN invex.products p ON sm.product_id = p.id
    JOIN invex.locations l ON sm.location_id = l.id
    LEFT JOIN invex.users u ON sm.user_id = u.id
    ${whereClause}
    ORDER BY sm.movement_date DESC, sm.source_type, sm.movement_id DESC, sm.location_id
    LIMIT $${limitParam} OFFSET $${offsetParam}
  `, values);
  return result.rows;
};

/**
 * Wide product export: every product, or those with a stock row at one site. The levels are the site's; for all sites only
 * where they are the same everywhere, so an import cannot give one site the levels of another (an empty cell changes nothing).
 */
const exportProducts = async ({ location_id } = {}) => {
  const result = await query(`
    SELECT
      p.id, p.name, p.strength, p.form, p.maker, p.sku,
      c.name as category_name,
      s.name as supplier_name,
      p.unit_price, levels.low_level, levels.fill_level,
      p.track_expiry, p.unit_of_measure,
      p.created_at
    FROM invex.active_products p
    LEFT JOIN invex.categories c ON p.category_id = c.id
    LEFT JOIN invex.suppliers s ON p.supplier_id = s.id
    LEFT JOIN (SELECT product_id, CASE WHEN MIN(low_level) = MAX(low_level) AND MIN(fill_level) = MAX(fill_level) THEN MIN(low_level) END AS low_level,
                      CASE WHEN MIN(low_level) = MAX(low_level) AND MIN(fill_level) = MAX(fill_level) THEN MIN(fill_level) END AS fill_level
                 FROM invex.product_stock WHERE ${AT_SITE('location_id')} GROUP BY product_id) levels ON levels.product_id = p.id
    WHERE $1::int IS NULL OR levels.product_id IS NOT NULL
    ORDER BY p.id ASC
  `, [location_id || null]);
  return result.rows;
};

/**
 * Per-location stock report with status labels.
 */
const exportStockReport = async ({ location_id } = {}) => {
  const result = await query(`
    SELECT
      p.sku,
      invex.fn_product_label(p.name, p.strength) as product_name,
      l.name as location_name,
      ps.quantity as current_stock,
      ps.low_level, ps.fill_level,
      CASE WHEN r.product_id IS NOT NULL THEN 'LOW STOCK' ELSE 'OK' END as status,
      ps.last_updated
    FROM invex.product_stock ps
    JOIN invex.active_products p ON ps.product_id = p.id
    JOIN invex.active_locations l ON ps.location_id = l.id
    LEFT JOIN invex.fn_restock($1) r ON r.product_id = ps.product_id AND r.location_id = ps.location_id
    WHERE ${AT_SITE('ps.location_id')}
    ORDER BY l.name ASC, p.name ASC, p.strength ASC
  `, [location_id || null]);
  return result.rows;
};

// What was lost, by day in Manila: damaged and expired pieces on the day they left the stock, and pieces lost on the way on the day an
// admin said so, at the site that sent them (they left its stock then: nothing moves again).
const WRITTEN_OFF = `
  SELECT ${manilaDate('sa.adjustment_date')} AS day, sa.location_id, lower(rc.code) AS reason, sa.quantity_change AS pieces
    FROM invex.stock_adjustments sa JOIN invex.reason_codes rc ON rc.id = sa.reason_code_id
   WHERE sa.is_deleted = FALSE AND sa.adjustment_type = 'DECREASE' AND rc.code IN ('DAMAGED', 'EXPIRED')
  UNION ALL
  SELECT (i.resolved_at AT TIME ZONE 'Asia/Manila')::date, t.from_location_id, 'lost', i.sent - i.received
    FROM invex.transfer_items i JOIN invex.transfers t ON t.id = i.transfer_id WHERE i.missing_outcome = 'lost'`;

/** What was lost in the last `months` months, this one included (WRITTEN_OFF). */
const getWriteOffs = async ({ location_id, months }) => (await query(`
    SELECT to_char(x.month, 'YYYY-MM') AS month, x.location_id, l.name AS location_name, x.reason, sum(x.pieces)::int AS pieces, count(*)::int AS records
      FROM (SELECT date_trunc('month', day) AS month, location_id, reason, pieces FROM (${WRITTEN_OFF}) w) x
      JOIN invex.locations l ON l.id = x.location_id
     WHERE ${AT_SITE('x.location_id')} AND x.month > date_trunc('month', (now() AT TIME ZONE 'Asia/Manila')::date) - make_interval(months => $2)
     GROUP BY x.month, x.location_id, l.name, x.reason
     ORDER BY x.month DESC, l.name, x.location_id, x.reason`, [location_id || null, months])).rows;

/**
 * Full movement log for export (no pagination). Optionally scoped to a location.
 */
const exportMovementLog = async ({ location_id, hide = false } = {}) => {
  const values = [hide];
  let whereClause = '';

  if (location_id) {
    whereClause = 'WHERE sm.location_id = $2';
    values.push(location_id);
  }

  const result = await query(`
    SELECT
      sm.movement_id,
      sm.movement_date,
      p.sku,
      invex.fn_product_label(p.name, p.strength) as product_name,
      CASE WHEN NOT ${movedAll('sm', '$1')} THEN sm.quantity_change END AS quantity_change,
      l.name as location_name,
      COALESCE(NULLIF(u.full_name, ''), u.username) as performed_by,
      sm.source_type,
      sm.notes
    FROM invex.stock_movements sm
    JOIN invex.products p ON sm.product_id = p.id
    JOIN invex.locations l ON sm.location_id = l.id
    LEFT JOIN invex.users u ON sm.user_id = u.id
    ${whereClause}
    ORDER BY sm.movement_date DESC, sm.source_type, sm.movement_id DESC, sm.location_id
  `, values);
  return result.rows;
};

/**
 * The sites from day `from` to day `to` in Manila, both included, without what was undone. In pieces: received (stock in), used and other
 * (stock out), written off (WRITTEN_OFF). `counts`: those that stand, and how many of them matched. `transfers`: received from or
 * at the site, and how many of them came with fewer pieces than were sent, whatever became of those later; none that took another back.
 */
const getSiteComparison = async (from, to) => (await query(`
  WITH moved AS (
    SELECT CASE o.order_type WHEN 'IN' THEN 'received' ELSE CASE o.reason WHEN 'other' THEN 'other' ELSE 'used' END END AS what,
           COALESCE(o.source_location_id, o.destination_location_id) AS location_id, i.quantity AS pieces,
           (COALESCE(o.made_at, o.order_date::timestamptz) AT TIME ZONE 'Asia/Manila')::date AS day
      FROM invex.orders o JOIN invex.order_items i ON i.order_id = o.id WHERE o.order_type IN ('IN', 'OUT') AND NOT o.is_deleted
    UNION ALL
    SELECT 'written_off', location_id, pieces, day FROM (${WRITTEN_OFF}) w)
  SELECT l.id AS location_id, l.name AS location_name, m.*, c.*, t.*
    FROM invex.active_locations l
   CROSS JOIN LATERAL (SELECT ${['received', 'used', 'other', 'written_off'].map((what) => `COALESCE(sum(pieces) FILTER (WHERE what = '${what}'), 0)::int AS ${what}`).join(', ')}
      FROM moved WHERE location_id = l.id AND day BETWEEN $1::date AND $2::date) m
   CROSS JOIN LATERAL (SELECT count(*)::int AS counts, count(*) FILTER (WHERE status = 'matched')::int AS counts_matched FROM invex.counts
      WHERE location_id = l.id AND status NOT IN ('refused', 'undone') AND (made_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $1::date AND $2::date) c
   CROSS JOIN LATERAL (SELECT count(*)::int AS transfers,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM invex.transfer_items i WHERE i.transfer_id = x.id AND i.received < i.sent))::int AS transfers_short
      FROM invex.transfers x WHERE l.id IN (x.from_location_id, x.to_location_id) AND x.reversal_of IS NULL
       AND (x.received_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $1::date AND $2::date) t
   ORDER BY l.name, l.id`, [from, to])).rows;

module.exports = {
  getTotalProducts,
  getStockStatusCounts,
  getTotalInventoryValue,
  getActiveLocationsCount,
  getOrdersWeekComparison,
  getRecentActivity,
  getStockByCategory,
  getStockMovementSeries,
  getLowStock,
  getExpiringBatches,
  getStockSummary,
  getMovementLog,
  getSiteComparison,
  getWriteOffs,
  exportProducts,
  exportStockReport,
  exportMovementLog,
};
