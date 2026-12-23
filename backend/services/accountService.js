const userModel = require('../models/userModel');
const supabaseAuth = require('./supabaseAuthService');
const { HttpError, withTransaction } = require('../src/utils/transaction');

const usernameUsed = () => new HttpError(409, 'That username is already used.', { code: 'USERNAME_TAKEN' });

/** A database refusal while saving an account, as an answer the person can act on. */
const friendly = (err) => {
  if (err.code === '23505') return usernameUsed();
  if (err.code === '23503') return new HttpError(400, 'That site does not exist.');
  if (err.code === '22001') return new HttpError(400, 'The username, name or email is too long.');
  return err;
};

/**
 * Adds an account and, when Supabase checks the passwords, its linked sign-in: both or neither. Returns the id.
 * `allowed(client)` runs first in the transaction, and throws when the person who asks may not do this.
 */
async function createAccount({ username, full_name, email, password, role, location_id }, allowed) {
  const hashed = await userModel.hashPassword(password);
  const id = await withTransaction(async (client) => {
    if (allowed) await allowed(client);
    if (await userModel.usernameTaken(client, username)) throw usernameUsed();
    return userModel.createUser(client, { username, full_name, email, password: hashed, role, location_id });
  }).catch((err) => { throw friendly(err); });
  if (supabaseAuth.isSupabaseAuthConfigured()) {
    // No DB connection is held while Supabase answers; if the sign-in cannot be made, the new row is removed.
    try {
      await supabaseAuth.createLinkedUser({ email, password, invexId: id });
    } catch (err) {
      await userModel.deleteNewUser(id);
      throw err.statusCode === 409 ? new HttpError(409, 'That email already has a sign-in account.', { code: 'EMAIL_TAKEN' }) : err;
    }
  }
  return id;
}

/**
 * Supabase sign-in mode: bring a user's Supabase account in line with their invex.users row after an edit.
 * Creates the account when the user has none yet and a password was set.
 */
async function syncSignIn(user, password) {
  const account = await supabaseAuth.findByInvexId(user.id);
  if (!account) {
    if (password && user.email) await supabaseAuth.createLinkedUser({ email: user.email, password, invexId: user.id });
    return;
  }
  const changes = {
    ...(password && { password }),
    ...(user.email && user.email.toLowerCase() !== (account.email || '').toLowerCase() && { email: user.email, email_confirm: true }),
  };
  if (Object.keys(changes).length) await supabaseAuth.updateUser(account.id, changes);
}

module.exports = { createAccount, syncSignIn, friendly, usernameUsed };
