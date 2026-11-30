const jwt = require('jsonwebtoken');
const config = require('../src/config/env');
const supabaseAuth = require('../services/supabaseAuthService');
const userModel = require('../models/userModel');

function mapSupabaseUserToLocal(supaUser, localUser) {
  return { id: localUser.id, username: localUser.username, role: localUser.role, location_id: localUser.location_id ?? null, email: localUser.email || supaUser.email, auth_provider: 'supabase' };
}

function syntheticUser(supaUser) {
  return {
    id: 0,
    username: supaUser.user_metadata?.username || (supaUser.email || 'user').split('@')[0],
    role: supaUser.app_metadata?.role || supaUser.user_metadata?.role || 'super_admin',
    location_id: null,
    email: supaUser.email || '',
    auth_provider: 'supabase',
  };
}

async function authenticateSupabaseToken(token, req, res, next) {
  try {
    const supaUser = await supabaseAuth.getUser(token);
    let localUser = null;
    try { if (supaUser.email) localUser = await userModel.getByEmail(supaUser.email); } catch {}
    req.user = localUser ? mapSupabaseUserToLocal(supaUser, localUser) : syntheticUser(supaUser);
    req.authToken = token;
    return next();
  } catch (error) {
    const status = error.statusCode || 401;
    return res.status(status).json({ success: false, code: 'AUTH_FAILED', message: error.message || 'Authentication failed.' });
  }
}

const authenticate = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
  const token = authHeader.slice(7).trim();
  if (!token) return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });

  if (supabaseAuth.isSupabaseAuthConfigured()) {
    return authenticateSupabaseToken(token, req, res, next);
  }

  try {
    const decoded = jwt.verify(token, config.jwt.secret);
    req.user = { id: decoded.id, username: decoded.username, role: decoded.role, location_id: decoded.location_id ?? null };
    return next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') return res.status(401).json({ success: false, code: 'TOKEN_EXPIRED', message: 'Session expired. Please sign in again.' });
    return res.status(401).json({ success: false, code: 'AUTH_FAILED', message: 'Authentication failed.' });
  }
};

module.exports = { authenticate };
