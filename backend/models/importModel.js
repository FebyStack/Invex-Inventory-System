const { normaliseStrength } = require('../src/utils/strength');

/**
 * The active products the rows of an import can mean, all looked up at once: a function that gives for a row the list of those with
 * the same name, as the database compares it, and certainly the same strength. What the import makes itself is pushed to that list.
 */
const findProducts = async (client, rows) => {
  const names = new Map((await client.query('SELECT name, TRIM(LOWER(name)) AS key FROM unnest($1::text[]) AS name',
    [[...new Set(rows.map((r) => r.name))]])).rows.map((r) => [r.name, r.key]));
  const { rows: products } = await client.query(
    `SELECT id, name, strength, sku, track_expiry, TRIM(LOWER(name)) AS key FROM invex.active_products
      WHERE TRIM(LOWER(name)) = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE`, [[...new Set(names.values())]]);
  const lists = new Map();
  const listOf = (key, strength) => {
    const both = JSON.stringify([key, normaliseStrength(strength)]);
    if (!lists.has(both)) lists.set(both, []);
    return lists.get(both);
  };
  products.forEach((p) => listOf(p.key, p.strength).push(p));
  return ({ name, strength }) => listOf(names.get(name), strength);
};

const ROWS = `json_to_recordset($1::json) AS r(n int, id int, name text, strength text, sku text, category_id int, supplier_id int,
  unit_price numeric, unit_of_measure text, expiry_date date, location_id int, initial_quantity int, low_level int, fill_level int)`;

/**
 * Saves the rows of an import, each with the `product` it is for: { id, sku }, a new one still without id (it gets one here).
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

  for (const round of rounds) {
    const run = (sql, some) => client.query(sql, [JSON.stringify(some.map(({ product, ...r }, n) => ({ ...r, n, id: product.id, sku: product.sku })))]);
    const known = round.filter((r) => r.product.id);
    const fresh = round.filter((r) => !r.product.id);
    // They have no photos yet; an admin adds them later.
    const made = await run(
      `INSERT INTO invex.products (name, strength, sku, category_id, supplier_id, unit_price, unit_of_measure, track_expiry)
       SELECT name, strength, sku, category_id, supplier_id, unit_price, unit_of_measure, expiry_date IS NOT NULL OR initial_quantity = 0
         FROM ${ROWS} ORDER BY n RETURNING id, sku`, fresh);
    const ids = new Map(made.rows.map((p) => [p.sku, p.id]));
    fresh.forEach((r) => { r.product.id = ids.get(r.product.sku); });

    await run(
      `UPDATE invex.products p SET unit_price = r.unit_price, unit_of_measure = r.unit_of_measure, track_expiry = p.track_expiry OR r.expiry_date IS NOT NULL
         FROM ${ROWS} WHERE p.id = r.id`, known);
    // A product that tracks lots from now on: its pieces that are in none go to a lot without a date.
    await run(`SELECT invex.fn_undated_lots(id) FROM ${ROWS} WHERE expiry_date IS NOT NULL ORDER BY id`, known);

    // Also at 0: the product then shows at this site, as out of stock.
    await run(
      `INSERT INTO invex.product_stock (product_id, location_id, quantity) SELECT id, location_id, initial_quantity FROM ${ROWS} ORDER BY id, location_id
       ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = invex.product_stock.quantity + EXCLUDED.quantity, last_updated = CURRENT_TIMESTAMP`, round);
    // Into the lot of its date, so another date is another lot.
    await run(
      `SELECT invex.fn_sync_batches('add', id, location_id, initial_quantity,
                CASE WHEN expiry_date IS NOT NULL THEN invex.fn_lot_for(id, location_id, left('INIT-' || sku, 50), expiry_date) END)
         FROM ${ROWS} ORDER BY id`, round);
    await run(
      `UPDATE invex.product_stock s SET low_level = r.low_level, fill_level = r.fill_level FROM ${ROWS}
        WHERE s.product_id = r.id AND s.location_id = r.location_id AND r.low_level IS NOT NULL
          AND (s.low_level, s.fill_level) IS DISTINCT FROM (r.low_level, r.fill_level)`, round);
  }
};

module.exports = { findProducts, saveRows };
