const { createHash, randomBytes } = require('node:crypto');
const { pool } = require('../src/config/db');
const { capabilitiesOf } = require('../src/utils/capabilities');
const { deviceLabel } = require('../src/utils/deviceLabel');
const { withTransaction } = require('../src/utils/transaction');

// One row per browser that is signed in (migration 019), as a person or as a shared device (022). The browser's cookie
// holds a random token; only its sha256 is stored.
const hash = (token) => createHash('sha256').update(token).digest('hex');

// An open session of someone who may still sign in, or of a shared device nobody removed, as the database has it now.
const OPEN = 's.ended_at IS NULL AND s.expires_at > now()';
// After a restore a shared device waits until an admin confirms it: one that was removed since the backup would work again. Its
// session is not open, so nothing answers it, but not over either: the app must not hear that, or it clears the device.
const UNCONFIRMED = "s.ended_at = 'infinity'";
const FROM = `FROM invex.sessions s
   LEFT JOIN invex.users u ON u.id = s.user_id AND u.is_deleted = FALSE AND u.disabled_at IS NULL
   LEFT JOIN invex.devices d ON d.id = s.device_id AND d.revoked_at IS NULL
   LEFT JOIN invex.locations l ON l.id = COALESCE(d.location_id, u.location_id)
  WHERE num_nonnulls(u.id, d.id) = 1 AND ${OPEN}`;

/** The signed-in person as the API and the app know them. */
const toUser = ({ id, username, full_name, email, role, location_id, location_name, has_pin, guide_seen_at }) => ({
  id, username, full_name, email, role, location_id, location_name, has_pin, guide_seen_at, capabilities: capabilitiesOf(role),
});
/** The same for a shared device: what staff of its site may do, and nobody yet. */
const toDevice = ({ device_id, device_name, location_id, location_name }) => ({
  id: null, username: null, full_name: null, email: null, role: 'staff', location_id, location_name,
  device: { id: device_id, name: device_name }, capabilities: capabilitiesOf('staff'),
});

/** The open session where `condition` holds for $1: { id, user, last_sync_at }, or null. */
async function find(condition, value, db = pool) {
  const { rows: [row] } = await db.query(
    `SELECT s.id AS session_id, s.last_sync_at, u.id, u.username, u.full_name, u.email, u.role, u.pin_hash IS NOT NULL AS has_pin, u.guide_seen_at,
            d.id AS device_id, d.name AS device_name, l.id AS location_id, l.name AS location_name ${FROM} AND ${condition}`, [value]);
  return row ? { id: row.session_id, last_sync_at: row.last_sync_at, user: row.device_id ? toDevice(row) : toUser(row) } : null;
}

/** Opens a session of a person, or of a shared device: that one lasts until it is removed. Returns { id, token }; the token is given out this once. */
async function create({ userId = null, deviceId = null }, userAgent, db = pool) {
  const token = randomBytes(32).toString('hex');
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO invex.sessions (user_id, device_id, token_hash, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $2::int IS NULL THEN now() + INTERVAL '30 days' ELSE 'infinity' END) RETURNING id`,
    [userId, deviceId, hash(token), userAgent?.slice(0, 200) ?? null]);
  return { id, token };
}

/**
 * Opens a session for the person whose password was just checked: { id, token, user }, with the role and site of this
 * moment. Null when the password or the account changed since `user` was read. The row stays locked meanwhile, so a change
 * at the same moment either comes first or finds this session and ends it.
 */
const signIn = (user, userAgent) => withTransaction(async (client) => {
  const { rowCount } = await client.query(
    'SELECT 1 FROM invex.users WHERE id = $1 AND password = $2 AND is_deleted = FALSE AND disabled_at IS NULL FOR SHARE', [user.id, user.password]);
  if (!rowCount) return null;
  const session = await create({ userId: user.id }, userAgent, client);
  return { ...session, user: (await find('s.id = $1', session.id, client)).user };
});

/** Locks the account and its session, and says whether that is still open and the password still the one `user` was read with, if it was. */
const stillValid = async (client, user, sessionId) => (await client.query(
  `SELECT 1 FROM invex.users u JOIN invex.sessions s ON s.user_id = u.id
    WHERE u.id = $1 AND u.password = COALESCE($2, u.password) AND NOT u.is_deleted AND u.disabled_at IS NULL AND s.id = $3 AND ${OPEN}
      FOR NO KEY UPDATE OF u FOR SHARE OF s`, [user.id, user.password, sessionId])).rowCount > 0;

/** The person or shared device behind session `id`, or null when it ended, expired, or they may not use it any more. */
const findUser = async (id) => (await find('s.id = $1', id))?.user ?? null;

/** The session behind a cookie token, or null as above. */
const findByToken = (token) => find('s.token_hash = $1', hash(token));

/** The same, marked as used now. It is read last, so what comes back is what holds at this moment. */
async function use(token) {
  await pool.query(`UPDATE invex.sessions s SET last_used_at = now() WHERE s.token_hash = $1 AND ${OPEN}`, [hash(token)]);
  const session = await findByToken(token);
  await seen(session?.user.device?.id);
  return session;
}
const seen = async (deviceId) => deviceId && pool.query('UPDATE invex.devices SET last_seen_at = now() WHERE id = $1', [deviceId]);

// What was still on a device when its session was ended can be handed over for this long, and this many records of it.
const HANDOVER = { days: 14, records: 1000 };

/** Whether a cookie token belongs to a shared device in use, confirmed or not: nobody signs in over it, or out. */
const isShared = async (token) => (await pool.query(
  `SELECT 1 FROM invex.sessions s JOIN invex.devices d ON d.id = s.device_id AND d.revoked_at IS NULL WHERE s.token_hash = $1 AND (${OPEN} OR ${UNCONFIRMED})`, [hash(token)])).rowCount > 0;

/** Why the session behind a cookie token is not open: { code, id?, userId?, deviceId? }. `code` is null when it is open after all. */
async function whyClosed(token) {
  const { rows: [row] } = token ? await pool.query(
    `SELECT s.id, s.user_id, s.device_id, d.revoked_at IS NULL AND ${UNCONFIRMED} AS unconfirmed,
            s.expires_at <= now() OR COALESCE(s.ended_at, u.disabled_at, d.revoked_at) < now() - make_interval(days => $2) AS expired,
            s.ended_at IS NOT NULL OR COALESCE(u.is_deleted OR u.disabled_at IS NOT NULL, d.revoked_at IS NOT NULL) AS ended
       FROM invex.sessions s LEFT JOIN invex.users u ON u.id = s.user_id LEFT JOIN invex.devices d ON d.id = s.device_id
      WHERE s.token_hash = $1`, [hash(token), HANDOVER.days]) : { rows: [] };
  if (!row) return { code: 'NO_SESSION' };
  if (row.unconfirmed) return { code: 'DEVICE_UNCONFIRMED' };
  if (row.expired) return { code: 'SESSION_EXPIRED' };
  return row.ended ? { code: 'SESSION_ENDED', id: row.id, userId: row.user_id, deviceId: row.device_id } : { code: null };
}

/** An ended session is over for handing over too: its cookie is worth nothing any more. */
const finish = (id) => pool.query('UPDATE invex.sessions SET expires_at = now(), ended_at = COALESCE(ended_at, now()) WHERE id = $1', [id]);

/** Counts `n` more records that an ended session hands over; a negative `n` takes some back. False when it may not: then it is over. */
async function handsOver(id, n) {
  const { rowCount } = await pool.query('UPDATE invex.sessions SET handed_over = handed_over + $2 WHERE id = $1 AND handed_over + $2 <= $3', [id, n, HANDOVER.records]);
  if (!rowCount) await finish(id);
  return rowCount > 0;
}

/** Notes that a browser synced now and how many records it still holds, when it says so. */
async function synced(id, waiting, deviceId) {
  const count = typeof waiting === 'string' && /^\d+$/.test(waiting) ? Number(waiting) : waiting;
  await pool.query('UPDATE invex.sessions SET last_sync_at = now(), waiting = COALESCE($2, waiting) WHERE id = $1',
    [id, Number.isInteger(count) && count >= 0 && count <= 1_000_000 ? count : null]);
  await seen(deviceId);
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

/** Ends the session of a shared device. Returns the ids, as above. */
async function endDevice(deviceId, db = pool) {
  const { rows } = await db.query(`UPDATE invex.sessions s SET ended_at = now() WHERE s.device_id = $1 AND (${OPEN} OR ${UNCONFIRMED}) RETURNING s.id`, [deviceId]);
  return rows.map((row) => row.id);
}

/** After a restore, before anybody uses that database: no shared device may do anything until it is confirmed. */
const doubtDevices = (db) => db.query('UPDATE invex.sessions SET ended_at = $1 WHERE device_id IS NOT NULL AND ended_at IS NULL', ['infinity']);

/** Someone signs out: ends and expires the session behind a cookie token, so a copy of the cookie is worth nothing. Returns { id, user_id }, or undefined when it was not open. */
async function endByToken(token) {
  const { rows } = await pool.query(
    `UPDATE invex.sessions s SET ended_at = now(), expires_at = now() WHERE s.token_hash = $1 AND ${OPEN} RETURNING s.id, s.user_id`, [hash(token)]);
  return rows[0];
}

module.exports = { HANDOVER, FROM, create, signIn, stillValid, findUser, use, whyClosed, finish, handsOver, synced, list, end, endDevice, doubtDevices, endByToken, UNCONFIRMED, isShared };
