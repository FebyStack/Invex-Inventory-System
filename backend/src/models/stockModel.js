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

/**
 * Sets what is low and what to fill up to at some sites: [{ location_id, low_level, fill_level }]. A site that never had the
 * product gets a stock row only when there is a level to keep.
 */
const setLevels = (client, productId, levels) => client.query(
  `INSERT INTO invex.product_stock (product_id, location_id, quantity, low_level, fill_level)
   SELECT $1::int, t.location_id, 0, t.low_level, t.fill_level
     FROM json_to_recordset($2::json) AS t(location_id int, low_level int, fill_level int)
    WHERE t.fill_level > 0 OR EXISTS (SELECT 1 FROM invex.product_stock ps WHERE ps.product_id = $1 AND ps.location_id = t.location_id)
    ORDER BY t.location_id
   ON CONFLICT (product_id, location_id) DO UPDATE SET low_level = EXCLUDED.low_level, fill_level = EXCLUDED.fill_level
    WHERE (product_stock.low_level, product_stock.fill_level) IS DISTINCT FROM (EXCLUDED.low_level, EXCLUDED.fill_level)`,
  [productId, JSON.stringify(levels)]);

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

/** Refuses a chosen batch that is not this product's at this site, or has fewer pieces than `quantity`. */
const requireBatch = async (client, batchId, productId, locationId, quantity = 0) => {
  const { rows: [batch] } = await client.query(
    'SELECT batch_no, quantity FROM invex.product_batches WHERE id = $1 AND product_id = $2 AND location_id = $3 AND is_deleted = FALSE',
    [batchId, productId, locationId]);
  if (!batch) throw new HttpError(400, 'That batch is not of this product at this site. Choose another one.');
  if (batch.quantity < quantity) {
    throw new HttpError(409, `Lot ${batch.batch_no} has only ${batch.quantity} here. Take those, then the rest from another lot.`, { code: 'NOT_ENOUGH', left: batch.quantity });
  }
};

const ADJUSTMENT_TYPES = ['INCREASE', 'DECREASE', 'TRANSFER'];

/**
 * Batches of a tracked product (track_expiry) follow its stock: after every movement the non-deleted batches at a
 * location add up to product_stock.quantity there. The rules live in the database (migrations 015 and 024:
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

/** For a product that tracks lots from now on: its pieces that are in none go to a lot without a date, per site. */
const undatedLots = (client, productId) => client.query('SELECT invex.fn_undated_lots($1)', [productId]);

module.exports = {
  ADJUSTMENT_TYPES,
  syncBatches,
  getStockByProduct,
  incrementStock,
  setLevels,
  undatedLots,
  lockStock,
  requireBatch,
};
