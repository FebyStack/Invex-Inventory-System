const { createClient } = require('@supabase/supabase-js');
const config = require('./env');

let _client = null;

function getSupabaseClient() {
  if (_client) return _client;
  if (!config.supabase.url || !config.supabase.secretKey) return null;
  _client = createClient(config.supabase.url, config.supabase.secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return _client;
}

function isSupabaseAuthConfigured() {
  return Boolean(config.supabase.url && config.supabase.secretKey);
}

module.exports = { getSupabaseClient, isSupabaseAuthConfigured };
