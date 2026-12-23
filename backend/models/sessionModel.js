const { createHash, randomBytes } = require('node:crypto');
const { pool } = require('../src/config/db');
const { capabilitiesOf } = require('../src/utils/capabilities');
const { deviceLabel } = require('../src/utils/deviceLabel');

// One row per signed-in device (migration 019). The browser's cookie holds a random token; only its sha256 is stored.
const hash = (token) => createHash('sha256').update(token).digest('hex');

// An open session of someone who may still sign in, with the person as they are in the database right now.
const OPEN = 's.ended_at IS NULL AND s.expires_at > now()';
const PERSON = `invex.users u LEFT JOIN invex.locations l ON l.id = u.location_id`;
const ACTIVE = 'u.id = s.user_id AND u.is_deleted = FALSE AND u.disabled_at IS NULL';
const COLUMNS = 'u.id, u.username, u.full_name, u.email, u.role, u.location_id, l.name AS location_name';

/** The signed-in person as the API and the app know them. */
const toUser = ({ id, username, full_name, email, role, location_id, location_name }) => ({
  id, username, full_name, email, role, location_id, location_name, capabilities: capabilitiesOf(role),
});

/** Opens a session. Returns { id, token }; the token is given out this once. */
async function create(userId, userAgent) {
  const token = randomBytes(32).toString('hex');
  const { rows: [{ id }] } = await pool.query(
    'INSERT INTO invex.sessions (user_id, token_hash, user_agent) VALUES ($1, $2, $3) RETURNING id',
    [userId, hash(token), userAgent?.slice(0, 200) ?? null]);
  return { id, token };
}

/** The person behind session `id`, or null when it ended, expired or the account was disabled. */
async function findUser(id) {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM invex.sessions s JOIN (${PERSON}) ON ${ACTIVE} WHERE s.id = $1 AND ${OPEN}`, [id]);
  return rows[0] ? toUser(rows[0]) : null;
}

/** The session behind a cookie token, marked as used now: { id, user }, or null as above. */
async function use(token) {
  const { rows: [row] } = await pool.query(
    `UPDATE invex.sessions s SET last_used_at = now() FROM ${PERSON}
      WHERE s.token_hash = $1 AND ${OPEN} AND ${ACTIVE} RETURNING s.id AS session_id, ${COLUMNS}`, [hash(token)]);
  return row ? { id: row.session_id, user: toUser(row) } : null;
}

/** Why the session behind a cookie token is not open: { code, userId? }. `code` is null when it is open after all. */
async function whyClosed(token) {
  const { rows: [row] } = token ? await pool.query(
    `SELECT s.user_id, s.ended_at IS NOT NULL OR u.is_deleted OR u.disabled_at IS NOT NULL AS ended, s.expires_at <= now() AS expired
       FROM invex.sessions s JOIN invex.users u ON u.id = s.user_id WHERE s.token_hash = $1`, [hash(token)]) : { rows: [] };
  if (!row) return { code: 'NO_SESSION' };
  if (row.expired) return { code: 'SESSION_EXPIRED' };
  return row.ended ? { code: 'SESSION_ENDED', userId: row.user_id } : { code: null };
}

/** Notes that a device synced now and how many records it still holds, when it says so. */
async function synced(id, waiting) {
  const count = typeof waiting === 'string' && /^\d+$/.test(waiting) ? Number(waiting) : waiting;
  await pool.query('UPDATE invex.sessions SET last_sync_at = now(), waiting = COALESCE($2, waiting) WHERE id = $1',
    [id, Number.isInteger(count) && count >= 0 && count <= 1_000_000 ? count : null]);
}

/** The devices someone is signed in on, last used first. `currentId` is the session that is asking. */
async function list(userId, currentId) {
  const { rows } = await pool.query(
    `SELECT s.id, s.user_agent, s.created_at, s.last_used_at, s.last_sync_at, s.waiting FROM invex.sessions s
      WHERE s.user_id = $1 AND ${OPEN} ORDER BY s.last_used_at DESC, s.id DESC`, [userId]);
  return rows.map(({ user_agent, ...row }) => ({ ...row, device: deviceLabel(user_agent), current: row.id === currentId }));
}

/**
 * Ends someone's open sessions: one (`id`), all but one (`exceptId`), or all. Returns the ids that ended; the caller
 * passes them to realtimeService.closeSessions once the change is committed.
 */
async function end(userId, { id = null, exceptId = null } = {}, db = pool) {
  const { rows } = await db.query(
    `UPDATE invex.sessions s SET ended_at = now()
      WHERE s.user_id = $1 AND ${OPEN} AND ($2::int IS NULL OR s.id = $2) AND ($3::int IS NULL OR s.id <> $3)
      RETURNING s.id`, [userId, id, exceptId]);
  return rows.map((row) => row.id);
}

/** Someone signs out: ends and expires the session behind a cookie token, so a copy of the cookie is worth nothing. Returns { id, user_id }, or undefined when it was not open. */
async function endByToken(token) {
  const { rows } = await pool.query(
    `UPDATE invex.sessions s SET ended_at = now(), expires_at = now() WHERE s.token_hash = $1 AND ${OPEN} RETURNING s.id, s.user_id`, [hash(token)]);
  return rows[0];
}

module.exports = { toUser, create, findUser, use, whyClosed, synced, list, end, endByToken };
