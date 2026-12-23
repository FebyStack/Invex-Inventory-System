const { query } = require('../src/config/db');

// Every list below takes a `locationId` that keeps it to one site; null means every site.

/**
 * Get all active product batches. One without a date and without pieces is none: they are all in lots with their date.
 */
const getAllBatches = async (locationId) => {
  const result = await query(
    `SELECT pb.id, pb.product_id, pb.location_id, pb.batch_no, pb.quantity, 
            pb.expiry_date, pb.expiry_date::text AS expiry, pb.received_date, pb.created_at,
            invex.fn_product_label(p.name, p.strength) AS product_name,
            p.sku,
            l.name AS location_name
     FROM invex.product_batches pb
     JOIN invex.products p ON pb.product_id = p.id
     JOIN invex.locations l ON pb.location_id = l.id
     WHERE pb.is_deleted = FALSE AND p.is_deleted = FALSE AND ($1::int IS NULL OR pb.location_id = $1)
       AND (pb.expiry_date IS NOT NULL OR pb.quantity > 0)
     ORDER BY pb.created_at DESC`,
    [locationId]
  );
  return result.rows;
};

/**
 * Get a single active batch by ID.
 */
const getBatchById = async (id) => {
  const result = await query(
    `SELECT pb.id, pb.product_id, pb.location_id, pb.batch_no, pb.quantity, 
            pb.expiry_date, pb.expiry_date::text AS expiry, pb.received_date, pb.created_at,
            invex.fn_product_label(p.name, p.strength) AS product_name,
            p.sku,
            l.name AS location_name
     FROM invex.product_batches pb
     JOIN invex.products p ON pb.product_id = p.id
     JOIN invex.locations l ON pb.location_id = l.id
     WHERE pb.id = $1 AND pb.is_deleted = FALSE AND p.is_deleted = FALSE`,
    [id]
  );
  return result.rows[0] || null;
};

/** Gives a lot another date and name; a deleted lot of that name makes room. The caller holds the stock row. */
const changeExpiry = async (client, { id, product_id, location_id, batch_no, expiry_date }) => {
  await client.query(
    `UPDATE invex.product_batches SET batch_no = left(batch_no, 38) || ' #' || id
      WHERE product_id = $1 AND location_id = $2 AND batch_no = $3 AND is_deleted`, [product_id, location_id, batch_no]);
  await client.query('UPDATE invex.product_batches SET batch_no = $2, expiry_date = $3 WHERE id = $1', [id, batch_no, expiry_date]);
};

/**
 * Moves pieces of a lot to the lot of that name and date at the same site (invex.fn_lot_for) and returns its id; with `all` also the
 * labels of its boxes and the write-offs that wait. The caller holds the stock row.
 */
const movePieces = async (client, { id, product_id, location_id, batch_no, expiry_date, quantity, all }) => {
  const { rows: [{ to }] } = await client.query('SELECT invex.fn_lot_for($1, $2, $3, $4) AS to', [product_id, location_id, batch_no, expiry_date]);
  await client.query('UPDATE invex.product_batches SET quantity = quantity + CASE id WHEN $1 THEN -$3::int ELSE $3 END WHERE id IN ($1, $2)', [id, to, quantity]);
  if (all) {
    await client.query(`UPDATE invex.box_labels SET batch_id = $2 WHERE batch_id = $1 AND status = 'in_stock'`, [id, to]);
    await client.query(`UPDATE invex.stock_reviews SET batch_id = $2 WHERE batch_id = $1 AND kind = 'write_off' AND status = 'waiting'`, [id, to]);
  }
  return to;
};

/**
 * Get batches expiring within a specified number of days.
 */
const getExpiringBatches = async (days, locationId) => {
  const result = await query(
    // The function also returns expired and empty batches; this page wants only those still to come, with stock.
    `SELECT id, product_id, location_id, batch_no, quantity, expiry_date, received_date, created_at,
            product_name, sku, location_name
     FROM invex.fn_get_expiring_batches($1::int, $2)
     WHERE quantity > 0 AND expiry_date >= (now() AT TIME ZONE 'Asia/Manila')::date
     ORDER BY expiry_date ASC`,
    [days, locationId]
  );
  return result.rows;
};

/** Expired lots that still have pieces, the oldest first: `reported` of them wait to be written off, `left` is the rest. */
const getExpiredBatches = async (locationId) => (await query(
  `SELECT b.*, b.quantity - b.reported AS left
     FROM (SELECT pb.id, pb.product_id, pb.location_id, pb.batch_no, pb.expiry_date::text AS expiry, pb.quantity,
                  LEAST(pb.quantity, (SELECT COALESCE(sum(r.quantity), 0) FROM invex.stock_reviews r WHERE r.batch_id = pb.id AND r.kind = 'write_off' AND r.status = 'waiting'))::int AS reported,
                  invex.fn_product_label(p.name, p.strength) AS product_name, p.sku, l.name AS location_name
             FROM invex.product_batches pb JOIN invex.active_products p ON p.id = pb.product_id JOIN invex.active_locations l ON l.id = pb.location_id
            WHERE NOT pb.is_deleted AND pb.quantity > 0 AND pb.expiry_date < (now() AT TIME ZONE 'Asia/Manila')::date AND ($1::int IS NULL OR pb.location_id = $1)) b
    ORDER BY b.expiry, b.id`, [locationId])).rows;

/**
 * Count batches expiring within the given window that still have stock.
 */
const countExpiringWithStock = async (days, locationId) => {
  const result = await query(
    `SELECT COUNT(*)::int AS expiring_count
     FROM invex.product_batches
     WHERE is_deleted = FALSE
       AND quantity > 0
       AND expiry_date BETWEEN (now() AT TIME ZONE 'Asia/Manila')::date AND (now() AT TIME ZONE 'Asia/Manila')::date + $1::int
       AND ($2::int IS NULL OR location_id = $2)`,
    [days, locationId]
  );
  return result.rows[0].expiring_count;
};

/**
 * Return the top-N batches still holding stock, ordered by soonest expiry.
 * Used by the dashboard "most urgent" tile.
 */
const getMostUrgentBatches = async (limit, locationId) => {
  const result = await query(
    `SELECT pb.id, pb.batch_no, pb.quantity, pb.expiry_date,
            invex.fn_product_label(p.name, p.strength) AS product_name,
            p.sku,
            l.name AS location_name
     FROM invex.product_batches pb
     JOIN invex.products p ON pb.product_id = p.id
     JOIN invex.locations l ON pb.location_id = l.id
     WHERE pb.is_deleted = FALSE
       AND pb.quantity > 0
       AND pb.expiry_date IS NOT NULL
       AND ($2::int IS NULL OR pb.location_id = $2)
     ORDER BY pb.expiry_date ASC
     LIMIT $1`,
    [limit, locationId]
  );
  return result.rows;
};

module.exports = {
  getAllBatches,
  getBatchById,
  changeExpiry,
  movePieces,
  getExpiringBatches,
  getExpiredBatches,
  countExpiringWithStock,
  getMostUrgentBatches,
};
