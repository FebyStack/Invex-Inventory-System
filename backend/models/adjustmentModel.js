const { query } = require('../src/config/db');
const { tookAll, movedAll } = require('./countModel');

// With `hide` a correction that took all there was has no number (countModel.tookAll).
const shown = (param) => `NOT (${param}::boolean AND ${tookAll('sa.product_id', 'sa.location_id', "'ADJUSTMENT'", 'sa.id')})`;

/**
 * Get all adjustments with optional filters. `adjusted_by`: the shared device when it did not know who.
 */
const getAllAdjustments = async ({ product_id, location_id, adjustment_type, hide = false } = {}) => {
  let sql = `
    SELECT sa.id, sa.adjustment_type, CASE WHEN ${shown('$1')} THEN sa.quantity_change END AS quantity_change, sa.notes, sa.adjustment_date,
           invex.fn_product_label(p.name, p.strength) AS product_name,
           p.sku,
           l.name AS location_name, l.code AS location_code,
           tl.name AS to_location_name, tl.code AS to_location_code,
           rc.code AS reason_code, rc.description AS reason_description,
           COALESCE(u.full_name, d.name) AS adjusted_by
    FROM invex.stock_adjustments sa
    JOIN invex.products p ON sa.product_id = p.id
    JOIN invex.locations l ON sa.location_id = l.id
    LEFT JOIN invex.locations tl ON sa.to_location_id = tl.id
    JOIN invex.reason_codes rc ON sa.reason_code_id = rc.id
    LEFT JOIN invex.users u ON sa.user_id = u.id
    LEFT JOIN invex.devices d ON sa.device_id = d.id
    WHERE sa.is_deleted = FALSE
  `;
  const values = [hide];
  let idx = 2;

  if (product_id) {
    sql += ` AND sa.product_id = $${idx++}`;
    values.push(product_id);
  }
  if (location_id) {
    sql += ` AND $${idx++} IN (sa.location_id, sa.to_location_id)`;
    values.push(location_id);
  }
  if (adjustment_type) {
    sql += ` AND sa.adjustment_type = $${idx++}`;
    values.push(adjustment_type);
  }

  sql += ` ORDER BY sa.adjustment_date DESC`;

  const result = await query(sql, values);
  return result.rows;
};

/**
 * Get a single adjustment by ID.
 */
const getAdjustmentById = async (id, hide = false) => {
  const result = await query(
    `SELECT sa.*, CASE WHEN ${shown('$2')} THEN sa.quantity_change END AS quantity_change, CASE WHEN ${shown('$2')} THEN sa.lots END AS lots, invex.fn_product_label(p.name, p.strength) AS product_name,
            p.sku,
            l.name AS location_name, l.code AS location_code,
            rc.code AS reason_code, rc.description AS reason_description,
            COALESCE(u.full_name, d.name) AS adjusted_by
     FROM invex.stock_adjustments sa
     JOIN invex.products p ON sa.product_id = p.id
     JOIN invex.locations l ON sa.location_id = l.id
     JOIN invex.reason_codes rc ON sa.reason_code_id = rc.id
     LEFT JOIN invex.users u ON sa.user_id = u.id
     LEFT JOIN invex.devices d ON sa.device_id = d.id
     WHERE sa.id = $1 AND sa.is_deleted = FALSE`,
    [id, hide]
  );
  return result.rows[0] || null;
};

/**
 * Get product movement history from the stock_movements view. With `hide` a movement that took all there was has no number (countModel.tookAll).
 */
const getProductHistory = async (productId, locationId, hide) => {
  let sql =
    `SELECT sm.movement_id, sm.movement_date, CASE WHEN NOT ${movedAll('sm', '$2')} THEN sm.quantity_change END AS quantity_change,
            sm.source_type, sm.source_id, sm.notes,
            l.name AS location_name, l.code AS location_code,
            u.full_name AS performed_by,
            rc.code AS reason_code, rc.description AS reason_description,
            pb.batch_no, pb.expiry_date
     FROM invex.stock_movements sm
     LEFT JOIN invex.locations l ON sm.location_id = l.id
     LEFT JOIN invex.users u ON sm.user_id = u.id
     LEFT JOIN invex.reason_codes rc ON sm.reason_code_id = rc.id
     LEFT JOIN invex.product_batches pb ON sm.batch_id = pb.id
     WHERE sm.product_id = $1`;
  const values = [productId, hide];

  if (locationId) {
    sql += ' AND sm.location_id = $3';
    values.push(locationId);
  }

  sql += ' ORDER BY sm.movement_date DESC, sm.source_type, sm.movement_id DESC, sm.location_id';

  const result = await query(sql, values);
  return result.rows;
};

module.exports = {
  getAllAdjustments,
  getAdjustmentById,
  getProductHistory,
};
