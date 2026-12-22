const { createClient } = require('@supabase/supabase-js');
const config = require('../src/config/env');

// Supabase Auth, when configured, checks passwords and nothing else: after that Invex's own session is used
// (controllers/authController.js). invex.users holds role and location. Each Supabase account is linked to its
// invex.users row by app_metadata.invex_user_id, set only here with the secret key, at creation. Emails are not unique
// in invex.users, so the link is never made by email.

const isSupabaseAuthConfigured = () => Boolean(config.supabase.url && config.supabase.secretKey);

const TIMEOUT_MS = 10_000;
const clientOptions = {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  // supabase-js has no request timeout of its own: never let a slow Supabase hold a request open indefinitely.
  global: { fetch: (url, init = {}) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS) }) },
};

let adminClient = null;
const auth = () => {
  if (!isSupabaseAuthConfigured()) throw Object.assign(new Error('Supabase Auth is not configured on the backend.'), { statusCode: 503 });
  adminClient ||= createClient(config.supabase.url, config.supabase.secretKey, clientOptions);
  return adminClient.auth;
};

// Checking a password creates a Supabase session, so each check gets its own client: no user session lives in a shared one.
const userAuth = () => {
  auth(); // configuration check
  return createClient(config.supabase.url, config.supabase.publishableKey || config.supabase.secretKey, clientOptions).auth;
};

/**
 * Supabase down, slow or rate limiting (no HTTP status, 5xx, 429) becomes a 503, which callers never treat as a bad
 * password. Other errors keep `statusCode` (default: Supabase's).
 */
const fail = (error, statusCode) => {
  if (!error.status || error.status >= 500 || error.status === 429) {
    return Object.assign(new Error('The sign-in service is unavailable. Try again shortly.'), { statusCode: 503 });
  }
  return Object.assign(new Error(error.message || 'Supabase Auth request failed.'), { statusCode: statusCode ?? error.status });
};

async function signInWithPassword(email, password) {
  const { data, error } = await userAuth().signInWithPassword({ email, password });
  if (error) throw fail(error, 401);
  return data; // { user, session }
}

/** Ends this one session (other devices stay signed in). Never throws. */
async function signOut(accessToken) {
  try { await auth().admin.signOut(accessToken, 'local'); } catch { /* best effort */ }
}

const invexUserId = (supaUser) => {
  const id = Number(supaUser?.app_metadata?.invex_user_id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/**
 * Creates a confirmed Supabase account linked to an invex.users row. Pass `password` or a bcrypt `password_hash`.
 * Fails with 409 if Supabase already has an account with that email (confirmed or not), so an existing account and
 * its password are never taken over.
 */
async function createLinkedUser({ email, password, password_hash, invexId }) {
  const { data, error } = await auth().admin.createUser({
    email, password, password_hash, email_confirm: true, app_metadata: { invex_user_id: invexId },
  });
  if (error) throw fail(error, ['email_exists', 'user_already_exists'].includes(error.code) ? 409 : undefined);
  return data.user;
}

async function updateUser(supabaseId, attributes) {
  const { error } = await auth().admin.updateUserById(supabaseId, attributes);
  if (error) throw fail(error);
}

async function deleteUser(supabaseId) {
  const { error } = await auth().admin.deleteUser(supabaseId);
  if (error) throw fail(error);
}

/** Every Supabase account, page by page (the team has a handful of users). */
async function listAllUsers() {
  const users = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await auth().admin.listUsers({ page, perPage: 1000 });
    if (error) throw fail(error);
    users.push(...data.users);
    if (data.users.length < 1000) return users;
  }
}

async function findByInvexId(invexId) {
  return (await listAllUsers()).find((u) => invexUserId(u) === Number(invexId)) || null;
}

module.exports = {
  isSupabaseAuthConfigured,
  signInWithPassword,
  signOut,
  invexUserId,
  createLinkedUser,
  updateUser,
  deleteUser,
  listAllUsers,
  findByInvexId,
};
