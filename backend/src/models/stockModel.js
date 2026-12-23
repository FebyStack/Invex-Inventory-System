const { query } = require('../config/db');
const { HttpError } = require('../utils/transaction');

/** Stock per site for one product; `locationId` keeps it to one site. */
const getStockByProduct = async (productId, locationId) => {
  const result = await query(
    `SELECT ps.location_id, l.name AS location_name, l.code AS location_code, p.sku,
            invex.fn_get_available_stock(ps.product_id, ps.location_id) AS quantity, ps.last_updated
     FROM invex.product_stock ps
     JOIN invex.locations l ON ps.location_id = l.id
     JOIN invex.products p ON p.id = ps.product_id
     WHERE ps.product_id = $1 AND l.is_deleted = FALSE AND ($2::int IS NULL OR ps.location_id = $2)
     ORDER BY l.name`,
    [productId, locationId]
  );
  return result.rows;
};

/** Add to a stock row, creating it the first time the product is stocked there. */
const incrementStock = async (client, productId, locationId, qty) => {
  await client.query(
    `INSERT INTO invex.product_stock (product_id, location_id, quantity)
     VALUES ($1, $2, $3)
     ON CONFLICT (product_id, location_id)
     DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity,
                   last_updated = CURRENT_TIMESTAMP`,
    [productId, locationId, qty]
  );
};

/** Take from a stock row. Throws HttpError 400 "Insufficient stock ..." if there is not enough. */
const decrementStock = async (client, productId, locationId, qty) => {
  const result = await client.query(
    `UPDATE invex.product_stock
     SET quantity = quantity - $3,
         last_updated = CURRENT_TIMESTAMP
     WHERE product_id = $1 AND location_id = $2
       AND quantity >= $3`,
    [productId, locationId, qty]
  );
  if (result.rowCount > 0) return;

  const { rows } = await client.query(
    'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [productId, locationId]);
  throw new HttpError(400, `Insufficient stock for product ID ${productId} at site ID ${locationId}. Available: ${rows[0]?.quantity ?? 0}`);
};

/** The site holding the most of a product, or null when it was never stocked anywhere. */
const getPrimaryLocationId = async (productId) => {
  const result = await query(
    `SELECT location_id FROM invex.product_stock
      WHERE product_id = $1
      ORDER BY quantity DESC, location_id ASC
      LIMIT 1`,
    [productId]
  );
  return result.rows[0]?.location_id ?? null;
};

/**
 * Lock every stock row a change will touch, always in the same order, so two changes naming the same products the
 * other way round cannot wait on each other. A row missing so far is created at 0: a refused change takes it back.
 * Returns the locked rows; 404 when a product or site does not exist (or was deleted and never held any).
 */
const lockStock = async (client, productIds, locationIds) => {
  await client.query(
    `INSERT INTO invex.product_stock (product_id, location_id, quantity)
     SELECT p.id, l.id, 0 FROM invex.active_products p, invex.active_locations l
      WHERE p.id = ANY($1::int[]) AND l.id = ANY($2::int[]) ORDER BY 1, 2
     ON CONFLICT DO NOTHING`,
    [productIds, locationIds]
  );
  const { rows } = await client.query(
    `SELECT product_id, location_id, quantity FROM invex.product_stock
      WHERE product_id = ANY($1::int[]) AND location_id = ANY($2::int[])
      ORDER BY product_id, location_id
        FOR UPDATE`,
    [productIds, locationIds]
  );
  const count = (ids) => new Set(ids.map(Number)).size;
  if (rows.length < count(productIds) * count(locationIds)) throw new HttpError(404, 'Product or site not found.');
  return rows;
};

/** Refuses a chosen batch that is not this product's at this site. */
const requireBatch = async (client, batchId, productId, locationId) => {
  const { rowCount } = await client.query(
    'SELECT 1 FROM invex.product_batches WHERE id = $1 AND product_id = $2 AND location_id = $3 AND is_deleted = FALSE',
    [batchId, productId, locationId]);
  if (!rowCount) throw new HttpError(400, 'That batch is not of this product at this site. Choose another one.');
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
 * Throws "Insufficient stock ..." when a removal cannot be covered.
 */
const applyMovement = async (client, type, { productId, from, to, qty, batch }, { reverse = false } = {}) => {
  const steps = MOVEMENTS[type];
  if (!steps) throw new Error(`Unknown stock movement type: ${type}`);

  for (const [operation, side] of steps) {
    const adds = (operation === 'add') !== reverse;
    const locationId = side === 'to' ? to : from;
    await (adds ? incrementStock : decrementStock)(client, productId, locationId, qty);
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
};

module.exports = {
  MOVEMENTS,
  ORDER_TYPES,
  ADJUSTMENT_TYPES,
  applyMovement,
  syncBatches,
  getStockByProduct,
  incrementStock,
  getPrimaryLocationId,
  lockStock,
  requireBatch,
};
