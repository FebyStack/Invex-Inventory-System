const { query } = require('../config/db');
const { ensureLocationSku } = require('./locationSkuModel');
const { HttpError } = require('../utils/transaction');

/**
 * Returns stock per location for one product.
 */
const getStockByProduct = async (productId) => {
  const result = await query(
    `SELECT ps.location_id, l.name AS location_name, l.code AS location_code,
            ps.location_sku, COALESCE(ps.location_sku, p.sku) AS sku,
            invex.fn_get_available_stock(ps.product_id, ps.location_id) AS quantity, ps.last_updated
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
 * Throws HttpError 400 "Insufficient stock ..." if there is not enough.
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
    throw new HttpError(400, `Insufficient stock for product ID ${productId} at location ID ${locationId}. Available: ${available}`);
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
 * location add up to product_stock.quantity there. The rules live in the database (migration 015:
 * invex.fn_sync_batches / fn_move_batches), shared with the stored procedures; this is the app's way in.
 * Called inside the movement's transaction, after the stock UPDATE (which holds the product_stock row lock).
 * Never throws on a shortfall: a removal stops at 0.
 *
 * Keep a product's batches at one location in step with a stock change there (op 'add' | 'remove').
 * `hint` ({ id }) names a preferred batch; it is ignored unless it belongs to this product at this location.
 * For an untracked product only the hinted batch moves; with no valid hint nothing happens.
 */
const syncBatches = async (client, op, productId, locationId, qty, hint) => {
  const amount = Number(qty);
  if (!(amount > 0)) return;
  await client.query('SELECT invex.fn_sync_batches($1, $2, $3, $4, $5)', [op, productId, locationId, amount, hint?.id || null]);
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
    // The hint names a batch at `from`; undoing brings the batches back from `to`.
    if (Number(qty) > 0) {
      await client.query('SELECT invex.fn_move_batches($1, $2, $3, $4, $5, $6)',
        [productId, from, to, Number(qty), batch?.id || null, reverse]);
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
