const { getSupabaseClient, isSupabaseAuthConfigured } = require('../src/config/supabase');

function ensureConfigured() {
  if (!isSupabaseAuthConfigured()) {
    const err = new Error('Supabase Auth is not configured on the backend.');
    err.statusCode = 503;
    throw err;
  }
}

async function signInWithPassword(email, password) {
  ensureConfigured();
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    const err = new Error(error.message || 'Invalid credentials.');
    err.statusCode = error.status || 401;
    throw err;
  }
  return data; // { user, session }
}

async function signUp({ email, password, options }) {
  ensureConfigured();
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.signUp({ email, password, options });
  if (error) {
    const err = new Error(error.message || 'Registration failed.');
    err.statusCode = error.status || 400;
    throw err;
  }
  return data;
}

async function getUser(accessToken) {
  ensureConfigured();
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.getUser(accessToken);
  if (error) {
    const err = new Error(error.message || 'Invalid token.');
    err.statusCode = 401;
    throw err;
  }
  return data.user;
}

async function signOut(accessToken) {
  if (!accessToken) return;
  ensureConfigured();
  const supabase = getSupabaseClient();
  // Admin/global signout not needed; just best-effort invalidate user token
  try { await supabase.auth.admin.signOut(accessToken); } catch { /* ignore */ }
}

module.exports = { signInWithPassword, signUp, getUser, signOut, isSupabaseAuthConfigured };
