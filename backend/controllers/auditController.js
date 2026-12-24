const { query } = require('../src/config/db');
const { nameOf, TABLES } = require('../src/utils/actionNames');
const { can } = require('../src/utils/capabilities');
const { readTime, manilaDayStart } = require('../src/utils/dbTime');

const ACTIONS = ['INSERT', 'UPDATE', 'DELETE'];
const INT_MAX = 2147483647;
const WHOLE = /^\d+$/;

const isRealDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** Checks the query string. Returns the clean filters, or { error } with the message for a 400. Empty values count as absent. */
function parseFilters(q) {
  const out = {};
  for (const name of ['table_name', 'action', 'changed_by', 'start_date', 'end_date', 'limit', 'offset']) {
    const v = q[name];
    if (v !== undefined && typeof v !== 'string') return { error: `${name} must be given once.` };
    out[name] = v === '' ? undefined : v;
  }

  if (out.action !== undefined) {
    out.action = out.action.toUpperCase();
    if (!ACTIONS.includes(out.action)) return { error: `action must be one of ${ACTIONS.join(', ')}.` };
  }
  if (out.changed_by !== undefined) {
    if (!WHOLE.test(out.changed_by) || Number(out.changed_by) > INT_MAX) return { error: 'changed_by must be a user id (a whole number).' };
    out.changed_by = Number(out.changed_by);
  }
  for (const name of ['start_date', 'end_date']) {
    if (out[name] !== undefined && !isRealDate(out[name])) return { error: `${name} must be a real date written YYYY-MM-DD.` };
  }

  const limit = out.limit ?? '25';
  if (!WHOLE.test(limit) || Number(limit) < 1 || Number(limit) > 100) return { error: 'limit must be a whole number from 1 to 100.' };
  const offset = out.offset ?? '0';
  if (!WHOLE.test(offset) || Number(offset) > INT_MAX) return { error: 'offset must be a whole number, 0 or more.' };
  return { ...out, limit: Number(limit), offset: Number(offset) };
}

/** The row as it was, with the zone in the times of the older columns: '2026-03-10T09:30:00' there is a time of the database. */
const withZone = (data) => data && Object.fromEntries(Object.entries(data).map(([key, value]) => (
  [key, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(value) ? readTime(value) : value])));

/**
 * GET /api/audit-logs
 * Retrieves immutable audit records with filtering, pagination, and JSON state diffs.
 * Admins and the super admin. What changed in an account is only for those who may manage that account.
 */
exports.getAuditLogs = async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    if (filters.error) return res.status(400).json({ success: false, message: filters.error });
    const { table_name, action, changed_by, start_date, end_date, limit: parsedLimit, offset: parsedOffset } = filters;

    // Build dynamic query
    const conditions = [];
    const values = [];
    if (!can(req.user.role, 'users.admins')) {
      values.push(req.user.id);
      conditions.push(`(table_name <> 'users' OR record_id = $1 OR EXISTS (SELECT 1 FROM invex.users x WHERE x.id = record_id AND x.role = 'staff'))`);
    }

    if (table_name) {
      values.push(table_name);
      conditions.push(`table_name = $${values.length}`);
    }

    if (action) {
      values.push(action);
      conditions.push(`action = $${values.length}`);
    }

    if (changed_by !== undefined) {
      values.push(changed_by);
      conditions.push(`changed_by = $${values.length}`);
    }

    if (start_date) {
      values.push(start_date);
      conditions.push(`changed_at >= ${manilaDayStart(`$${values.length}`)}`);
    }

    if (end_date) {
      values.push(end_date);
      conditions.push(`changed_at < ${manilaDayStart(`$${values.length}`, 1)}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Activity-level events live in /api/activity-logs; this endpoint reads row-level diffs only.
    const targetSource = 'invex.vw_audit_trail';

    // Total count query for pagination
    const countQuery = `SELECT COUNT(*) AS total FROM ${targetSource} ${whereClause}`;
    const countResult = await query(countQuery, values);
    const totalCount = parseInt(countResult.rows[0]?.total || 0, 10);

    // Data query with ordering and pagination. A transaction stamps all its rows with one changed_at,
    // so id breaks the tie; without it, tied rows can repeat or vanish between pages.
    const dataQuery = `
      SELECT
        id,
        changed_at,
        table_name,
        record_id,
        action,
        changed_by,
        changed_by_name,
        device_name,
        old_data,
        new_data
      FROM ${targetSource}
      ${whereClause}
      ORDER BY changed_at DESC, id DESC
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `;

    const dataResult = await query(dataQuery, [...values, parsedLimit, parsedOffset]);

    return res.json({
      success: true,
      count: totalCount,
      limit: parsedLimit,
      offset: parsedOffset,
      table_labels: TABLES,
      data: dataResult.rows.map((row) => ({
        ...row, old_data: withZone(row.old_data), new_data: withZone(row.new_data), action_label: nameOf(row.action), table_label: TABLES[row.table_name] ?? row.table_name,
      })),
    });
  } catch (err) {
    if (err.code === '42P01') {
      // undefined_table: migrations 005/009 not applied yet
      return res.status(503).json({ success: false, message: 'Audit trail not set up. Apply migrations 005_audit_logs.sql and 009_views.sql.' });
    }
    return next(err);
  }
};
