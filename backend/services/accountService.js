const userModel = require('../models/userModel');
const supabaseAuth = require('./supabaseAuthService');
const { HttpError } = require('../src/utils/transaction');

const usernameUsed = () => new HttpError(409, 'That username is already used.', { code: 'USERNAME_TAKEN' });

/** A database refusal while saving an account, as an answer the person can act on. */
const friendly = (err) => {
  if (err.code === '23505') return usernameUsed();
  if (err.code === '23503') return new HttpError(400, 'That site does not exist.');
  if (err.code === '22001') return new HttpError(400, 'The username, name or email is too long.');
  return err;
};

/** Adds an account and, when Supabase checks the passwords, its linked sign-in: both or neither. Returns the id. */
async function createAccount({ username, full_name, email, password, role, location_id }) {
  if (await userModel.usernameTaken(username)) throw usernameUsed();
  let id;
  try {
    id = await userModel.createUser({ username, full_name, email, password, role, location_id });
  } catch (err) {
    throw friendly(err);
  }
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

module.exports = { createAccount, friendly, usernameUsed };
