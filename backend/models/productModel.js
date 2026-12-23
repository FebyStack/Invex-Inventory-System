const { query } = require('../src/config/db');
const photoModel = require('./productPhotoModel');
const barcodeModel = require('./productBarcodeModel');
const activityLogModel = require('./activityLogModel');
const { HttpError } = require('../src/utils/transaction');
const { parseCode } = require('../src/utils/barcode');
const { sameStrength, normaliseStrength, normaliseName } = require('../src/utils/strength');
const { escapeLike, MAX_INT } = require('../src/utils/input');

const DETAILS = `p.strength, p.form, p.maker, p.is_controlled, COALESCE(photo.has_both, FALSE) AS has_photos, photo.version AS photo_version`;

/**
 * Get all active products with optional filters.
 * Joins category and supplier names for display.
 * With location_id: only products ever stocked at that site, with its quantity (location_stock), levels and earliest expiry;
 * without it the levels of every site are added up, as the stock is.
 * @param {object} filters - { search, category_id, supplier_id, location_id }
 */
const getAllProducts = async ({ search, category_id, supplier_id, location_id } = {}) => {
  const conditions = ['p.is_deleted = FALSE'];
  const values = [location_id || null];
  let idx = 2;

  if (search) {
    const text = String(search).trim();
    // Name and strength as one text without spaces: "250mg" finds "Dermavex 250 mg". A barcode only as a whole.
    conditions.push(`(replace(concat_ws(' ', p.name, p.strength), ' ', '') ILIKE $${idx} OR p.maker ILIKE $${idx + 1} OR p.sku ILIKE $${idx + 1}
      OR EXISTS (SELECT 1 FROM invex.product_barcodes b WHERE b.product_id = p.id AND b.code = $${idx + 2}))`);
    values.push(`%${escapeLike(text.replace(/\s+/g, ''))}%`, `%${escapeLike(text)}%`, parseCode(text).code);
    idx += 3;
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
            COALESCE(stock.low_level, 0) AS low_level, COALESCE(stock.fill_level, 0) AS fill_level, p.track_expiry, p.notes, ${DETAILS},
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
     ${photoModel.JOIN}
     LEFT JOIN (SELECT product_id, SUM(quantity)::bigint AS quantity,
                       LEAST(SUM(low_level), ${MAX_INT})::int AS low_level, LEAST(SUM(fill_level), ${MAX_INT})::int AS fill_level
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
 * total_stock, the levels per site and the first expiry date are of every site, or only of `locationId`.
 */
const getProductById = async (id, locationId = null) => {
  const result = await query(
    `SELECT p.id, p.name, p.sku, p.unit_of_measure, p.unit_price,
            p.track_expiry, p.notes, ${DETAILS},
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
            ${barcodeModel.LIST} AS barcodes,
            (SELECT COALESCE(json_agg(json_build_object('code', b.code, 'id', o.id, 'name', o.name, 'strength', o.strength) ORDER BY b.id, x.id), '[]')
               FROM invex.product_barcodes b JOIN invex.product_barcodes x ON x.code = b.code AND x.product_id <> b.product_id
               JOIN invex.active_products o ON o.id = x.product_id
              WHERE b.product_id = p.id) AS shared_barcodes,
            (SELECT COALESCE(json_agg(json_build_object('location_id', l.id, 'location_name', l.name, 'low_level', COALESCE(ps.low_level, 0),
                                                        'fill_level', COALESCE(ps.fill_level, 0)) ORDER BY l.name, l.id), '[]')
               FROM invex.active_locations l LEFT JOIN invex.product_stock ps ON ps.location_id = l.id AND ps.product_id = p.id
              WHERE $2::int IS NULL OR l.id = $2) AS levels,
            p.created_at
     FROM invex.products p
     LEFT JOIN invex.categories c ON p.category_id = c.id
     LEFT JOIN invex.suppliers  s ON p.supplier_id = s.id
     ${photoModel.JOIN}
     WHERE p.id = $1 AND p.is_deleted = FALSE`,
    [id, locationId]
  );
  return result.rows[0] || null;
};

/**
 * Lets products be saved one at a time until this transaction ends. Codes, names with strengths and barcodes are checked
 * against every other product, so two saves at once must not miss each other. Take it before any row.
 */
const lockCatalog = (client) => client.query("SELECT pg_advisory_xact_lock(hashtext('invex.products.sku'))");

/**
 * The next free code: P-00001, P-00002, … (deleted products keep theirs).
 * To save a product with it, call lockCatalog first.
 */
const getNextCode = async (client) => {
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

const COLUMNS = ['name', 'strength', 'form', 'maker', 'sku', 'category_id', 'supplier_id', 'unit_price',
  'unit_of_measure', 'track_expiry', 'is_controlled', 'notes', 'front_text', 'back_text'];
const given = (data) => COLUMNS.filter((column) => data[column] !== undefined);

/** Saves a new product: { id, name, sku }. A column left undefined gets the database's default. */
const createProduct = async (client, data) => {
  const columns = given(data);
  return (await client.query(
    `INSERT INTO invex.products (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, name, sku`,
    columns.map((column) => data[column]))).rows[0];
};

/** Changes only the columns that are not undefined. */
const updateProduct = async (client, id, data) => {
  const columns = given(data);
  if (columns.length === 0) return;
  await client.query(`UPDATE invex.products SET ${columns.map((column, i) => `${column} = $${i + 2}`).join(', ')} WHERE id = $1`,
    [id, ...columns.map((column) => data[column])]);
};

/** Locks an active product and returns what tells it apart from others, or undefined. */
const lockProduct = async (client, id) => (await client.query(
  'SELECT id, name, strength, form, maker FROM invex.products WHERE id = $1 AND is_deleted = FALSE FOR NO KEY UPDATE', [id])).rows[0];

const identity = ({ name, strength, form, maker }) => JSON.stringify(
  [normaliseName(name), normaliseStrength(strength), normaliseName(form), normaliseName(maker)]);
const isSame = (a, b) => identity(a) === identity(b);

/** Another active product with the same name, strength, form and maker, however they are spelled. */
const findSame = async (client, product, exceptId = null) => (await client.query(
  'SELECT id, name, strength, form, maker FROM invex.active_products WHERE id IS DISTINCT FROM $1 ORDER BY id', [exceptId])).rows
  .find((other) => isSame(other, product));

/** Before the stock is locked: a deleted one of these products may come back (bringBack), which needs the catalog. */
const lockIfDeleted = async (client, ids) => {
  const { rowCount } = await client.query('SELECT 1 FROM invex.products WHERE id = ANY($1::int[]) AND is_deleted LIMIT 1', [ids]);
  if (rowCount) await lockCatalog(client);
};

/**
 * A product that has pieces at a site is not deleted: those of `lines` ([{ product_id, item? }]) that were, and have pieces at
 * `locationId` now, are in Products again. Returns their names. `leaving`: a Map of product id → pieces that are still to go
 * in this transaction. 409 when one cannot come back. Its barcodes were free since it was deleted, and are not given back.
 */
const bringBack = async (client, lines, locationId, userId, leaving = new Map()) => {
  const { rows } = await client.query(
    `SELECT p.id, p.name, p.strength, p.form, p.maker, invex.fn_product_label(p.name, p.strength) AS label, s.quantity,
            c.name AS category, c.is_deleted AS category_deleted
       FROM invex.products p
       JOIN invex.product_stock s ON s.product_id = p.id AND s.location_id = $2
       JOIN invex.categories c ON c.id = p.category_id
      WHERE p.id = ANY($1::int[]) AND p.is_deleted ORDER BY p.id FOR UPDATE OF p`, [lines.map((line) => line.product_id), locationId]);
  const back = rows.filter((p) => p.quantity > (leaving.get(p.id) ?? 0));
  for (const p of back) {
    const no = (code, message) => new HttpError(409, message, { code, product_id: p.id, item: lines.find((line) => line.product_id === p.id).item });
    if (await findSame(client, p)) {
      throw no('PRODUCT_NAME_TAKEN', `${p.label} was deleted, and another product has this name now. Change the name of that one first, or enter these pieces by hand under it.`);
    }
    if (p.category_deleted) {
      throw no('CATEGORY_DELETED', `${p.label} was deleted, and its category ${p.category} too. Add the product again and enter these pieces by hand.`);
    }
    await client.query(
      `UPDATE invex.products p SET is_deleted = FALSE, deleted_at = NULL,
              supplier_id = (SELECT id FROM invex.suppliers WHERE id = p.supplier_id AND NOT is_deleted) WHERE id = $1`, [p.id]);
    await activityLogModel.insertLog(client, {
      user_id: userId, action: 'RESTORE_PRODUCT', entity_type: 'products', entity_id: p.id, location_id: locationId, details: { name: p.label },
    });
  }
  return back.map((p) => p.label);
};

/** Just a product's name with its strength, where loading the full row would be wasteful (activity log). */
const getProductName = async (id, client) =>
  (await client.query('SELECT invex.fn_product_label(name, strength) AS name FROM invex.products WHERE id = $1', [id])).rows[0]?.name;

/** The active products an imported row can mean: the same name, and certainly the same strength. */
const findForImport = async (client, { name, strength }) => (await client.query(
  'SELECT id, name, strength, sku, track_expiry FROM invex.active_products WHERE TRIM(LOWER(name)) = TRIM(LOWER($1)) ORDER BY id', [name])).rows
  .filter((p) => sameStrength(p.strength, strength));

/**
 * Update the writable subset of fields used by the import flow when an
 * incoming row matches an existing product. Existing values are preserved
 * if the corresponding parameter is null/undefined.
 */
const applyImportUpdate = async (client, id, { unit_price, unit_of_measure, track_expiry }) => {
  await client.query(
    `UPDATE invex.products
     SET unit_price = COALESCE($1, unit_price),
         unit_of_measure = COALESCE($2, unit_of_measure),
         track_expiry = CASE WHEN $3 = TRUE THEN TRUE ELSE track_expiry END
     WHERE id = $4`,
    [unit_price, unit_of_measure, track_expiry, id]
  );
};

/**
 * Insert a product_batches row for an initial expiry tracker. Used by
 * product creation/import when track_expiry is on: the lot of this date (fn_lot_for), so another date is another lot.
 * Returns { id }. The caller holds the stock row.
 */
const insertInitialBatch = async (client, { product_id, location_id, sku, expiry_date }) => {
  const { rows } = await client.query("SELECT invex.fn_lot_for($1, $2, left('INIT-' || $3::text, 50), $4) AS id", [product_id, location_id, sku, expiry_date]);
  return rows[0];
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

/** Every product as matchService compares it with a photo. */
const listForMatching = async () => (await query(
  `SELECT p.id, p.name, p.strength, p.form, p.maker, p.is_controlled, p.front_text, p.back_text,
          ARRAY(SELECT code FROM invex.product_barcodes b WHERE b.product_id = p.id) AS barcodes FROM invex.active_products p`)).rows;

module.exports = {
  listForMatching,
  getAllProducts,
  getProductById,
  lockCatalog,
  getNextCode,
  codeTaken,
  createProduct,
  updateProduct,
  lockProduct,
  isSame,
  findSame,
  lockIfDeleted,
  bringBack,
  getProductName,
  findForImport,
  applyImportUpdate,
  insertInitialBatch,
  getActiveImportReferenceIds,
};
