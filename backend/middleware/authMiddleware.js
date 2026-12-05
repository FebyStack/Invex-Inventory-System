const jwt = require('jsonwebtoken');
const config = require('../src/config/env');
const supabaseAuth = require('../services/supabaseAuthService');
const userModel = require('../models/userModel');
const { actor } = require('../src/config/db');

const authError = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code, isAuthError: true });

/**
 * Turns a bearer token into the signed-in user: { id, username, role, location_id, email?, supabase_id? }.
 * With Supabase Auth configured, the token is a Supabase access token and role/location come from invex.users on
 * every request, so admin changes apply at once. Otherwise it is the backend's own JWT.
 * Throws an error with statusCode and code; used by the HTTP middleware and the /ws handshake.
 */
async function resolveToken(token) {
  if (supabaseAuth.isSupabaseAuthConfigured()) {
    const supaUser = await supabaseAuth.getUser(token).catch((err) => {
      if (err.statusCode === 503) throw err; // Supabase unavailable: a 503, never a sign-out
      throw authError(401, 'AUTH_FAILED', 'Session expired or invalid. Please sign in again.');
    });
    const invexId = supabaseAuth.invexUserId(supaUser);
    const user = invexId && await userModel.getUserById(invexId); // a database error propagates as a 500
    if (!user) throw authError(403, 'NO_PROFILE', 'This sign-in has no Invex account. Ask a super admin.');
    return { id: user.id, username: user.username, role: user.role, location_id: user.location_id ?? null, email: supaUser.email, supabase_id: supaUser.id };
  }

  try {
    const decoded = jwt.verify(token, config.jwt.secret);
    return { id: decoded.id, username: decoded.username, role: decoded.role, location_id: decoded.location_id ?? null };
  } catch (error) {
    if (error.name === 'TokenExpiredError') throw authError(401, 'TOKEN_EXPIRED', 'Session expired. Please sign in again.');
    if (error.name === 'JsonWebTokenError') throw authError(401, 'TOKEN_INVALID', 'Invalid authentication token.');
    if (error.name === 'NotBeforeError') throw authError(401, 'TOKEN_NOT_ACTIVE', 'Token is not yet active.');
    throw authError(401, 'AUTH_FAILED', 'Authentication failed.');
  }
}

const authenticate = async (req, res, next) => {
  if (req.user) return next(); // already resolved earlier in this request (app.js gate, then the route's own check)
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });

  try {
    req.user = await resolveToken(token);
    req.authToken = token;
    // The rest of this request runs as this user: database writes record them in the audit trail.
    return actor.run(req.user.id, next);
  } catch (error) {
    if (!error.isAuthError) return next(error); // e.g. the database is down: a 500, never a sign-out
    return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
  }
};

module.exports = { authenticate, resolveToken };
