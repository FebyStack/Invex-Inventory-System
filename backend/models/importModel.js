const { query } = require('../src/config/db');

/** What an import compares its rows with: every active product. */
const getProducts = async (client = { query }) =>
  (await client.query('SELECT id, name, strength, sku, track_expiry, unit_of_measure, unit_price FROM invex.active_products ORDER BY id')).rows;

/** What there is of these products at each site that has or had them: a Map of product id → { pieces, low, fill }, each { [location_id]: number }. */
const getStock = async (ids) => new Map((await query(
  `SELECT s.product_id, jsonb_object_agg(s.location_id, s.quantity) AS pieces, jsonb_object_agg(s.location_id, s.low_level) AS low,
          jsonb_object_agg(s.location_id, s.fill_level) AS fill
     FROM invex.product_stock s JOIN invex.active_locations l ON l.id = s.location_id
    WHERE s.product_id = ANY($1::int[]) GROUP BY 1`, [ids])).rows.map((row) => [row.product_id, row]));

/** Holds these products until the transaction ends; false when one of them was deleted meanwhile. Before the stock is locked. */
const lockProducts = async (client, ids) =>
  (await client.query('SELECT 1 FROM invex.active_products WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE', [ids])).rowCount === ids.length;

const ROWS = `json_to_recordset($1::json) AS r(n int, id int, name text, strength text, sku text, category_id int, supplier_id int,
  unit_price numeric, unit_of_measure text, track_expiry boolean, expiry_date date, location_id int, initial_quantity int, low_level int, fill_level int)`;

/**
 * Saves the rows of an import, each with the `product` it is for: { id, sku, track_expiry, isNew }, a new one still without id (it
 * gets one here). One that was there already only gets the pieces, so that Undo takes back all that the import did to it.
 * Returns the pieces that came in: [{ location_id, product_id, batch_id, quantity }].
 * Every other save of a product waits for this one, so each step is one statement for all rows, not one per row. Only a
 * product that is in the file again takes its next row after the first.
 */
const saveRows = async (client, rows) => {
  const rounds = [];
  const times = new Map();
  for (const row of rows) {
    const n = times.get(row.product) ?? 0;
    times.set(row.product, n + 1);
    (rounds[n] ??= []).push(row);
  }
  // In the order in which every movement locks them.
  await client.query('SELECT 1 FROM invex.product_stock WHERE product_id = ANY($1::int[]) ORDER BY product_id, location_id FOR UPDATE',
    [[...times.keys()].flatMap((p) => p.id ?? [])]);

  const lines = [];
  for (const round of rounds) {
    const run = (sql, some) => client.query(sql, [JSON.stringify(some.map(({ product, errors, ...r }, n) => ({ ...r, n, id: product.id, sku: product.sku, track_expiry: product.track_expiry })))]);
    const ofNew = round.filter((r) => r.product.isNew);
    const later = ofNew.filter((r) => r.product.id);
    const fresh = ofNew.filter((r) => !r.product.id);
    // They have no photos yet; an admin adds them later.
    const made = await run(
      `INSERT INTO invex.products (name, strength, sku, category_id, supplier_id, unit_price, unit_of_measure, track_expiry)
       SELECT name, strength, sku, category_id, supplier_id, unit_price, unit_of_measure, track_expiry
         FROM ${ROWS} ORDER BY n RETURNING id, sku`, fresh);
    const ids = new Map(made.rows.map((p) => [p.sku, p.id]));
    fresh.forEach((r) => { r.product.id = ids.get(r.product.sku); });

    await run(
      `UPDATE invex.products p SET unit_price = r.unit_price, unit_of_measure = r.unit_of_measure FROM ${ROWS} WHERE p.id = r.id`, later);

    // Also at 0: the product then shows at this site, as out of stock.
    await run(
      `INSERT INTO invex.product_stock (product_id, location_id, quantity) SELECT id, location_id, initial_quantity FROM ${ROWS} ORDER BY id, location_id
       ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity, last_updated = CURRENT_TIMESTAMP`, round);
    // Into the lot of its date, so another date is another lot.
    const { rows: came } = await run(
      `SELECT n, location_id, id AS product_id, initial_quantity AS quantity,
              CASE WHEN NOT track_expiry THEN NULL
                   WHEN expiry_date IS NOT NULL THEN invex.fn_lot_for(id, location_id, left('INIT-' || sku, 50), expiry_date)
                   WHEN initial_quantity > 0 THEN invex.fn_lot_for(id, location_id, 'No date', NULL) END AS batch_id
         FROM ${ROWS} ORDER BY id`, round);
    await client.query(
      `UPDATE invex.product_batches b SET quantity = b.quantity + r.quantity
         FROM json_to_recordset($1::json) AS r(batch_id int, quantity int) WHERE b.id = r.batch_id`, [JSON.stringify(came)]);
    lines.push(...came.map(({ n, ...line }) => ({ ...line, row: rows.indexOf(round[n]) })));
    await run(
      `UPDATE invex.product_stock s SET low_level = r.low_level, fill_level = r.fill_level FROM ${ROWS}
        WHERE s.product_id = r.id AND s.location_id = r.location_id AND r.low_level IS NOT NULL
          AND (s.low_level, s.fill_level) IS DISTINCT FROM (r.low_level, r.fill_level)`, ofNew);
  }
  return lines.sort((a, b) => a.row - b.row); // in the order of the file
};

module.exports = { getProducts, getStock, lockProducts, saveRows };
