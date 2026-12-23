const { query } = require('../src/config/db');
const bcrypt = require('bcrypt');
const { rolesWith } = require('../src/utils/capabilities');
const { plain, sameUsername } = require('../src/utils/username');

const SALT_ROUNDS = 10;

// Never the password or the PIN.
const COLUMNS = `u.id, u.username, u.full_name, u.email, u.role, u.location_id, l.name AS location_name, u.disabled_at, u.created_at, u.guide_seen_at,
  u.pin_hash IS NOT NULL AS has_pin, CASE WHEN u.pin_locked_until > now() THEN u.pin_locked_until END AS pin_locked_until`;
const FROM = 'FROM invex.users u LEFT JOIN invex.locations l ON l.id = u.location_id WHERE u.is_deleted = FALSE';

const getAllUsers = async () => (await query(`SELECT ${COLUMNS} ${FROM} ORDER BY u.created_at DESC`)).rows;

const getUserById = async (id) => (await query(`SELECT ${COLUMNS} ${FROM} AND u.id = $1`, [id])).rows[0] || null;

// As sameUsername() compares them. $1 has been through plain().
const SAME_USERNAME = 'LOWER(normalize(btrim(username), NFC)) = LOWER($1)';

/**
 * The account a person means when signing in, with its password hash. Capitals do not matter. A username wins over an
 * email; older data may hold two that differ only in capitals (or repeat an email), and then only what names exactly
 * one account counts.
 */
const findForSignIn = async (typed) => {
  const { rows } = await query(
    `SELECT ${COLUMNS}, u.password ${FROM} AND (${SAME_USERNAME} OR LOWER(u.email) = LOWER($2))`, [plain(typed), typed.trim()]);
  const exact = rows.find((user) => user.username === typed);
  if (exact) return exact;
  const named = rows.filter((user) => sameUsername(user.username, typed));
  const found = named.length ? named : rows;
  return found.length === 1 ? found[0] : null;
};

/**
 * True when another account has this username or one that looks the same. Deleted accounts keep theirs. Checked here
 * because an index could not be added to older data that already holds such a pair; whoever saves a username waits for
 * the one before until the transaction ends, so two at the same moment cannot both pass.
 */
const usernameTaken = async (client, username, exceptId = null) => {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('invex.users.username'))");
  return (await client.query(
    `SELECT 1 FROM invex.users WHERE ${SAME_USERNAME} AND id IS DISTINCT FROM $2`, [plain(username), exceptId])).rows.length > 0;
};

/** True when another account already has this email. Checked here because older data may repeat one. */
const emailTaken = async (email, exceptId = null) => (await query(
  `SELECT 1 FROM invex.users WHERE LOWER(email) = LOWER($1) AND is_deleted = FALSE AND id IS DISTINCT FROM $2`,
  [email, exceptId])).rows.length > 0;

/** Takes a moment on purpose: hash before a transaction starts, so that no row stays locked meanwhile. */
const hashPassword = (password) => bcrypt.hash(password, SALT_ROUNDS);

/** `password` comes from hashPassword. Returns the new id. */
const createUser = async (client, { username, full_name, email, password, role, location_id }) => (await client.query(
  `INSERT INTO invex.users (username, full_name, email, password, role, location_id)
   VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
  [username, full_name, email, password, role, location_id])).rows[0].id;

/** These accounts as they are now, locked in one order until the transaction ends: a Map of id → account. */
const lockAccounts = async (client, ids) => new Map((await client.query(
  `SELECT id, username, role, location_id, disabled_at FROM invex.users
    WHERE id = ANY($1::int[]) AND is_deleted = FALSE ORDER BY id FOR NO KEY UPDATE`, [ids])).rows.map((user) => [user.id, user]));

/**
 * Changes the given fields inside the caller's transaction; an undefined one is left alone.
 * @param {object} data - any of { username, full_name, email, role, location_id, password (from hashPassword), disabled_at }
 */
const updateUser = async (client, id, data) => {
  const changes = Object.entries(data).filter(([, value]) => value !== undefined);
  if (!changes.length) return;
  await client.query(
    `UPDATE invex.users SET ${changes.map(([column], i) => `${column} = $${i + 2}`).join(', ')} WHERE id = $1`,
    [id, ...changes.map(([, value]) => value)]);
};

// Who may be picked on a shared device of site $1: people who move stock there and have a PIN.
const WORKS_THERE = 'u.role = ANY($2::text[]) AND (u.location_id = $1 OR u.role = ANY($3::text[]))';
const PICKABLE = `u.is_deleted = FALSE AND u.disabled_at IS NULL AND u.pin_hash IS NOT NULL AND ${WORKS_THERE}`;
const pickable = (locationId) => [locationId, rolesWith('stock.move'), rolesWith('sites.all')];

/** { id, full_name }, and `username` for those whose names look the same. */
const peopleAt = async (locationId) => (await query(
  `SELECT id, full_name, username, COUNT(*) OVER (PARTITION BY LOWER(normalize(btrim(regexp_replace(full_name, '\\s+', ' ', 'g')), NFC))) > 1 AS twice
     FROM (SELECT u.id, u.username, COALESCE(NULLIF(u.full_name, ''), u.username) AS full_name FROM invex.users u WHERE ${PICKABLE}) p
    ORDER BY full_name, id`,
  pickable(locationId))).rows.map(({ id, full_name, username, twice }) => ({ id, full_name, ...(twice && { username }) }));

/** Locks one of them, for checking a PIN: with pin_hash, pin_failed, pin_locked_until, pin_changed_at and `locked`. */
const lockPersonAt = async (client, id, locationId) => (await client.query(
  `SELECT u.id, u.username, u.full_name, u.role, u.pin_hash, u.pin_failed, u.pin_locked_until, u.pin_locked_until > now() AS locked, u.pin_changed_at
     FROM invex.users u WHERE ${PICKABLE} AND u.id = $4 FOR NO KEY UPDATE`, [...pickable(locationId), id])).rows[0];

/** The name of someone of the site of a shared device, also without a PIN or gone since: { id, full_name }. Nobody else is named. */
const ofDevice = async (id, deviceId) => (await query(
  `SELECT u.id, COALESCE(NULLIF(u.full_name, ''), u.username) AS full_name FROM invex.users u
    WHERE u.id = $4 AND ${WORKS_THERE.replace('$1', '(SELECT location_id FROM invex.devices WHERE id = $1)')}`, [...pickable(deviceId), id])).rows[0];

/** Sets or removes (null) someone's PIN and ends its lock. */
const setPin = async (client, id, pin) => client.query(
  'UPDATE invex.users SET pin_hash = $2, pin_failed = 0, pin_locked_until = NULL, pin_changed_at = now() WHERE id = $1',
  [id, pin && await bcrypt.hash(pin, SALT_ROUNDS)]);

/** Ends the lock after too many wrong PINs. */
const unlockPin = (id) => query('UPDATE invex.users SET pin_failed = 0, pin_locked_until = NULL WHERE id = $1', [id]);

/** Notes that someone closed the first-use guide; the first time counts. Returns when that was. */
const guideSeen = async (id) => (await query(
  'UPDATE invex.users SET guide_seen_at = COALESCE(guide_seen_at, now()) WHERE id = $1 RETURNING guide_seen_at', [id])).rows[0].guide_seen_at;

/** Removes a row created moments ago whose sign-in account could not be made (nothing refers to it yet). */
const deleteNewUser = async (id) => {
  await query('DELETE FROM invex.users WHERE id = $1', [id]);
};

module.exports = { getAllUsers, getUserById, findForSignIn, usernameTaken, emailTaken, hashPassword, createUser, lockAccounts, updateUser, deleteNewUser, peopleAt, lockPersonAt, ofDevice, setPin, unlockPin, guideSeen };
