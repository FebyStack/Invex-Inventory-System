const jwt = require('jsonwebtoken');
const config = require('../src/config/env');
const sessionModel = require('../models/sessionModel');
const { actor } = require('../src/config/db');

const authError = (code, message) => Object.assign(new Error(message), { code, isAuthError: true });

/**
 * Turns a bearer token into { user, sessionId }. The token only names a session; the person, their role and their site
 * are read from the database every time, so signing out, disabling an account or changing a role works at once.
 * Throws an error with `isAuthError` and a code (always a 401); used by the HTTP middleware and the /ws handshake.
 */
async function resolveToken(token) {
  let sid;
  try {
    ({ sid } = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] }));
  } catch (error) {
    if (error.name === 'TokenExpiredError') throw authError('TOKEN_EXPIRED', 'Your sign-in needs a refresh. Please try again.');
    throw authError('TOKEN_INVALID', 'Please sign in again.');
  }
  const user = Number.isInteger(sid) && await sessionModel.findUser(sid); // a database error propagates as a 500
  if (!user) throw authError('AUTH_FAILED', 'You are signed out. Please sign in again.');
  return { user, sessionId: sid };
}

const authenticate = async (req, res, next) => {
  if (req.user) return next(); // already resolved earlier in this request (app.js gate, then the route's own check)
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return res.status(401).json({ success: false, message: 'Please sign in.' });

  try {
    const { user, sessionId } = await resolveToken(token);
    req.user = user;
    req.sessionId = sessionId;
  } catch (error) {
    if (!error.isAuthError) return next(error); // e.g. the database is down: a 500, never a sign-out
    return res.status(401).json({ success: false, code: error.code, message: error.message });
  }
  // The rest of this request runs as this user: database writes record them in the audit trail.
  return actor.run(req.user.id, next);
};

module.exports = { authenticate, resolveToken };
