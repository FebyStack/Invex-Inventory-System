const { query } = require('../src/config/db');

/**
 * GET /api/audit-logs
 * Retrieves immutable audit records with filtering, pagination, and JSON state diffs.
 * Super admin only.
 */
exports.getAuditLogs = async (req, res, next) => {
  try {
    const {
      table_name,
      action,
      changed_by,
      start_date,
      end_date,
      limit = 25,
      offset = 0,
    } = req.query;

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 100);
    const parsedOffset = Math.max(parseInt(offset, 10) || 0, 0);

    // Build dynamic query
    const conditions = [];
    const values = [];

    if (table_name) {
      values.push(table_name);
      conditions.push(`table_name = $${values.length}`);
    }

    if (action) {
      values.push(action.toUpperCase());
      conditions.push(`action = $${values.length}`);
    }

    if (changed_by) {
      values.push(parseInt(changed_by, 10));
      conditions.push(`changed_by = $${values.length}`);
    }

    if (start_date) {
      values.push(start_date);
      conditions.push(`changed_at >= $${values.length}::timestamp`);
    }

    if (end_date) {
      values.push(end_date);
      conditions.push(`changed_at < $${values.length}::date + 1`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Activity-level events live in /api/activity-logs; this endpoint reads row-level diffs only.
    const targetSource = 'invex.vw_audit_trail';

    // Total count query for pagination
    const countQuery = `SELECT COUNT(*) AS total FROM ${targetSource} ${whereClause}`;
    const countResult = await query(countQuery, values);
    const totalCount = parseInt(countResult.rows[0]?.total || 0, 10);

    // Data query with ordering and pagination
    const dataQuery = `
      SELECT 
        id,
        changed_at,
        table_name,
        record_id,
        action,
        changed_by,
        changed_by_name,
        old_data,
        new_data
      FROM ${targetSource}
      ${whereClause}
      ORDER BY changed_at DESC
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `;

    const dataResult = await query(dataQuery, [...values, parsedLimit, parsedOffset]);

    return res.json({
      success: true,
      count: totalCount,
      limit: parsedLimit,
      offset: parsedOffset,
      data: dataResult.rows,
    });
  } catch (err) {
    if (err.code === '42P01') {
      // undefined_table: migrations 005/009 not applied yet
      return res.status(503).json({ success: false, message: 'Audit trail not set up. Apply migrations 005_audit_logs.sql and 009_views.sql.' });
    }
    return next(err);
  }
};
