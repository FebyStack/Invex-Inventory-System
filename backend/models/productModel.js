const { query } = require('../src/config/db');

/**
 * Get all active products with optional filters.
 * Joins category and supplier names for display.
 * With location_id: only products ever stocked at that site, with its quantity (location_stock) and earliest expiry.
 * @param {object} filters - { search, category_id, supplier_id, location_id }
 */
const getAllProducts = async ({ search, category_id, supplier_id, location_id } = {}) => {
  const conditions = ['p.is_deleted = FALSE'];
  const values = [location_id || null];
  let idx = 2;

  if (search) {
    conditions.push(`(p.name ILIKE $${idx} OR p.sku ILIKE $${idx})`);
    values.push(`%${search}%`);
    idx++;
  }
  if (category_id) {
    conditions.push(`p.category_id = $${idx++}`);
    values.push(category_id);
  }
  if (supplier_id) {
    conditions.push(`p.supplier_id = $${idx++}`);
    values.push(supplier_id);
  }
  if (location_id) conditions.push('stock.quantity IS NOT NULL');

  const result = await query(
    `SELECT p.id, p.name, p.sku, p.unit_of_measure, p.unit_price,
            p.reorder_level, p.track_expiry, p.notes,
            p.category_id, c.name AS category_name,
            p.supplier_id, s.name AS supplier_name,
            COALESCE(stock.quantity, 0) AS ${location_id ? 'location_stock' : 'total_stock'},
            (SELECT pb.expiry_date
               FROM invex.product_batches pb
              WHERE pb.product_id = p.id
                AND pb.is_deleted = FALSE
                AND ($1::int IS NULL OR pb.location_id = $1)
              ORDER BY (pb.quantity > 0) DESC, pb.expiry_date ASC
              LIMIT 1) AS earliest_expiry,
            p.created_at
     FROM invex.products p
     LEFT JOIN invex.categories c ON p.category_id = c.id
     LEFT JOIN invex.suppliers  s ON p.supplier_id = s.id
     LEFT JOIN (SELECT product_id, SUM(quantity)::bigint AS quantity
                  FROM invex.product_stock
                 WHERE $1::int IS NULL OR location_id = $1
                 GROUP BY product_id) stock ON stock.product_id = p.id
     WHERE ${conditions.join(' AND ')}
     ORDER BY p.created_at DESC`,
    values
  );
  return result.rows;
};

/**
 * Get a single active product by ID with category and supplier names.
 * total_stock and the first expiry date count every site, or only `locationId`.
 */
const getProductById = async (id, locationId = null) => {
  const result = await query(
    `SELECT p.id, p.name, p.sku, p.unit_of_measure, p.unit_price,
            p.reorder_level, p.track_expiry, p.notes,
            p.category_id, c.name AS category_name,
            p.supplier_id, s.name AS supplier_name,
            COALESCE((SELECT SUM(ps.quantity) FROM invex.product_stock ps
                       WHERE ps.product_id = p.id AND ($2::int IS NULL OR ps.location_id = $2)), 0) AS total_stock,
            (SELECT pb.expiry_date::text
               FROM invex.product_batches pb
              WHERE pb.product_id = p.id
                AND pb.batch_no LIKE 'INIT-%'
                AND ($2::int IS NULL OR pb.location_id = $2)
              ORDER BY pb.created_at ASC
              LIMIT 1) AS initial_expiry_date,
            p.created_at
     FROM invex.products p
     LEFT JOIN invex.categories c ON p.category_id = c.id
     LEFT JOIN invex.suppliers  s ON p.supplier_id = s.id
     WHERE p.id = $1 AND p.is_deleted = FALSE`,
    [id, locationId]
  );
  return result.rows[0] || null;
};

/**
 * The next free code: P-00001, P-00002, … (deleted products keep theirs).
 * Give the client of a create's transaction: the lock then holds until it commits, so creates take turns.
 */
const getNextCode = async (client) => {
  if (client) await client.query("SELECT pg_advisory_xact_lock(hashtext('invex.products.sku'))");
  const { rows } = await (client || { query }).query(
    `SELECT COALESCE(MAX(substring(UPPER(sku) FROM '^P-([0-9]{1,9})$')::int), 0) + 1 AS n FROM invex.products`);
  return `P-${String(rows[0].n).padStart(5, '0')}`;
};

/**
 * True when another product (deleted ones keep theirs) has this code, whatever the capitals. A product that already has
 * it keeps it: older data may hold two codes that differ only in capitals. Checked here because an index could not be
 * added to such data.
 */
const codeTaken = async (sku, exceptId = null, client = { query }) => (await client.query(
  `SELECT 1 FROM invex.products
    WHERE LOWER(sku) = LOWER($1) AND id IS DISTINCT FROM $2
      AND NOT EXISTS (SELECT 1 FROM invex.products own WHERE own.id = $2 AND LOWER(own.sku) = LOWER($1))`,
  [sku, exceptId])).rows.length > 0;

/**
 * Create a new product.
 * @param {object} data - { name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure }
 */
const createProduct = async ({
  name,
  sku,
  category_id,
  supplier_id,
  unit_price,
  reorder_level,
  track_expiry,
  unit_of_measure,
  notes,
}, dbClient) => {
  const executeQuery = dbClient ? dbClient.query.bind(dbClient) : query;

  const result = await executeQuery(
    `INSERT INTO invex.products (name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure, notes, created_at`,
    [
      name,
      sku,
      category_id,
      supplier_id,
      unit_price,
      reorder_level ?? 0,
      track_expiry ?? false,
      unit_of_measure ?? 'pcs',
      notes ?? null,
    ]
  );
  return result.rows[0];
};

/**
 * Update an existing active product. Only updates provided fields.
 */
const updateProduct = async (
  id,
  { name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure, notes }
) => {
  const fields = [];
  const values = [];
  let idx = 1;

  const columns = {
    name,
    sku,
    category_id,
    supplier_id,
    unit_price,
    reorder_level,
    track_expiry,
    unit_of_measure,
    notes,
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
    `UPDATE invex.products SET ${fields.join(', ')}
     WHERE id = $${idx} AND is_deleted = FALSE
     RETURNING id, name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure, notes, created_at`,
    values
  );
  return result.rows[0] || null;
};

/** Just a product's name or code, where loading the full row would be wasteful (activity log, order reference). */
const getProductName = async (id, client) =>
  (await client.query('SELECT name FROM invex.products WHERE id = $1', [id])).rows[0]?.name;
const getProductCode = async (id, client) =>
  (await client.query('SELECT sku FROM invex.products WHERE id = $1', [id])).rows[0]?.sku;

/**
 * Find an active product by case-insensitive name match. Used by the
 * import flow to merge identical product names instead of duplicating them.
 */
const findActiveByName = async (name, dbClient) => {
  const executeQuery = dbClient ? dbClient.query.bind(dbClient) : query;
  const result = await executeQuery(
    `SELECT id, sku FROM invex.products
     WHERE TRIM(LOWER(name)) = TRIM(LOWER($1))
       AND is_deleted = FALSE
     LIMIT 1`,
    [name]
  );
  return result.rows[0] || null;
};

/**
 * Update the writable subset of fields used by the import flow when an
 * incoming row matches an existing product. Existing values are preserved
 * if the corresponding parameter is null/undefined.
 */
const applyImportUpdate = async (client, id, { unit_price, unit_of_measure, reorder_level, track_expiry }) => {
  await client.query(
    `UPDATE invex.products
     SET unit_price = COALESCE($1, unit_price),
         unit_of_measure = COALESCE($2, unit_of_measure),
         reorder_level = COALESCE($3, reorder_level),
         track_expiry = CASE WHEN $4 = TRUE THEN TRUE ELSE track_expiry END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $5`,
    [unit_price, unit_of_measure, reorder_level, track_expiry, id]
  );
};

/**
 * Insert a product row and return the new id. Skips the `*` columns the
 * regular createProduct returns — used by the import flow which only needs
 * the id afterward.
 */
const insertProductMinimal = async (client, { name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure, notes }) => {
  const result = await client.query(
    `INSERT INTO invex.products
       (name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [name, sku, category_id, supplier_id, unit_price, reorder_level, track_expiry, unit_of_measure || 'pcs', notes ?? null]
  );
  return result.rows[0];
};

/**
 * Insert a product_batches row for an initial expiry tracker. Used by
 * product creation/import when track_expiry is on.
 */
const insertInitialBatch = async (client, { product_id, location_id, sku, expiry_date, quantity = 0 }) => {
  await client.query(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
     VALUES ($1, $2, $3, $4, $5)`,
    [product_id, location_id, 'INIT-' + sku, quantity, expiry_date]
  );
};

/**
 * Return the id of an existing INIT-* batch for a product, if any.
 */
const findInitBatchByProduct = async (product_id) => {
  const result = await query(
    `SELECT id FROM invex.product_batches
     WHERE product_id = $1 AND batch_no LIKE 'INIT-%'
     LIMIT 1`,
    [product_id]
  );
  return result.rows[0] || null;
};

/**
 * Update the expiry_date on all INIT-* batches for a product.
 */
const updateInitBatchExpiry = async (product_id, expiry_date) => {
  await query(
    `UPDATE invex.product_batches
     SET expiry_date = $1
     WHERE product_id = $2 AND batch_no LIKE 'INIT-%'`,
    [expiry_date, product_id]
  );
};

/**
 * Insert an INIT batch using a SKU pulled from the products row inline —
 * used by updateProduct when no INIT batch yet exists. It holds the stock there that no other batch covers.
 */
const insertInitialBatchFromProductSku = async (product_id, location_id, expiry_date) => {
  await query(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
     VALUES ($1, $2, 'INIT-' || (SELECT sku FROM invex.products WHERE id = $1),
             GREATEST(0,
               COALESCE((SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2), 0)
               - COALESCE((SELECT SUM(quantity) FROM invex.product_batches
                            WHERE product_id = $1 AND location_id = $2 AND is_deleted = FALSE), 0)),
             $3)`,
    [product_id, location_id, expiry_date]
  );
};

/**
 * Pre-flight: fetch ids of all active categories/suppliers/locations so the
 * import flow can validate every row before opening a transaction.
 */
const getActiveImportReferenceIds = async () => {
  const [catRes, supRes, locRes] = await Promise.all([
    query('SELECT id FROM invex.categories WHERE is_deleted = false'),
    query('SELECT id FROM invex.suppliers WHERE is_deleted = false'),
    query('SELECT id FROM invex.locations WHERE is_deleted = false'),
  ]);
  return {
    categoryIds: catRes.rows.map((r) => r.id),
    supplierIds: supRes.rows.map((r) => r.id),
    locationIds: locRes.rows.map((r) => r.id),
  };
};

module.exports = {
  getAllProducts,
  getProductById,
  getNextCode,
  codeTaken,
  createProduct,
  updateProduct,
  getProductName,
  getProductCode,
  findActiveByName,
  applyImportUpdate,
  insertProductMinimal,
  insertInitialBatch,
  findInitBatchByProduct,
  updateInitBatchExpiry,
  insertInitialBatchFromProductSku,
  getActiveImportReferenceIds,
};
