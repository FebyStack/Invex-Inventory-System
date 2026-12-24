// Scoped read queries for Ask Invex. Each function returns only its listed columns and at most 51 rows
// (so the caller can tell there were more than 50). locationId null = every location. Soft-deleted rows never show.
const { query } = require('../src/config/db');
const { escapeLike } = require('../src/utils/input');
const { tookAll, movedAll } = require('./countModel');

const MAX_ROWS = 51;
const rowsOf = async (sql, params) => (await query(sql, params)).rows;

// Damerau-Levenshtein distance (two swapped neighbours count as one edit: "hotdgo" -> "Hotdog"),
// for near spellings of products and location shorthands.
const editDistance = (a, b) => {
  let before = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
    }
    [before, prev] = [prev, cur];
  }
  return prev[b.length];
};

// "main 2" / "main2" / "mian2" -> "Main Store 2"; "ware" -> "Warehouse". Both sides lose case, spaces and
// punctuation; the typed letters (3 or more) must start the name's letters (one typo allowed from 4 letters),
// and a typed trailing number must equal the name's.
const compact = (s) => {
  const [, letters, num] = String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').match(/^(.*?)(\d+)?$/u);
  return { letters, num: num ?? null };
};
const isShorthand = (typed, name) => {
  const t = compact(typed);
  const n = compact(name);
  if (t.letters.length < 3 || (t.num !== null && t.num !== n.num)) return false;
  if (n.letters.startsWith(t.letters)) return true;
  return t.letters.length >= 4
    && [-1, 0, 1].some((k) => editDistance(t.letters, n.letters.slice(0, t.letters.length + k)) <= 1);
};

const findLocations = async (text) => {
  const exact = await rowsOf(
    `SELECT id, name, code FROM invex.locations
      WHERE is_deleted = FALSE AND (lower(name) = lower($1) OR lower(code) = lower($1))
      ORDER BY name LIMIT ${MAX_ROWS}`, [String(text).trim()]);
  if (exact.length > 0) return exact;
  const all = await rowsOf('SELECT id, name, code FROM invex.locations WHERE is_deleted = FALSE ORDER BY name');
  return all.filter((l) => isShorthand(text, l.name)).slice(0, MAX_ROWS);
};

const listLocationNames = async (locationId) => (await rowsOf(
  `SELECT name FROM invex.locations
    WHERE is_deleted = FALSE AND ($1::int IS NULL OR id = $1) ORDER BY name`, [locationId])).map((r) => r.name);

// "Dermavex 250 mg": strengths are told apart in every answer, and may be typed in a question.
const LABEL = 'invex.fn_product_label(p.name, p.strength)';

// Products someone may ask about: all of them, or those ever stocked at their one site.
const IN_SCOPE = (param) => `p.is_deleted = FALSE AND (${param}::int IS NULL
            OR EXISTS (SELECT 1 FROM invex.product_stock ps WHERE ps.product_id = p.id AND ps.location_id = ${param}))`;

// Products in scope whose name (with or without its strength) or code is a near spelling of the text: edit distance 2,
// or 1 for 6 characters or fewer.
const nearProducts = async (text, locationId) => {
  const typed = text.toLowerCase();
  const all = await rowsOf(`SELECT p.id, ${LABEL} AS name, p.sku, p.name AS plain FROM invex.products p WHERE ${IN_SCOPE('$1')}`, [locationId]);
  const distance = (p) => Math.min(...[p.name, p.plain, p.sku].map((c) => {
    const d = editDistance(typed, c.toLowerCase());
    return d <= (c.length <= 6 ? 1 : 2) ? d : Infinity;
  }));
  return all.map((p) => ({ p, d: distance(p) })).filter((x) => x.d !== Infinity)
    .sort((a, b) => a.d - b.d || a.p.name.localeCompare(b.p.name))
    .slice(0, 6).map(({ p: { id, name, sku } }) => ({ id, name, sku }));
};

const findProducts = async (text, locationId) => {
  const trimmed = String(text).trim();
  if (!trimmed) return [];
  const found = await rowsOf(
    `SELECT p.id, ${LABEL} AS name, p.sku
       FROM invex.products p
      WHERE ${IN_SCOPE('$2')}
        AND (${LABEL} ILIKE '%' || $1 || '%' ESCAPE '\\' OR p.sku ILIKE '%' || $1 || '%' ESCAPE '\\')
      ORDER BY (lower(p.name) = lower($3)) DESC, p.name, p.strength LIMIT 6`, [escapeLike(trimmed), locationId, trimmed]);
  return found.length > 0 ? found : nearProducts(trimmed, locationId);
};

const stockOfProduct = (productId, locationId) => rowsOf(
  `SELECT ${LABEL} AS product_name, p.sku, l.name AS location_name,
          ps.on_hand, ps.expired, ps.low_level
     FROM invex.vw_usable_stock ps
     JOIN invex.products p ON p.id = ps.product_id AND p.is_deleted = FALSE
     JOIN invex.locations l ON l.id = ps.location_id AND l.is_deleted = FALSE
    WHERE ps.product_id = $1 AND ($2::int IS NULL OR ps.location_id = $2)
    ORDER BY l.name LIMIT ${MAX_ROWS}`, [productId, locationId]);

// expiring: expiry from today to today + days, any recorded quantity (batch quantities are often left at 0).
// expired: past expiry and still holding stock, newest expiry first; days (or null for no limit) looks back.
const expiringBatches = ({ days, locationId, status = 'expiring' }) => rowsOf(
  `WITH t AS (SELECT (now() AT TIME ZONE 'Asia/Manila')::date AS today)
   SELECT ${LABEL} AS product_name, p.sku, pb.batch_no, l.name AS location_name, pb.quantity,
          to_char(pb.expiry_date, 'YYYY-MM-DD') AS expiry_date,
          (pb.expiry_date - t.today)::int AS days_until_expiry
     FROM t, invex.product_batches pb
     JOIN invex.products p ON p.id = pb.product_id AND p.is_deleted = FALSE
     JOIN invex.locations l ON l.id = pb.location_id AND l.is_deleted = FALSE
    WHERE pb.is_deleted = FALSE
      AND CASE WHEN $3::text = 'expired'
               THEN pb.expiry_date < t.today AND pb.quantity > 0 AND ($1::int IS NULL OR pb.expiry_date >= t.today - $1::int)
               ELSE pb.expiry_date BETWEEN t.today AND t.today + $1::int END
      AND ($2::int IS NULL OR pb.location_id = $2)
    ORDER BY CASE WHEN $3::text = 'expired' THEN pb.expiry_date END DESC, pb.expiry_date, p.name LIMIT ${MAX_ROWS}`,
  [days ?? null, locationId, status]);

// A naive TIMESTAMP column as an Asia/Manila calendar date, whatever the session time zone is.
const manilaDate = (col) => `((${col} AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'Asia/Manila')::date`;

// from/to ('YYYY-MM-DD', inclusive, Manila) replace the days window when given. With `hide` a movement that took all there was has no number
// (countModel.tookAll).
const productMovements = ({ productId, days, from = null, to = null, locationId, hide = false }) => rowsOf(
  `SELECT m.movement_date, ${LABEL} AS product_name, p.sku, l.name AS location_name,
          CASE WHEN NOT ${movedAll('m', '$6')} THEN m.quantity_change::int END AS quantity_change, m.source_type
     FROM invex.stock_movements m
     JOIN invex.products p ON p.id = m.product_id AND p.is_deleted = FALSE
     JOIN invex.locations l ON l.id = m.location_id AND l.is_deleted = FALSE
    WHERE m.product_id = $1
      AND CASE WHEN $4::date IS NULL THEN m.movement_date > now() - make_interval(days => $2::int)
               ELSE ${manilaDate('m.movement_date')} BETWEEN $4::date AND $5::date END
      AND ($3::int IS NULL OR m.location_id = $3)
    ORDER BY m.movement_date DESC, m.source_type, m.movement_id DESC, m.location_id LIMIT ${MAX_ROWS}`, [productId, from ? null : days, locationId, from, to, hide]);

/** Orders and transfers. How much is on its way to `locationId` is not said: it is counted there first. `hide` as above. */
const orders = ({ type, days, from = null, to = null, locationId, hide = false }) => rowsOf(
  `SELECT o.order_date, o.order_type, o.reference_no, sl.name AS source_location_name, dl.name AS destination_location_name, o.item_count, o.total_quantity
     FROM (SELECT o.id, o.order_date, o.order_type, o.reference_no, o.source_location_id, o.destination_location_id,
                  (SELECT count(*)::int FROM invex.order_items i WHERE i.order_id = o.id AND NOT i.is_deleted) AS item_count,
                  (SELECT CASE WHEN NOT ($6::boolean AND bool_or(${tookAll('i.product_id', 'COALESCE(o.source_location_id, o.destination_location_id)', "'ORDER'", 'o.id')}) IS TRUE) THEN COALESCE(sum(i.quantity), 0)::float8 END
                     FROM invex.order_items i WHERE i.order_id = o.id AND NOT i.is_deleted) AS total_quantity
             FROM invex.orders o WHERE NOT o.is_deleted
           UNION ALL
           SELECT t.id, t.sent_at::timestamp, 'TRANSFER', 'TRANSFER-' || t.id, t.from_location_id, t.to_location_id,
                  (SELECT count(*)::int FROM invex.transfer_items i WHERE i.transfer_id = t.id AND i.sent IS NOT NULL),
                  CASE WHEN t.received_at IS NOT NULL OR t.to_location_id IS DISTINCT FROM $3
                       THEN (SELECT CASE WHEN NOT ($6::boolean AND bool_or(${tookAll('i.product_id', '$3', "'TRANSFER'", 't.id')}) IS TRUE) THEN COALESCE(sum(i.sent), 0)::float8 END
                               FROM invex.transfer_items i WHERE i.transfer_id = t.id) END
             FROM invex.transfers t WHERE t.sent_at IS NOT NULL AND t.status <> 'cancelled') o
     LEFT JOIN invex.locations sl ON sl.id = o.source_location_id
     LEFT JOIN invex.locations dl ON dl.id = o.destination_location_id
    WHERE CASE WHEN $4::date IS NULL THEN o.order_date > now() - make_interval(days => $2::int)
               ELSE ${manilaDate('o.order_date')} BETWEEN $4::date AND $5::date END
      AND ($1::text IS NULL OR o.order_type = $1)
      AND ($3::int IS NULL OR o.source_location_id = $3 OR o.destination_location_id = $3)
    ORDER BY o.order_date DESC, o.id DESC LIMIT ${MAX_ROWS}`, [type ?? null, from ? null : days, locationId, from, to, hide]);

// Fast movers leave out products that sold nothing; slow movers keep them.
const topMovers = ({ direction, days, locationId, limit = 10 }) => rowsOf(
  `SELECT product_name, sku, location_name, units_out::float8 AS units_out, on_hand
     FROM invex.fn_top_movers($1::int, $2::int, ${MAX_ROWS}, $4::boolean)
    WHERE $4::boolean OR units_out > 0
    ORDER BY CASE WHEN $4::boolean THEN units_out ELSE -units_out END, product_name, location_name
    LIMIT LEAST($3::int, ${MAX_ROWS})`,
  [locationId, days, limit, direction === 'slow']);

const recentActivity = ({ action, days, limit = 20, locationId }) => rowsOf(
  `SELECT a.created_at, COALESCE(u.username, d.name) AS username, a.action, a.entity_type, a.entity_id, l.name AS location_name
     FROM invex.activity_logs a
     LEFT JOIN invex.users u ON u.id = a.user_id
     LEFT JOIN invex.devices d ON d.id = a.device_id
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

// Retry: the user said this remembered pick was wrong. Deletes the row and returns { tool, params }, or null.
const forget = withoutMemory(null, async (userId, norm) => (await rowsOf(
  'DELETE FROM invex.ask_history WHERE user_id = $1 AND question_norm = $2 RETURNING tool, params',
  [userId, norm]))[0] ?? null);

const recentQuestions = withoutMemory([], async (userId, limit = 5) => (await rowsOf(
  'SELECT question FROM invex.ask_history WHERE user_id = $1 ORDER BY last_used_at DESC, id DESC LIMIT $2',
  [userId, limit])).map((r) => r.question));

module.exports = {
  findLocations, listLocationNames, findProducts, stockOfProduct, expiringBatches, productMovements, orders,
  manilaDate, topMovers, recentActivity, auditChanges, normalizeQuestion, getRemembered, remember, forget, recentQuestions, isShorthand, editDistance,
};
