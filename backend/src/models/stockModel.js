const { query } = require('../config/db');
const { ensureLocationSku } = require('./locationSkuModel');

/**
 * Returns stock per location for one product.
 */
const getStockByProduct = async (productId) => {
  const result = await query(
    `SELECT ps.location_id, l.name AS location_name, l.code AS location_code,
            ps.location_sku, COALESCE(ps.location_sku, p.sku) AS sku,
            ps.quantity, ps.last_updated
     FROM invex.product_stock ps
     JOIN invex.locations l ON ps.location_id = l.id
     JOIN invex.products p ON p.id = ps.product_id
     WHERE ps.product_id = $1 AND l.is_deleted = FALSE
     ORDER BY l.name`,
    [productId]
  );
  return result.rows;
};

/**
 * Returns all products at a location.
 */
const getStockByLocation = async (locationId) => {
  const result = await query(
    `SELECT ps.product_id, p.name AS product_name,
            COALESCE(ps.location_sku, p.sku) AS sku,
            ps.location_sku,
            ps.quantity, ps.last_updated
     FROM invex.product_stock ps
     JOIN invex.products p ON ps.product_id = p.id
     WHERE ps.location_id = $1 AND p.is_deleted = FALSE
     ORDER BY p.name`,
    [locationId]
  );
  return result.rows;
};

/**
 * Atomically adds to product_stock.
 * Creates the record if it doesn't exist.
 */
const incrementStock = async (productId, locationId, qty, dbClient) => {
  // If no transaction client provided, use default query pool
  const executeQuery = dbClient ? dbClient.query.bind(dbClient) : query;
  const locationSku = Number(qty) > 0
    ? await ensureLocationSku(productId, locationId, dbClient)
    : null;
  
  const result = await executeQuery(
    `INSERT INTO invex.product_stock (product_id, location_id, quantity, location_sku)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (product_id, location_id)
     DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                   location_sku = COALESCE(invex.product_stock.location_sku, EXCLUDED.location_sku),
                   last_updated = CURRENT_TIMESTAMP
     RETURNING quantity, location_sku`,
    [productId, locationId, qty, locationSku]
  );
  return result.rows[0];
};

/**
 * Atomically subtracts from product_stock.
 * Throws error if not enough stock.
 */
const decrementStock = async (productId, locationId, qty, dbClient) => {
  const executeQuery = dbClient ? dbClient.query.bind(dbClient) : query;
  await ensureLocationSku(productId, locationId, dbClient);
  
  const result = await executeQuery(
    `UPDATE invex.product_stock
     SET quantity = quantity - $3,
         last_updated = CURRENT_TIMESTAMP
     WHERE product_id = $1 AND location_id = $2
       AND quantity >= $3
     RETURNING quantity, location_sku`,
    [productId, locationId, qty]
  );

  if (result.rowCount === 0) {
    const currentResult = await executeQuery(
      `SELECT COALESCE(quantity, 0) AS quantity
       FROM invex.product_stock
       WHERE product_id = $1 AND location_id = $2`,
      [productId, locationId]
    );
    const available = Number(currentResult.rows[0]?.quantity || 0);
    throw new Error(`Insufficient stock for product ID ${productId} at location ID ${locationId}. Available: ${available}`);
  }

  return result.rows[0];
};

/**
 * Pick the (location_id, quantity) row currently holding the most stock for
 * a product. Used when a caller needs *some* default location to operate on.
 */
const getPrimaryLocationStock = async (productId, dbClient) => {
  const executeQuery = dbClient ? dbClient.query.bind(dbClient) : query;
  const result = await executeQuery(
    `SELECT location_id, quantity
       FROM invex.product_stock
      WHERE product_id = $1
      ORDER BY quantity DESC, location_id ASC
      LIMIT 1`,
    [productId]
  );
  return result.rows[0] || null;
};

/**
 * Read the current quantity for a product at a location, without locking.
 */
const getQuantityAt = async (productId, locationId, dbClient) => {
  const executeQuery = dbClient ? dbClient.query.bind(dbClient) : query;
  const result = await executeQuery(
    `SELECT quantity FROM invex.product_stock
      WHERE product_id = $1 AND location_id = $2`,
    [productId, locationId]
  );
  return Number(result.rows[0]?.quantity || 0);
};

/**
 * Lock and read the current quantity for a product at a location. Caller
 * must already be inside a transaction.
 */
const lockQuantityAt = async (client, productId, locationId) => {
  const result = await client.query(
    `SELECT quantity FROM invex.product_stock
      WHERE product_id = $1 AND location_id = $2
      FOR UPDATE`,
    [productId, locationId]
  );
  return Number(result.rows[0]?.quantity || 0);
};

/**
 * What each movement type does to stock, in order: [operation, which location].
 * Orders use IN / OUT / TRANSFER; stock adjustments use INCREASE / DECREASE / TRANSFER.
 * This table is the single definition; undoing a movement runs the same steps with the operation flipped.
 */
const MOVEMENTS = {
  IN: [['add', 'to']],
  OUT: [['remove', 'from']],
  INCREASE: [['add', 'from']],
  DECREASE: [['remove', 'from']],
  TRANSFER: [['remove', 'from'], ['add', 'to']],
};
const ORDER_TYPES = ['IN', 'OUT', 'TRANSFER'];
const ADJUSTMENT_TYPES = ['INCREASE', 'DECREASE', 'TRANSFER'];

/**
 * Batches of a tracked product (track_expiry) follow its stock: after every movement the non-deleted batches at a
 * location add up to product_stock.quantity there. Called inside the movement's transaction, after the stock UPDATE
 * (which holds the product_stock row lock). Never throws on a shortfall: a removal stops at 0.
 * An explicitly named batch is always honoured; for an untracked product it is the only batch touched (`tracked`
 * false limits every rule below to the hinted batch).
 */
const isTracked = async (client, productId) => {
  const result = await client.query('SELECT track_expiry FROM invex.products WHERE id = $1', [productId]);
  return result.rows[0]?.track_expiry === true;
};

// batch_no of the hinted batch, only when it belongs to this product at this location.
const hintedBatchNo = async (client, productId, locationId, hint) => {
  if (!hint?.id) return null;
  const result = await client.query(
    'SELECT batch_no FROM invex.product_batches WHERE id = $1 AND product_id = $2 AND location_id = $3',
    [hint.id, productId, locationId]
  );
  return result.rows[0]?.batch_no ?? null;
};

// Add to the hinted batch, else the INIT batch, else the earliest-expiring one, else a new INIT-<sku> copying the
// product's earliest INIT expiry; with no expiry anywhere (or a soft-deleted INIT row in the way) nothing is added.
const addToBatches = async (client, productId, locationId, qty, batchNo, tracked) => {
  const target = await client.query(
    `SELECT id FROM invex.product_batches
      WHERE product_id = $1 AND location_id = $2 AND is_deleted = FALSE AND ($4::boolean OR batch_no = $3::text)
      ORDER BY COALESCE(batch_no = $3::text, FALSE) DESC, (batch_no LIKE 'INIT-%') DESC, expiry_date, id
      LIMIT 1
      FOR UPDATE`,
    [productId, locationId, batchNo, tracked]
  );
  if (target.rows[0]) {
    await client.query('UPDATE invex.product_batches SET quantity = quantity + $2 WHERE id = $1', [target.rows[0].id, qty]);
    return;
  }
  if (!tracked) return;
  await client.query(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
     SELECT p.id, $2, 'INIT-' || p.sku, $3,
            (SELECT MIN(expiry_date) FROM invex.product_batches
              WHERE product_id = p.id AND batch_no LIKE 'INIT-%' AND is_deleted = FALSE)
       FROM invex.products p
      WHERE p.id = $1
        AND EXISTS (SELECT 1 FROM invex.product_batches
                     WHERE product_id = p.id AND batch_no LIKE 'INIT-%' AND is_deleted = FALSE)
     ON CONFLICT (product_id, location_id, batch_no)
     DO UPDATE SET quantity = invex.product_batches.quantity + EXCLUDED.quantity
     WHERE invex.product_batches.is_deleted = FALSE`,
    [productId, locationId, qty]
  );
};

// Take from the hinted batch first (up to what it holds), the rest first-expiring-first, never below 0.
// Returns the pieces taken: [{ batch_no, expiry_date, qty }].
const takeFromBatches = async (client, productId, locationId, qty, batchNo, tracked) => {
  const result = await client.query(
    `SELECT id, batch_no, expiry_date::text AS expiry_date, quantity FROM invex.product_batches
      WHERE product_id = $1 AND location_id = $2 AND is_deleted = FALSE AND quantity > 0
        AND ($4::boolean OR batch_no = $3::text)
      ORDER BY COALESCE(batch_no = $3::text, FALSE) DESC, expiry_date, id
      FOR UPDATE`,
    [productId, locationId, batchNo, tracked]
  );
  const pieces = [];
  let left = qty;
  for (const batch of result.rows) {
    if (left === 0) break;
    const take = Math.min(left, batch.quantity);
    await client.query('UPDATE invex.product_batches SET quantity = quantity - $2 WHERE id = $1', [batch.id, take]);
    pieces.push({ batch_no: batch.batch_no, expiry_date: batch.expiry_date, qty: take });
    left -= take;
  }
  return pieces;
};

// Move batches with a transfer: the pieces taken at the source land under the same batch_no at the destination
// (an existing destination batch keeps its own expiry); anything the source batches could not cover, or a piece
// whose batch_no is soft-deleted there, goes by the add rule.
const transferBatches = async (client, productId, source, destination, qty, batchNo, tracked) => {
  const pieces = await takeFromBatches(client, productId, source, qty, batchNo, tracked);
  let rest = qty;
  for (const piece of pieces) {
    const merged = await client.query(
      `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (product_id, location_id, batch_no)
       DO UPDATE SET quantity = invex.product_batches.quantity + EXCLUDED.quantity
       WHERE invex.product_batches.is_deleted = FALSE
       RETURNING id`,
      [productId, destination, piece.batch_no, piece.qty, piece.expiry_date]
    );
    if (merged.rowCount > 0) rest -= piece.qty;
  }
  if (rest > 0 && tracked) await addToBatches(client, productId, destination, rest, null, tracked);
};

/**
 * Keep a tracked product's batches at one location in step with a stock change there (op 'add' | 'remove').
 * `hint` ({ id }) names a preferred batch; it is ignored unless it belongs to this product at this location.
 * For an untracked product only the hinted batch moves; with no valid hint it returns at once.
 */
const syncBatches = async (client, op, productId, locationId, qty, hint) => {
  const amount = Number(qty);
  if (!(amount > 0)) return;
  const batchNo = await hintedBatchNo(client, productId, locationId, hint);
  const tracked = await isTracked(client, productId);
  if (!tracked && !batchNo) return;
  if (op === 'add') await addToBatches(client, productId, locationId, amount, batchNo, tracked);
  else await takeFromBatches(client, productId, locationId, amount, batchNo, tracked);
};

/**
 * Apply one stock movement inside the caller's transaction (pass `{ reverse: true }` to undo it).
 * `from` is the source location (the only location for INCREASE / DECREASE), `to` the destination.
 * `batch` ({ id }) is an optional batch hint for the batch sync (for TRANSFER it names a batch at `from`).
 * Returns the stock row of the last step. Throws "Insufficient stock ..." when a removal cannot be covered.
 */
const applyMovement = async (client, type, { productId, from, to, qty, batch }, { reverse = false } = {}) => {
  const steps = MOVEMENTS[type];
  if (!steps) throw new Error(`Unknown stock movement type: ${type}`);

  let stock;
  for (const [operation, side] of steps) {
    const adds = (operation === 'add') !== reverse;
    const locationId = side === 'to' ? to : from;
    stock = await (adds ? incrementStock : decrementStock)(productId, locationId, qty, client);
  }

  if (type === 'TRANSFER') {
    const amount = Number(qty);
    const batchNo = await hintedBatchNo(client, productId, from, batch);
    const tracked = await isTracked(client, productId);
    if (amount > 0 && (tracked || batchNo)) {
      await transferBatches(client, productId, reverse ? to : from, reverse ? from : to, amount, batchNo, tracked);
    }
  } else {
    const [[operation, side]] = steps;
    const adds = (operation === 'add') !== reverse;
    await syncBatches(client, adds ? 'add' : 'remove', productId, side === 'to' ? to : from, qty, batch);
  }
  return stock;
};

module.exports = {
  MOVEMENTS,
  ORDER_TYPES,
  ADJUSTMENT_TYPES,
  applyMovement,
  syncBatches,
  getStockByProduct,
  getStockByLocation,
  incrementStock,
  decrementStock,
  ensureLocationSku,
  getPrimaryLocationStock,
  getQuantityAt,
  lockQuantityAt,
};
