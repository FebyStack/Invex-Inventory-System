const { query } = require('../src/config/db');

/**
 * Get all active reason codes. Optionally filter by adjustment type:
 *   - INCREASE  → returns codes with adjustment_type IN ('INCREASE', 'BOTH')
 *   - DECREASE  → returns codes with adjustment_type IN ('DECREASE', 'BOTH')
 */
const getAll = async ({ type } = {}) => {
  let sql = `SELECT id, code, description, adjustment_type, created_at
             FROM invex.reason_codes
             WHERE is_deleted = FALSE`;
  const values = [];

  if (type === 'INCREASE' || type === 'DECREASE') {
    sql += ` AND adjustment_type IN ($1, 'BOTH')`;
    values.push(type);
  }

  sql += ` ORDER BY code`;
  const result = await query(sql, values);
  return result.rows;
};

/**
 * Get a single reason code by ID (active only).
 */
const getById = async (id) => {
  const result = await query(
    `SELECT id, code, description, adjustment_type, is_deleted, created_at
     FROM invex.reason_codes
     WHERE id = $1 AND is_deleted = FALSE`,
    [id]
  );
  return result.rows[0] || null;
};

module.exports = { getAll, getById };
