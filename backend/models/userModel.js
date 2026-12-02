const { query } = require('../src/config/db');
const bcrypt = require('bcrypt');

const SALT_ROUNDS = 10;

/**
 * Get all active (non-deleted) users.
 * Never returns the password field.
 */
const getAllUsers = async () => {
  const result = await query(
    `SELECT u.id, u.username, u.full_name, u.email, u.role, u.location_id, u.created_at,
            l.name AS location_name
     FROM invex.users u
     LEFT JOIN invex.locations l ON u.location_id = l.id
     WHERE u.is_deleted = FALSE
     ORDER BY u.created_at DESC`
  );
  return result.rows;
};

/**
 * Get a single active user by ID.
 * Never returns the password field.
 */
const getUserById = async (id) => {
  const result = await query(
    `SELECT u.id, u.username, u.full_name, u.email, u.role, u.location_id, u.created_at,
            l.name AS location_name
     FROM invex.users u
     LEFT JOIN invex.locations l ON u.location_id = l.id
     WHERE u.id = $1 AND u.is_deleted = FALSE`,
    [id]
  );
  return result.rows[0] || null;
};

/**
 * Get a single active user by email (case-insensitive). Used to map Supabase Auth users to Invex profiles.
 */
const getByEmail = async (email) => {
  const result = await query(
    `SELECT u.id, u.username, u.full_name, u.email, u.role, u.location_id, u.created_at,
            l.name AS location_name
     FROM invex.users u
     LEFT JOIN invex.locations l ON u.location_id = l.id
     WHERE LOWER(u.email) = LOWER($1) AND u.is_deleted = FALSE
     LIMIT 1`,
    [email]
  );
  return result.rows[0] || null;
};

/**
 * Create a new user. Hashes the password before storing.
 * @param {object} data - { username, full_name, email, password, role }
 */
const createUser = async ({ username, full_name, email, password, role, location_id }) => {
  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

  const result = await query(
    `INSERT INTO invex.users (username, full_name, email, password, role, location_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, username, full_name, email, role, location_id, created_at`,
    [username, full_name, email, hashedPassword, role, location_id ?? null]
  );
  return result.rows[0];
};

/**
 * Update an existing active user. Only updates provided fields.
 * If password is provided it is re-hashed before saving.
 * @param {number} id
 * @param {object} data - any subset of { username, full_name, email, password, role }
 */
const updateUser = async (id, { username, full_name, email, password, role, location_id }) => {
  const fields = [];
  const values = [];
  let idx = 1;

  // `location_id` is a column that may be explicitly nulled (super_admin
  // unassigns a sub_admin's location). `undefined` means "leave it alone".
  const columns = { username, full_name, email, role, location_id };
  for (const [col, val] of Object.entries(columns)) {
    if (val !== undefined) {
      fields.push(`${col} = $${idx++}`);
      values.push(val);
    }
  }

  // Hash new password if provided
  if (password !== undefined) {
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
    fields.push(`password = $${idx++}`);
    values.push(hashedPassword);
  }

  if (fields.length === 0) return null;

  values.push(id);

  const result = await query(
    `UPDATE invex.users SET ${fields.join(', ')}
     WHERE id = $${idx} AND is_deleted = FALSE
     RETURNING id, username, full_name, email, role, location_id, created_at`,
    values
  );
  return result.rows[0] || null;
};

/**
 * Look up a user by username, including the password hash. Used by auth
 * for login + uniqueness checks. Returns null if no active row exists.
 */
const findByUsernameWithPassword = async (username) => {
  const result = await query(
    `SELECT id, username, password, full_name, email, role, location_id
     FROM invex.users
     WHERE username = $1 AND is_deleted = FALSE
     LIMIT 1`,
    [username]
  );
  return result.rows[0] || null;
};

/**
 * Check whether a username is already taken (active rows only).
 */
const usernameExists = async (username) => {
  const result = await query(
    `SELECT id FROM invex.users WHERE username = $1 LIMIT 1`,
    [username]
  );
  return result.rows.length > 0;
};

/**
 * Insert a new user with an already-hashed password. Used by the auth
 * controller, which handles hashing alongside its own password-policy checks.
 */
const createWithHashedPassword = async ({ username, password, full_name, email, role, location_id }) => {
  const result = await query(
    `INSERT INTO invex.users (username, password, full_name, email, role, location_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, username, full_name, email, role, location_id, created_at`,
    [username, password, full_name, email, role, location_id ?? null]
  );
  return result.rows[0];
};

/**
 * Read an active user's row with the password hash. Used by change-password
 * flows to verify the current password before updating.
 */
const getUserWithPasswordById = async (id) => {
  const result = await query(
    `SELECT id, password
     FROM invex.users
     WHERE id = $1 AND is_deleted = FALSE`,
    [id]
  );
  return result.rows[0] || null;
};

/**
 * Update the password hash on a user. Caller is responsible for hashing.
 */
const updatePasswordHash = async (id, hashedPassword) => {
  await query(
    `UPDATE invex.users SET password = $1 WHERE id = $2`,
    [hashedPassword, id]
  );
};

/**
 * Hard-delete a row created moments ago whose sign-in account could not be made (nothing references it yet).
 * Everything else uses softDeleteUser.
 */
const deleteNewUser = async (id) => {
  await query('DELETE FROM invex.users WHERE id = $1', [id]);
};

/**
 * Soft-delete a user by setting is_deleted = TRUE.
 * The deleted_at timestamp is set automatically by the database trigger.
 */
const softDeleteUser = async (id) => {
  const result = await query(
    `UPDATE invex.users SET is_deleted = TRUE
     WHERE id = $1 AND is_deleted = FALSE
     RETURNING id`,
    [id]
  );
  return result.rows[0] || null;
};

module.exports = {
  getAllUsers,
  getUserById,
  getByEmail,
  createUser,
  updateUser,
  softDeleteUser,
  deleteNewUser,
  findByUsernameWithPassword,
  usernameExists,
  createWithHashedPassword,
  getUserWithPasswordById,
  updatePasswordHash,
};
