const { query } = require('../src/config/db');
const { manilaDayStart } = require('../src/utils/dbTime');

/**
 * Fetch activity logs with optional filters. All filters are AND-combined.
 * Joins users + locations for display. Soft-deleted users still appear
 * (we want to keep the audit trail readable even after a user is removed).
 *
 * @param {object} filters
 * @param {number} [filters.user_id]
 * @param {string} [filters.action]        Exact action string (e.g. 'LOGIN')
 * @param {string} [filters.entity_type]   e.g. 'products', 'users'
 * @param {number} [filters.location_id]
 * @param {string} [filters.start_date]    ISO date: this day in Manila and later
 * @param {string} [filters.end_date]      ISO date: up to and with this day in Manila
 * @param {string} [filters.search]        Substring match on action/entity_type/details
 * @param {number} [filters.limit]         Default 200, capped at 1000
 * @param {number} [filters.offset]        Default 0
 */
const getAll = async (filters = {}) => {
  const conditions = [];
  const values = [];
  let idx = 1;

  if (filters.user_id) {
    conditions.push(`al.user_id = $${idx++}`);
    values.push(filters.user_id);
  }
  if (filters.action) {
    conditions.push(`al.action = $${idx++}`);
    values.push(filters.action);
  }
  if (filters.entity_type) {
    conditions.push(`al.entity_type = $${idx++}`);
    values.push(filters.entity_type);
  }
  if (filters.location_id) {
    conditions.push(`al.location_id = $${idx++}`);
    values.push(filters.location_id);
  }
  if (filters.start_date) {
    conditions.push(`al.created_at >= ${manilaDayStart(`$${idx++}`)}`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    conditions.push(`al.created_at < ${manilaDayStart(`$${idx++}`, 1)}`);
    values.push(filters.end_date);
  }
  if (filters.search) {
    conditions.push(
      `(al.action ILIKE $${idx} OR al.entity_type ILIKE $${idx} OR al.details ILIKE $${idx} OR u.username ILIKE $${idx})`
    );
    values.push(`%${filters.search}%`);
    idx++;
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(parseInt(filters.limit, 10) || 200, 1000);
  const offset = Math.min(Math.max(parseInt(filters.offset, 10) || 0, 0), 2147483647);

  const result = await query(
    `SELECT al.id, al.user_id, u.username, u.full_name, u.role,
            al.action, al.entity_type, al.entity_id, al.details,
            al.location_id, l.name AS location_name, l.code AS location_code,
            al.device_id, d.name AS device_name, al.created_at
     FROM invex.activity_logs al
     LEFT JOIN invex.users u ON u.id = al.user_id
     LEFT JOIN invex.devices d ON d.id = al.device_id
     LEFT JOIN invex.locations l ON l.id = al.location_id
     ${whereClause}
     ORDER BY al.created_at DESC, al.id DESC
     LIMIT ${limit} OFFSET ${offset}`,
    values
  );
  return result.rows;
};

/**
 * Returns the distinct list of action names + entity types currently in the
 * log table, so the UI can populate filter dropdowns without hard-coding.
 */
const getFacets = async () => {
  const [actions, entities] = await Promise.all([
    query(
      `SELECT DISTINCT action FROM invex.activity_logs WHERE action IS NOT NULL ORDER BY action`
    ),
    query(
      `SELECT DISTINCT entity_type FROM invex.activity_logs WHERE entity_type IS NOT NULL ORDER BY entity_type`
    ),
  ]);
  return {
    actions: actions.rows.map((r) => r.action),
    entity_types: entities.rows.map((r) => r.entity_type),
  };
};

/**
 * Insert an activity_logs row using the supplied DB client. Use this when
 * the activity log must be part of an open transaction — callers that just
 * want fire-and-forget logging should use src/utils/logger.logActivity.
 */
const insertLog = async (client, { user_id, action, entity_type, entity_id, location_id, details }) => {
  const serialized = details == null || typeof details === 'string' ? details : JSON.stringify(details);
  await client.query(
    `INSERT INTO invex.activity_logs
       (user_id, action, entity_type, entity_id, location_id, details, device_id)
     VALUES ($1, $2, $3, $4, $5, $6, NULLIF(current_setting('app.device_id', true), '')::int)`,
    [user_id, action, entity_type, entity_id, location_id, serialized]
  );
};

/** The day (in Manila) a file with this fingerprint was last imported, or undefined. */
const fileImportedOn = async (file, client = { query }) => (await client.query(
  `SELECT to_char(created_at::timestamptz AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS day FROM invex.activity_logs
    WHERE action = 'IMPORT_PRODUCTS' AND details LIKE $1 ORDER BY id DESC LIMIT 1`, [`%"file":"${file}"%`])).rows[0]?.day;

module.exports = { getAll, getFacets, insertLog, fileImportedOn };
