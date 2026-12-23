const { query } = require('../src/config/db');

/**
 * List transfers from the transfer_log_details view, with optional filters. `location_id` matches either side.
 */
const listTransfers = async ({ product_id, from_location_id, to_location_id, location_id, transferred_by, date_from, date_to } = {}) => {
  let sql = `SELECT * FROM invex.transfer_log_details WHERE 1 = 1`;
  const values = [];
  let idx = 1;

  if (product_id) {
    sql += ` AND product_id = $${idx++}`;
    values.push(product_id);
  }
  if (from_location_id) {
    sql += ` AND from_location_id = $${idx++}`;
    values.push(from_location_id);
  }
  if (to_location_id) {
    sql += ` AND to_location_id = $${idx++}`;
    values.push(to_location_id);
  }
  if (location_id) {
    sql += ` AND $${idx++} IN (from_location_id, to_location_id)`;
    values.push(location_id);
  }
  if (transferred_by) {
    sql += ` AND transferred_by_id = $${idx++}`;
    values.push(transferred_by);
  }
  if (date_from) {
    sql += ` AND transferred_at >= $${idx++}`;
    values.push(date_from);
  }
  if (date_to) {
    sql += ` AND transferred_at <= $${idx++}`;
    values.push(date_to);
  }

  sql += ' ORDER BY transferred_at DESC';

  const result = await query(sql, values);
  return result.rows;
};

/**
 * Fetch a single transfer log row by ID.
 */
const getTransferById = async (id) => {
  const result = await query(
    `SELECT * FROM invex.transfer_log_details WHERE id = $1`,
    [id]
  );
  return result.rows[0] || null;
};

/**
 * The transfer log row sp_transfer_stock just wrote, read inside its transaction.
 */
const getTransferLog = async (client, id) => {
  const result = await client.query(
    `SELECT id, from_location_id, to_location_id, product_id, batch_id, quantity, transferred_by, notes, transferred_at
     FROM invex.location_transfer_logs
     WHERE id = $1`,
    [id]
  );
  return result.rows[0];
};

/**
 * Insert a location_transfer_logs row. Returns the inserted record.
 */
const insertTransferLog = async (client, { from_location_id, to_location_id, product_id, batch_id, quantity, transferred_by, notes }) => {
  const result = await client.query(
    `INSERT INTO invex.location_transfer_logs
       (from_location_id, to_location_id, product_id, batch_id, quantity, transferred_by, notes, transferred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     RETURNING id, from_location_id, to_location_id, product_id, batch_id, quantity, transferred_by, notes, transferred_at`,
    [
      from_location_id,
      to_location_id,
      product_id,
      batch_id || null,
      quantity,
      transferred_by,
      notes || null,
    ]
  );
  return result.rows[0];
};

/**
 * Soft-delete a transfer log row.
 */
const softDeleteTransfer = async (id) => {
  const result = await query(
    `UPDATE invex.location_transfer_logs
     SET is_deleted = TRUE
     WHERE id = $1 AND is_deleted = FALSE
     RETURNING id, from_location_id, to_location_id, product_id, quantity`,
    [id]
  );
  return result.rows[0] || null;
};

module.exports = {
  listTransfers,
  getTransferById,
  getTransferLog,
  insertTransferLog,
  softDeleteTransfer,
};
