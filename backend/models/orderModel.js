const { query } = require('../src/config/db');

// One line per lot. `quantity` is what left or entered the stock; `short` is what was taken beyond that.
const ITEMS = `(SELECT COALESCE(json_agg(json_build_object(
              'product_id', i.product_id, 'product_name', invex.fn_product_label(p.name, p.strength), 'sku', p.sku, 'quantity', i.quantity, 'short', i.short_quantity,
              'lot', b.batch_no, 'expiry', b.expiry_date) ORDER BY i.id), '[]')
     FROM invex.order_items i
     JOIN invex.products p ON p.id = i.product_id
     LEFT JOIN invex.product_batches b ON b.id = i.batch_id
    WHERE i.order_id = o.id AND NOT i.is_deleted) AS items`;

// No money and no supplier: everyone who works with stock reads these.
const ORDERS = `
  SELECT o.id, o.order_type, o.order_date, COALESCE(o.made_at, o.order_date::timestamptz) AS made_at, o.created_at, o.reference_no,
         o.reason, o.notes, o.saved_offline, o.source_location_id, sl.name AS source_location_name,
         o.destination_location_id, dl.name AS destination_location_name, COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by, ${ITEMS}
    FROM invex.orders o
    LEFT JOIN invex.locations sl ON o.source_location_id = sl.id
    LEFT JOIN invex.locations dl ON o.destination_location_id = dl.id
    JOIN invex.users u ON o.user_id = u.id
   WHERE NOT o.is_deleted`;

const total = (items, field) => items.reduce((sum, item) => sum + item[field], 0);
const withTotals = (order) => ({
  ...order,
  item_count: new Set(order.items.map((item) => item.product_id)).size,
  total_quantity: total(order.items, 'quantity'),
  total_short: total(order.items, 'short'),
});

/** Stock in, stock out and older transfer orders, newest first. Every filter is optional. */
const getAllOrders = async ({ order_type, location_id, date_from, date_to }) => {
  const { rows } = await query(
    `${ORDERS} AND ($1::text IS NULL OR o.order_type = $1)
       AND ($2::int IS NULL OR $2 IN (o.source_location_id, o.destination_location_id))
       AND ($3::timestamp IS NULL OR o.order_date >= $3) AND ($4::timestamp IS NULL OR o.order_date <= $4)
     ORDER BY o.order_date DESC, o.id DESC`, [order_type || null, location_id, date_from || null, date_to || null]);
  return rows.map(withTotals);
};

const getOrderById = async (id) => {
  const { rows: [order] } = await query(`${ORDERS} AND o.id = $1`, [id]);
  return order ? withTotals(order) : null;
};

/**
 * Update order notes and reference_no.
 */
const updateOrder = async (id, { reference_no, notes }) => {
  const result = await query(
    `UPDATE invex.orders
     SET reference_no = COALESCE($1, reference_no),
         notes = COALESCE($2, notes)
     WHERE id = $3 AND is_deleted = FALSE
     RETURNING id, reference_no, notes`,
    [reference_no || null, notes || null, id]
  );
  return result.rows[0] || null;
};

/** Deletes an order that is not deleted yet and returns it with its lines, for undoing its stock; else null. */
const softDeleteOrder = async (client, id) => {
  const { rows: [order] } = await client.query(
    `UPDATE invex.orders SET is_deleted = TRUE WHERE id = $1 AND is_deleted = FALSE
     RETURNING id, order_type, source_location_id, destination_location_id`, [id]);
  if (!order) return null;
  const { rows: items } = await client.query(
    `UPDATE invex.order_items SET is_deleted = TRUE WHERE order_id = $1 AND is_deleted = FALSE
     RETURNING product_id, batch_id, quantity`, [id]);
  return { ...order, items };
};

module.exports = { getAllOrders, getOrderById, updateOrder, softDeleteOrder };
