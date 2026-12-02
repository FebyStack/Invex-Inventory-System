const { Client } = require('pg');

function assertLocal({ host, database }) {
  if (!/^(?:\/|localhost$|127\.0\.0\.1$)/.test(host) ||
      !database || ['inventory_db', 'postgres', 'template0', 'template1'].includes(database)) {
    throw new Error('Choose a dedicated local demo database.');
  }
}

async function clearDemo(client) {
  const condition = "reference_no LIKE 'DEMO-%' AND notes = 'demo seed' AND NOT is_deleted";
  await client.query(`DELETE FROM invex.order_items WHERE NOT is_deleted AND order_id IN (
    SELECT id FROM invex.orders WHERE ${condition}
  )`);
  const { rows } = await client.query(`WITH demo AS (
    SELECT id FROM invex.orders WHERE ${condition}
  ), removed AS (
    UPDATE invex.orders SET is_deleted = TRUE, deleted_at = now()
    WHERE id IN (SELECT id FROM demo) RETURNING id
  ) SELECT count(*)::integer AS count FROM removed`);
  return rows[0].count;
}

async function seedDemo(client, { days = 90 } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('Choose 1 to 90 days.');
  const { rows: [admin] } = await client.query(`
    SELECT id FROM invex.users WHERE role = 'super_admin' AND NOT is_deleted ORDER BY id LIMIT 1
  `);
  if (!admin) throw new Error('The demo needs an active super admin.');
  const { rows: stock } = await client.query(`
    SELECT ps.location_id, ps.product_id
    FROM invex.product_stock ps
    JOIN invex.active_products p ON p.id = ps.product_id
    JOIN invex.locations l ON l.id = ps.location_id AND NOT l.is_deleted
    WHERE ps.location_sku IS NOT NULL
    ORDER BY ps.location_id, ps.product_id LIMIT 6
  `);
  if (!stock.length) throw new Error('The demo needs products with location SKUs.');

  const { rows } = await client.query(`
    WITH stock AS (
      SELECT (item->>'location_id')::integer AS location_id,
             (item->>'product_id')::integer AS product_id, position - 1 AS profile
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS stock(item, position)
    ), history AS (
      SELECT stock.*, day, CASE profile
        WHEN 0 THEN 4
        WHEN 1 THEN CASE WHEN day <= 14 THEN 10 ELSE 2 END
        WHEN 2 THEN CASE WHEN day <= 14 THEN 2 ELSE 10 END
        WHEN 3 THEN CASE WHEN day % 4 = 0 THEN 1 END
        WHEN 4 THEN CASE WHEN day <= 10 THEN 3 END
      END AS quantity,
      concat('DEMO-', location_id, '-', product_id, '-', day) AS ref
      FROM stock CROSS JOIN generate_series(1, $2::integer) AS days(day)
    ), orders AS (
      INSERT INTO invex.orders (order_type, user_id, source_location_id, order_date, reference_no, notes)
      SELECT 'OUT', $3, location_id, CURRENT_DATE - day + interval '10 hours', ref, 'demo seed'
      FROM history h WHERE quantity > 0 AND NOT EXISTS (
        SELECT 1 FROM invex.orders o WHERE o.reference_no = h.ref AND NOT o.is_deleted
      )
      RETURNING id, reference_no
    )
    INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price)
    SELECT o.id, h.product_id, h.quantity, p.unit_price
    FROM orders o JOIN history h ON h.ref = o.reference_no
    JOIN invex.products p ON p.id = h.product_id
    RETURNING id
  `, [JSON.stringify(stock), days, admin.id]);
  return { orders: rows.length, products: stock.length };
}

async function main() {
  const config = {
    host: process.env.DB_HOST || (process.platform === 'win32' ? '127.0.0.1' : '/tmp'),
    port: Number(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  };
  assertLocal(config);
  const client = new Client(config);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('invex_demo_history'))");
    const clear = process.argv.includes('--clear');
    const result = clear ? await clearDemo(client) : await seedDemo(client);
    await client.query('COMMIT');
    console.log(clear ? `Cleared ${result} demo orders.` : `Seeded ${result.orders} orders for ${result.products} products in ${config.database}.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { assertLocal, seedDemo, clearDemo };
