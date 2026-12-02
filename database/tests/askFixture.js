// Shared Ask Invex test data, committed on top of setup.js's seed(). Used by the askModel, askTools and askService tests.
// arrange(db, ids) returns ids plus: widgetPro, staffa, suba, nolocation, batchEmpty, batchSoon.

async function arrange(db, ids) {
  const one = async (sql, params) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id;
  const { storeA, storeB, widget, gadget, empty, user } = ids;

  const [{ id: category }] = (await db.query('SELECT id FROM invex.categories LIMIT 1')).rows;
  const widgetPro = await one(`INSERT INTO invex.products (name, sku, category_id, unit_price) VALUES ('WIDGET PRO', 'WIDGET PRO', $1, 10)`, [category]);
  await db.query('UPDATE invex.products SET unit_price = 9.99 WHERE id = $1', [widget]);
  await db.query('UPDATE invex.products SET reorder_level = 8 WHERE id = $1', [gadget]);

  const stock = (product, location, sku, quantity) => db.query(
    'UPDATE invex.product_stock SET location_sku = $3, quantity = $4 WHERE product_id = $1 AND location_id = $2',
    [product, location, sku, quantity]);
  await stock(widget, storeA, 'W-A', 10);
  await stock(widget, storeB, 'W-B', 100);
  await stock(gadget, storeA, 'G-A', 5);
  await stock(empty, storeA, 'E-A', 0);
  await stock(widgetPro, storeB, 'WP-B', 7);

  const batch = (product, location, no, quantity) => one(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
     VALUES ($1, $2, $3, $4, CURRENT_DATE + 5)`, [product, location, no, quantity]);
  const batchEmpty = await batch(widget, storeA, 'LOT-EMPTY', 0);
  const batchSoon = await batch(gadget, storeA, 'LOT-SOON', 3);

  const supplier = await one(`INSERT INTO invex.suppliers (name) VALUES ('ACME-SUPPLIER')`);
  const order = async (type, source, destination, product, quantity, daysAgo, extra = {}) => {
    const orderId = await one(
      `INSERT INTO invex.orders (order_type, source_location_id, destination_location_id, supplier_id, user_id,
                                 order_date, reference_no, notes)
       VALUES ($1, $2, $3, $4, $5, now() - make_interval(days => $6), $7, $8)`,
      [type, source, destination, extra.supplier ?? null, user, daysAgo, `REF-${type}-${product}-${daysAgo}`, extra.notes ?? null]);
    await db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 10)',
      [orderId, product, quantity]);
  };
  await order('OUT', storeA, null, widget, 28, 13);
  await order('OUT', storeB, null, widget, 14, 13);
  await order('OUT', storeA, null, empty, 20, 3);
  await order('IN', null, storeA, gadget, 5, 5, { notes: 'secret-note', supplier });
  await order('TRANSFER', storeA, storeB, widget, 2, 2);

  const person = (username, fullName, role, location) => one(
    `INSERT INTO invex.users (username, password, full_name, role, location_id) VALUES ($1, 'x', $2, $3, $4)`,
    [username, fullName, role, location]);
  const staffa = await person('staffa', 'Stacy Staffer', 'staff', storeA);
  const suba = await person('suba', 'Sub Admin A', 'sub_admin', storeA);
  const nolocation = await person('nolocation', 'No Location', 'staff', null);

  const activity = (who, action, location, daysAgo) => db.query(
    `INSERT INTO invex.activity_logs (user_id, action, entity_type, entity_id, location_id, created_at)
     VALUES ($1, $2, 'orders', 1, $3, now() - make_interval(days => $4))`, [who, action, location, daysAgo]);
  await activity(staffa, 'STOCK_OUT', storeA, 1);
  await activity(staffa, 'STOCK_OUT', storeA, 2);
  await activity(staffa, 'STOCK_OUT', storeA, 40);
  await activity(suba, 'STOCK_IN', storeA, 1);
  await activity(user, 'STOCK_IN', storeB, 1);

  // The triggers above wrote audit rows for the setup itself; keep exactly the two the tests describe.
  await db.query('DELETE FROM invex.audit_logs');
  await db.query(
    `INSERT INTO invex.audit_logs (table_name, record_id, action, old_data, new_data, changed_by) VALUES
       ('products', $1, 'UPDATE', '{"unit_price":"10.00"}', '{"unit_price":"9.99"}', $2),
       ('orders',   1,  'INSERT', NULL, '{"order_type":"OUT"}', $2)`, [widget, user]);

  return { ...ids, widgetPro, staffa, suba, nolocation, batchEmpty, batchSoon };
}

module.exports = { arrange };
