const { query } = require('../src/config/db');
const { manilaDayStart } = require('../src/utils/dbTime');
const { tookAll } = require('./countModel');

// One line per lot. `quantity` is what left or entered the stock; `short` is what was taken beyond that. `too_many`: see countModel.tookAll.
const ITEMS = `(SELECT COALESCE(json_agg(json_build_object(
              'product_id', i.product_id, 'product_name', invex.fn_product_label(p.name, p.strength), 'sku', p.sku, 'quantity', i.quantity, 'short', i.short_quantity,
              'lot', b.batch_no, 'expiry', b.expiry_date,
              'too_many', ${tookAll('i.product_id', 'COALESCE(o.source_location_id, o.destination_location_id)', "'ORDER'", 'o.id')}) ORDER BY i.id), '[]')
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

/** Stock in, stock out and older transfer orders, newest first. Every filter is optional. */
const getAllOrders = async ({ order_type, location_id, date_from, date_to }) => {
  const { rows } = await query(
    `${ORDERS} AND ($1::text IS NULL OR o.order_type = $1)
       AND ($2::int IS NULL OR $2 IN (o.source_location_id, o.destination_location_id))
       AND ($3::date IS NULL OR o.order_date >= ${manilaDayStart('$3')}) AND ($4::date IS NULL OR o.order_date < ${manilaDayStart('$4', 1)})
     ORDER BY o.order_date DESC, o.id DESC`, [order_type || null, location_id, date_from || null, date_to || null]);
  return rows;
};

const getOrderById = async (id) => {
  const { rows: [order] } = await query(`${ORDERS} AND o.id = $1`, [id]);
  return order;
};

module.exports = { getAllOrders, getOrderById };
