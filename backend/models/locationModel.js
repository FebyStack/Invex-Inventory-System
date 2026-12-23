const { query } = require('../src/config/db');
const { known } = require('./countModel');

// open_time and close_time are Manila clock times: the restock notifications go out between them.
const COLUMNS = `id, name, code, address_line, barangay, city, province, postal_code, type, color, created_at,
     to_char(open_time, 'HH24:MI') AS open_time, to_char(close_time, 'HH24:MI') AS close_time, daily_counts`;

/**
 * Get all active locations.
 */
const getAllLocations = async () => {
  const result = await query(
    `SELECT ${COLUMNS}
     FROM invex.locations
     WHERE is_deleted = FALSE
     ORDER BY created_at DESC`
  );
  return result.rows;
};

/**
 * Get a single active location by ID.
 */
const getLocationById = async (id) => {
  const result = await query(
    `SELECT ${COLUMNS}
     FROM invex.locations
     WHERE id = $1 AND is_deleted = FALSE`,
    [id]
  );
  return result.rows[0] || null;
};

/**
 * Create a new location.
 */
const createLocation = async ({
  name,
  code,
  address_line,
  barangay,
  city,
  province,
  postal_code,
  type,
  color,
  open_time,
  close_time,
  daily_counts,
}) => {
  const result = await query(
    `INSERT INTO invex.locations (name, code, address_line, barangay, city, province, postal_code, type, color, open_time, close_time, daily_counts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::time, '09:00'), COALESCE($11::time, '18:00'), COALESCE($12::int, 5))
     RETURNING ${COLUMNS}`,
    [name, code, address_line, barangay, city, province, postal_code, type, color, open_time, close_time, daily_counts]
  );
  return result.rows[0];
};

/** Are these the ids of active sites, every one? */
const allActive = async (client, ids) => (await client.query(
  'SELECT count(*)::int AS n FROM invex.active_locations WHERE id = ANY($1::int[])', [ids])).rows[0].n === new Set(ids).size;

/**
 * Check whether a location code already exists.
 */
const locationCodeExists = async (code) => {
  const result = await query(
    `SELECT id
     FROM invex.locations
     WHERE code = $1
     LIMIT 1`,
    [code]
  );
  return result.rowCount > 0;
};

/**
 * Update an existing active location.
 */
const updateLocation = async (
  id,
  { name, code, address_line, barangay, city, province, postal_code, type, color, open_time, close_time, daily_counts }
) => {
  const fields = [];
  const values = [];
  let idx = 1;

  const columns = {
    name,
    code,
    address_line,
    barangay,
    city,
    province,
    postal_code,
    type,
    color,
    open_time,
    close_time,
    daily_counts,
  };

  for (const [col, val] of Object.entries(columns)) {
    if (val !== undefined) {
      fields.push(`${col} = $${idx++}`);
      values.push(val);
    }
  }

  if (fields.length === 0) return null;

  values.push(id);

  const result = await query(
    `UPDATE invex.locations SET ${fields.join(', ')}
     WHERE id = $${idx} AND is_deleted = FALSE
     RETURNING ${COLUMNS}`,
    values
  );
  return result.rows[0] || null;
};

/**
 * Get aggregated stock summary for every active location plus a global row. `locationId` keeps both to one site.
 * Returns: [{ id, name, code, color, city, region, type, units, skus, low, out, value }]
 *
 * The first row is the "all" aggregate. `units` sums quantity across every
 * location, expired ones too. `low` counts what is on the restock list with some left, `out` what has nothing to use; the global row adds
 * the sites up.
 * `skus` is the count of distinct products with at least one unit at that
 * location (or distinct active products for the global row).
 * `value` is sum of qty * unit_price.
 */
const getLocationSummary = async (locationId, hide = false) => {
  const perLocResult = await query(
    `WITH stock AS (
       SELECT ps.location_id,
              ps.product_id,
              ps.on_hand AS quantity,
              ps.usable,
              p.unit_price,
              r.product_id AS listed
       FROM invex.vw_usable_stock ps
       JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
       LEFT JOIN invex.fn_restock($1) r ON r.product_id = ps.product_id AND r.location_id = ps.location_id
       WHERE ${known('ps', '$2')}
     )
     SELECT l.id, l.name, l.code, l.color, l.type,
            l.address_line AS city, l.province AS region,
            COALESCE(SUM(s.quantity), 0)::bigint AS units,
            COUNT(DISTINCT CASE WHEN s.quantity > 0 THEN s.product_id END)::int AS skus,
            COUNT(CASE WHEN s.listed IS NOT NULL AND s.usable > 0 THEN 1 END)::int AS low,
            COUNT(CASE WHEN s.usable = 0 THEN 1 END)::int AS out_of_stock,
            COALESCE(SUM(s.quantity * s.unit_price), 0)::numeric AS value
     FROM invex.locations l
     LEFT JOIN stock s ON s.location_id = l.id
     WHERE l.is_deleted = FALSE AND ($1::int IS NULL OR l.id = $1)
     GROUP BY l.id
     ORDER BY l.created_at DESC`,
    [locationId, hide]
  );

  const globalResult = await query(
    `WITH per_product AS (
       SELECT p.id, p.unit_price,
              COALESCE(SUM(ps.quantity), 0)::bigint AS qty
       FROM invex.products p
       LEFT JOIN invex.product_stock ps ON ps.product_id = p.id
       WHERE p.is_deleted = FALSE AND ($1::int IS NULL OR ps.location_id = $1) AND ${known('ps', '$2')}
       GROUP BY p.id
     )
     SELECT COALESCE(SUM(qty), 0)::bigint AS units,
            COUNT(*)::int AS skus,
            COALESCE(SUM(qty * unit_price), 0)::numeric AS value
     FROM per_product`,
    [locationId, hide]
  );

  const g = globalResult.rows[0];
  const locations = perLocResult.rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    color: r.color,
    city: r.city,
    region: r.region,
    type: r.type,
    units: Number(r.units),
    skus: Number(r.skus),
    low: Number(r.low),
    out: Number(r.out_of_stock),
    value: Number(r.value),
  }));

  return {
    global: {
      id: 'all',
      name: 'All sites',
      code: 'GLOBAL',
      color: '#5EEAD4',
      city: 'Global view',
      region: '—',
      units: Number(g.units),
      skus: Number(g.skus),
      low: locations.reduce((sum, loc) => sum + loc.low, 0),
      out: locations.reduce((sum, loc) => sum + loc.out, 0),
      value: Number(g.value),
    },
    locations,
  };
};

/**
 * Get all products with their per-location stock (matrix) plus a total. `locationId` counts one site only.
 * Returns: [{ id, name, sku, category_name, unit_price, total, by_location: { [location_id]: quantity },
 *             levels: { [location_id]: { low_level, fill_level } } }]
 */
const getInventoryMatrix = async (locationId) => {
  const result = await query(
    `SELECT p.id, invex.fn_product_label(p.name, p.strength) AS name, p.sku, p.unit_price, p.track_expiry,
            c.name AS category_name,
            COALESCE(json_object_agg(ps.location_id, ps.quantity)
                     FILTER (WHERE ps.location_id IS NOT NULL), '{}') AS by_location,
            COALESCE(json_object_agg(ps.location_id, json_build_object('low_level', ps.low_level, 'fill_level', ps.fill_level))
                     FILTER (WHERE ps.location_id IS NOT NULL), '{}') AS levels,
            COALESCE(SUM(ps.quantity), 0)::bigint AS total
     FROM invex.products p
     LEFT JOIN invex.categories c ON p.category_id = c.id
     LEFT JOIN invex.product_stock ps ON ps.product_id = p.id AND ($1::int IS NULL OR ps.location_id = $1)
     WHERE p.is_deleted = FALSE
     GROUP BY p.id, c.name
     ORDER BY p.name, p.strength`,
    [locationId]
  );
  return result.rows.map((r) => ({
    id: r.id,
    name: r.name,
    sku: r.sku,
    category_name: r.category_name,
    unit_price: Number(r.unit_price),
    track_expiry: r.track_expiry,
    total: Number(r.total),
    by_location: r.by_location,
    levels: r.levels,
  }));
};

/** What still belongs to a site. Locks the site first, so nothing new arrives until the transaction ends. Null: no such site. */
const countInUse = async (client, id) => {
  const { rows } = await client.query('SELECT 1 FROM invex.locations WHERE id = $1 AND is_deleted = FALSE FOR UPDATE', [id]);
  if (!rows.length) return null;
  return (await client.query(
    `SELECT (SELECT COUNT(*)::int FROM invex.users WHERE location_id = $1 AND is_deleted = FALSE AND disabled_at IS NULL) AS accounts,
            (SELECT COUNT(*)::int FROM invex.devices WHERE location_id = $1 AND revoked_at IS NULL) AS devices,
            (SELECT COUNT(DISTINCT product_id)::int FROM invex.product_stock WHERE location_id = $1 AND quantity > 0) AS products,
            (SELECT COUNT(*)::int FROM invex.restock_orders WHERE location_id = $1 AND status = 'open') AS orders,
            (SELECT COUNT(*)::int FROM invex.transfers WHERE $1 IN (from_location_id, to_location_id) AND status IN ('requested', 'in_transit', 'short', 'cancelling')) AS transfers,
            (SELECT COUNT(*)::int FROM invex.stock_reviews WHERE location_id = $1 AND status = 'waiting') AS reviews`, [id])).rows[0];
};

/**
 * Lightweight name lookup. Does not filter on is_deleted — used by export
 * filename helpers that just need the latest known name for a given id.
 */
const getNameById = async (id) => {
  const result = await query(
    `SELECT name FROM invex.locations WHERE id = $1`,
    [id]
  );
  return result.rows[0]?.name || null;
};

/**
 * Soft-delete a location.
 */
const softDeleteLocation = async (client, id) => {
  const result = await client.query(
    `UPDATE invex.locations SET is_deleted = TRUE
     WHERE id = $1 AND is_deleted = FALSE
     RETURNING id, color`,
    [id]
  );
  return result.rows[0] || null;
};

module.exports = {
  getAllLocations,
  getLocationById,
  getNameById,
  createLocation,
  allActive,
  locationCodeExists,
  updateLocation,
  softDeleteLocation,
  countInUse,
  getLocationSummary,
  getInventoryMatrix,
};
