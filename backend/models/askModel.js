// Scoped read queries for Ask Invex. Each function returns only its listed columns and at most 51 rows
// (so the caller can tell there were more than 50). locationId null = every location. Soft-deleted rows never show.
const { query } = require('../src/config/db');

const MAX_ROWS = 51;
const rowsOf = async (sql, params) => (await query(sql, params)).rows;
const escapeLike = (text) => text.replace(/[\\%_]/g, '\\$&');

const findLocations = (text) => rowsOf(
  `SELECT id, name, code FROM invex.locations
    WHERE is_deleted = FALSE AND (lower(name) = lower($1) OR lower(code) = lower($1))
    ORDER BY name LIMIT ${MAX_ROWS}`, [String(text).trim()]);

const listLocationNames = async (locationId) => (await rowsOf(
  `SELECT name FROM invex.locations
    WHERE is_deleted = FALSE AND ($1::int IS NULL OR id = $1) ORDER BY name`, [locationId])).map((r) => r.name);

const findProducts = async (text, locationId) => {
  const trimmed = String(text).trim();
  if (!trimmed) return [];
  const pattern = escapeLike(trimmed);
  if (locationId != null) {
    return rowsOf(
      `SELECT p.id, p.name, ps.location_sku AS sku
         FROM invex.products p
         JOIN invex.product_stock ps ON ps.product_id = p.id AND ps.location_id = $2 AND ps.location_sku IS NOT NULL
        WHERE p.is_deleted = FALSE
          AND (p.name ILIKE '%' || $1 || '%' ESCAPE '\\' OR ps.location_sku ILIKE '%' || $1 || '%' ESCAPE '\\')
        ORDER BY (lower(p.name) = lower($3)) DESC, p.name LIMIT 6`, [pattern, locationId, trimmed]);
  }
  return rowsOf(
    `SELECT p.id, p.name, p.sku
       FROM invex.products p
      WHERE p.is_deleted = FALSE
        AND (p.name ILIKE '%' || $1 || '%' ESCAPE '\\' OR p.sku ILIKE '%' || $1 || '%' ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM invex.product_stock ps
                         WHERE ps.product_id = p.id AND ps.location_sku ILIKE '%' || $1 || '%' ESCAPE '\\'))
      ORDER BY (lower(p.name) = lower($2)) DESC, p.name LIMIT 6`, [pattern, trimmed]);
};

const stockOfProduct = (productId, locationId) => rowsOf(
  `SELECT p.name AS product_name, ps.location_sku AS sku, l.name AS location_name,
          ps.quantity AS on_hand, p.reorder_level
     FROM invex.product_stock ps
     JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
     JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
    WHERE ps.product_id = $1 AND ps.location_sku IS NOT NULL AND ($2::int IS NULL OR ps.location_id = $2)
    ORDER BY l.name LIMIT ${MAX_ROWS}`, [productId, locationId]);

const expiringBatches = ({ days, locationId }) => rowsOf(
  `SELECT p.name AS product_name, COALESCE(ps.location_sku, p.sku) AS sku, pb.batch_no, l.name AS location_name, pb.quantity,
          to_char(pb.expiry_date, 'YYYY-MM-DD') AS expiry_date,
          (pb.expiry_date - CURRENT_DATE)::int AS days_until_expiry
     FROM invex.product_batches pb
     JOIN invex.products p ON p.id = pb.product_id AND p.is_deleted = FALSE
     JOIN invex.locations l ON l.id = pb.location_id AND l.is_deleted = FALSE
     LEFT JOIN invex.product_stock ps ON ps.product_id = pb.product_id AND ps.location_id = pb.location_id
    WHERE pb.is_deleted = FALSE AND pb.quantity > 0
      AND pb.expiry_date <= CURRENT_DATE + $1::int
      AND ($2::int IS NULL OR pb.location_id = $2)
    ORDER BY pb.expiry_date, p.name LIMIT ${MAX_ROWS}`, [days, locationId]);

const productMovements = ({ productId, days, locationId }) => rowsOf(
  `SELECT m.movement_date, p.name AS product_name, COALESCE(ps.location_sku, p.sku) AS sku, l.name AS location_name,
          m.quantity_change::int AS quantity_change, m.source_type
     FROM invex.stock_movements m
     JOIN invex.products p ON p.id = m.product_id AND p.is_deleted = FALSE
     JOIN invex.locations l ON l.id = m.location_id AND l.is_deleted = FALSE
     LEFT JOIN invex.product_stock ps ON ps.product_id = m.product_id AND ps.location_id = m.location_id
    WHERE m.product_id = $1 AND m.movement_date > now() - make_interval(days => $2::int)
      AND ($3::int IS NULL OR m.location_id = $3)
    ORDER BY m.movement_date DESC LIMIT ${MAX_ROWS}`, [productId, days, locationId]);

const orders = ({ type, days, locationId }) => rowsOf(
  `SELECT o.order_date, o.order_type, o.reference_no,
          sl.name AS source_location_name, dl.name AS destination_location_name,
          COUNT(oi.id)::int AS item_count, COALESCE(SUM(oi.quantity), 0)::int AS total_quantity
     FROM invex.orders o
     LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
     LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
     LEFT JOIN invex.order_items oi ON oi.order_id = o.id AND oi.is_deleted = FALSE
    WHERE o.is_deleted = FALSE AND o.order_date > now() - make_interval(days => $2::int)
      AND ($1::text IS NULL OR o.order_type = $1)
      AND ($3::int IS NULL OR o.source_location_id = $3 OR o.destination_location_id = $3)
    GROUP BY o.id, sl.name, dl.name
    ORDER BY o.order_date DESC, o.id DESC LIMIT ${MAX_ROWS}`, [type ?? null, days, locationId]);

// Fast movers leave out products that sold nothing; slow movers keep them.
const topMovers = ({ direction, days, locationId, limit = 10 }) => rowsOf(
  `SELECT product_name, sku, location_name, units_out::int AS units_out, on_hand
     FROM invex.fn_top_movers($1::int, $2::int, ${MAX_ROWS}, $4::boolean)
    WHERE $4::boolean OR units_out > 0
    ORDER BY CASE WHEN $4::boolean THEN units_out ELSE -units_out END, product_name, location_name
    LIMIT LEAST($3::int, ${MAX_ROWS})`,
  [locationId, days, limit, direction === 'slow']);

const recentActivity = ({ action, days, limit = 20, locationId }) => rowsOf(
  `SELECT a.created_at, u.username, a.action, a.entity_type, a.entity_id, l.name AS location_name
     FROM invex.activity_logs a
     JOIN invex.users u ON u.id = a.user_id
     LEFT JOIN invex.locations l ON l.id = a.location_id
    WHERE a.created_at > now() - make_interval(days => $2::int)
      AND ($1::text IS NULL OR a.action = $1)
      AND ($3::int IS NULL OR a.location_id = $3)
    ORDER BY a.created_at DESC, a.id DESC LIMIT LEAST($4::int, ${MAX_ROWS})`, [action ?? null, days, locationId, limit]);

const auditChanges = ({ table, action, days, limit = 20 }) => rowsOf(
  `SELECT changed_at, table_name, record_id, action, changed_by_name
     FROM invex.vw_audit_trail
    WHERE changed_at > now() - make_interval(days => $3::int)
      AND ($1::text IS NULL OR table_name = $1) AND ($2::text IS NULL OR action = $2)
    ORDER BY changed_at DESC, id DESC LIMIT LEAST($4::int, ${MAX_ROWS})`, [table ?? null, action ?? null, days, limit]);

// Question memory: one row per (user, normalised question), the 50 most recently used kept.
const normalizeQuestion = (text) => String(text).normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Migration 011 may not be applied yet (undefined_table 42P01): memory is then unavailable, not fatal.
let warned = false;
const withoutMemory = (fallback, fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    if (e.code !== '42P01') throw e;
    if (!warned) {
      warned = true;
      console.warn('Ask Invex: migration 011_ask.sql is not applied; question memory is off.');
    }
    return fallback;
  }
};

const getRemembered = withoutMemory(null, async (userId, norm) => (await rowsOf(
  'SELECT tool, params, rows_hash, answer FROM invex.ask_history WHERE user_id = $1 AND question_norm = $2',
  [userId, norm]))[0] ?? null);

const remember = withoutMemory(undefined, async (userId, { norm, question, tool, params, rowsHash, answer }) => {
  await query(
    `INSERT INTO invex.ask_history (user_id, question_norm, question, tool, params, rows_hash, answer)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id, question_norm) DO UPDATE SET
       question = EXCLUDED.question, tool = EXCLUDED.tool, params = EXCLUDED.params,
       rows_hash = EXCLUDED.rows_hash, answer = EXCLUDED.answer,
       use_count = invex.ask_history.use_count + 1, last_used_at = now()`,
    [userId, norm, question, tool, JSON.stringify(params), rowsHash, answer]);
  await query(
    `DELETE FROM invex.ask_history WHERE user_id = $1 AND id NOT IN
       (SELECT id FROM invex.ask_history WHERE user_id = $1 ORDER BY last_used_at DESC, id DESC LIMIT 50)`, [userId]);
});

const recentQuestions = withoutMemory([], async (userId, limit = 5) => (await rowsOf(
  'SELECT question FROM invex.ask_history WHERE user_id = $1 ORDER BY last_used_at DESC, id DESC LIMIT $2',
  [userId, limit])).map((r) => r.question));

module.exports = {
  findLocations, listLocationNames, findProducts, stockOfProduct, expiringBatches, productMovements, orders,
  topMovers, recentActivity, auditChanges, normalizeQuestion, getRemembered, remember, recentQuestions,
};
