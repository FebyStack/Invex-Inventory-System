const { query } = require('../src/config/db');
const bcrypt = require('bcrypt');

const SALT_ROUNDS = 10;

// Never the password.
const COLUMNS = `u.id, u.username, u.full_name, u.email, u.role, u.location_id, l.name AS location_name, u.disabled_at, u.created_at`;
const FROM = 'FROM invex.users u LEFT JOIN invex.locations l ON l.id = u.location_id WHERE u.is_deleted = FALSE';

const getAllUsers = async () => (await query(`SELECT ${COLUMNS} ${FROM} ORDER BY u.created_at DESC`)).rows;

const getUserById = async (id) => (await query(`SELECT ${COLUMNS} ${FROM} AND u.id = $1`, [id])).rows[0] || null;

/**
 * The account a person means when signing in, with its password hash. Capitals do not matter. A username wins over an
 * email; older data may hold two that differ only in capitals (or repeat an email), and then only what names exactly
 * one account counts.
 */
const findForSignIn = async (typed) => {
  const { rows } = await query(
    `SELECT ${COLUMNS}, u.password ${FROM} AND (LOWER(u.username) = LOWER($1) OR LOWER(u.email) = LOWER($1))`, [typed]);
  const exact = rows.find((user) => user.username === typed);
  if (exact) return exact;
  const named = rows.filter((user) => user.username.toLowerCase() === typed.toLowerCase());
  const found = named.length ? named : rows;
  return found.length === 1 ? found[0] : null;
};

/**
 * True when another account has this username, whatever the capitals. Deleted accounts keep theirs. Checked here
 * because an index could not be added to older data that already holds such a pair.
 */
const usernameTaken = async (username, exceptId = null) => (await query(
  'SELECT 1 FROM invex.users WHERE LOWER(username) = LOWER($1) AND id IS DISTINCT FROM $2',
  [username, exceptId])).rows.length > 0;

/** True when another account already has this email. Checked here because older data may repeat one. */
const emailTaken = async (email, exceptId = null) => (await query(
  `SELECT 1 FROM invex.users WHERE LOWER(email) = LOWER($1) AND is_deleted = FALSE AND id IS DISTINCT FROM $2`,
  [email, exceptId])).rows.length > 0;

/** Hashes the password before storing it. Returns the new id. */
const createUser = async ({ username, full_name, email, password, role, location_id }) => (await query(
  `INSERT INTO invex.users (username, full_name, email, password, role, location_id)
   VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
  [username, full_name, email, await bcrypt.hash(password, SALT_ROUNDS), role, location_id])).rows[0].id;

/**
 * Changes the given fields inside the caller's transaction; an undefined one is left alone.
 * @param {object} data - any of { username, full_name, email, role, location_id, password, disabled_at }
 */
const updateUser = async (client, id, { password, ...data }) => {
  const columns = { ...data, ...(password && { password: await bcrypt.hash(password, SALT_ROUNDS) }) };
  const changes = Object.entries(columns).filter(([, value]) => value !== undefined);
  if (!changes.length) return;
  await client.query(
    `UPDATE invex.users SET ${changes.map(([column], i) => `${column} = $${i + 2}`).join(', ')} WHERE id = $1`,
    [id, ...changes.map(([, value]) => value)]);
};

/** Removes a row created moments ago whose sign-in account could not be made (nothing refers to it yet). */
const deleteNewUser = async (id) => {
  await query('DELETE FROM invex.users WHERE id = $1', [id]);
};

module.exports = { getAllUsers, getUserById, findForSignIn, usernameTaken, emailTaken, createUser, updateUser, deleteNewUser };
