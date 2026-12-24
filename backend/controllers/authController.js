const { randomBytes } = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const userModel = require('../models/userModel');
const sessionModel = require('../models/sessionModel');
const signInTryModel = require('../models/signInTryModel');
const eventModel = require('../models/eventModel');
const pinService = require('../services/pinService');
const supabaseAuth = require('../services/supabaseAuthService');
const realtimeService = require('../services/realtimeService');
const config = require('../src/config/env');
const { logActivity } = require('../src/utils/logger');
const { validatePassword } = require('../src/utils/passwordPolicy');
const { HttpError, withTransaction } = require('../src/utils/transaction');
const { toId } = require('../src/utils/ids');
const { describeError } = require('../src/utils/describeError');

// Signing in opens a session (invex.sessions). The browser keeps the session's token in a cookie no script can read,
// sent only to /api (signing in and out, and handing over what a signed-out device still holds), and trades it for a
// 15-minute access token that every other call carries.
// With Supabase configured, Supabase checks the passwords; the session is Invex's own either way.

const ACCESS_SECONDS = 15 * 60;
const COOKIE = 'invex_session';
const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'strict', path: '/api', secure: req.secure });
// Until part 3 the path was /api/auth. The browser sends that older cookie first there, so it goes too: otherwise a
// refresh after signing in as someone else would answer with the person before.
const OLD_PATH = '/api/auth';
const clearSession = (req, res) => {
  for (const path of ['/api', OLD_PATH]) res.clearCookie(COOKIE, { ...cookieOptions(req), path });
};
/** Gives this browser its session. A shared device keeps it until it is removed, for as long as a browser keeps any cookie. */
const setSession = (req, res, token, user) => {
  res.cookie(COOKIE, token, { ...cookieOptions(req), maxAge: (user.device ? 400 : 30) * 24 * 60 * 60 * 1000 });
  res.clearCookie(COOKIE, { ...cookieOptions(req), path: OLD_PATH });
};
const cookieToken = (req) => /(?:^|;\s*)invex_session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];

const CLOSED = { SESSION_ENDED: 'You were signed out on this device.', SESSION_EXPIRED: 'Please sign in again.' };
const UNCONFIRMED = 'Invex was put back from a backup. An admin has to confirm this iPad first, under Shared iPads on another device. What is saved here stays on it until then.';

/** `last_sync_at`: so that a browser notices that its storage was cleared since. */
const signedIn = ({ id, user, last_sync_at }) => ({
  success: true,
  token: jwt.sign({ sid: id }, config.jwt.secret, { expiresIn: ACCESS_SECONDS }),
  expires_in: ACCESS_SECONDS,
  user,
  last_sync_at,
});

// Compared against when the account does not exist, so that answer takes as long as a wrong password does.
const NO_ACCOUNT_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 10);

// The same with Supabase, which is asked only about accounts that exist: how long its last answer took.
let askedMs = 300;

/** True when `password` is the user's. A sign-in service that cannot answer throws (503): never a wrong password. */
async function passwordMatches(user, password) {
  if (!supabaseAuth.isSupabaseAuthConfigured()) return bcrypt.compare(password, user?.password ?? NO_ACCOUNT_HASH);
  if (!user?.email) {
    await new Promise((resolve) => { setTimeout(resolve, askedMs); });
    return false;
  }
  const from = Date.now();
  let data;
  try {
    data = await supabaseAuth.signInWithPassword(user.email, password);
  } catch (err) {
    if (err.statusCode === 503) throw err;
    askedMs = Date.now() - from;
    return false;
  }
  void supabaseAuth.signOut(data.session.access_token); // that sign-in was only a password check
  return supabaseAuth.invexUserId(data.user) === user.id;
}

/**
 * passwordMatches() behind the limit on wrong tries (signInTryModel): 429 while the account or the address has to wait.
 * The try is counted before the check, so guesses sent at the same moment cannot slip past it.
 */
async function tryPassword(req, res, user, typed, password) {
  const account = signInTryModel.accountKey(user, typed);
  const wait = await signInTryModel.count(account, req.ip);
  if (wait) {
    res.set('Retry-After', String(wait));
    throw new HttpError(429, `Too many wrong tries. Try again in ${Math.ceil(wait / 60)} min.`, { code: 'TOO_MANY_TRIES', retry_after: wait });
  }
  let matches;
  try {
    matches = await passwordMatches(user, password);
  } catch (err) {
    await signInTryModel.giveBack(account, req.ip);
    throw err;
  }
  if (matches) await signInTryModel.clear(account, req.ip);
  return matches;
}

exports.cookieToken = cookieToken;
exports.clearSession = clearSession;
exports.setSession = setSession;
exports.signedIn = signedIn;
exports.UNCONFIRMED = UNCONFIRMED;

exports.login = async (req, res) => {
  const { username, email, password } = req.body;
  const typed = [username, email].find((value) => typeof value === 'string' && value.trim())?.trim();
  if (!typed || typeof password !== 'string' || !password) {
    return res.status(400).json({ success: false, message: 'Enter your username or email, and your password.' });
  }

  const token = cookieToken(req);
  if (token && await sessionModel.isShared(token)) {
    return res.status(409).json({ success: false, code: 'SHARED_DEVICE', message: 'This is a shared device. An admin can remove it under Shared iPads.' });
  }

  const user = await userModel.findForSignIn(typed);
  const matches = await tryPassword(req, res, user, typed, password);
  const session = matches && await sessionModel.signIn(user, req.get('user-agent'));
  if (!session) {
    if (matches && (await userModel.getUserById(user.id))?.disabled_at) {
      void eventModel.security('account_disabled_try', user);
      return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', message: 'This account is disabled. Ask an admin.' });
    }
    void eventModel.security('sign_in_failed', user);
    return res.status(401).json({ success: false, code: 'INVALID_LOGIN', message: 'Wrong username or password.' });
  }
  setSession(req, res, session.token, session.user);
  void logActivity(user.id, 'LOGIN', 'users', user.id, {
    username: user.username,
    full_name: user.full_name,
    message: 'User logged in successfully.',
  });
  return res.json(signedIn(session));
};

/** POST /api/auth/refresh: a new access token for the session in the cookie. The cookie stays: tabs share it. */
exports.refresh = async (req, res) => {
  const token = cookieToken(req);
  const session = token && await sessionModel.use(token);
  if (session) {
    if (session.user.device) setSession(req, res, token, session.user);
    return res.json(signedIn(session));
  }
  const { code } = await sessionModel.whyClosed(token);
  if (code === 'DEVICE_UNCONFIRMED') return res.status(403).json({ success: false, code, message: UNCONFIRMED }); // no 401: the app would clear the device
  // Someone else ended it: the device needs the cookie once more, to hand over what it still holds (syncController).
  if (code !== 'SESSION_ENDED') clearSession(req, res);
  return res.status(401).json({ success: false, code: code || 'NO_SESSION', message: CLOSED[code] || 'Please sign in.' });
};

/** POST /api/auth/logout: always 200, so signing out never leaves someone stuck on a signed-in screen. Not on a shared device. */
exports.logout = async (req, res) => {
  const token = cookieToken(req);
  try {
    if (token && await sessionModel.isShared(token)) {
      return res.status(403).json({ success: false, code: 'SHARED_DEVICE', message: 'This is a shared device. An admin can remove it under Shared iPads.' });
    }
    const ended = token && await sessionModel.endByToken(token);
    if (ended) {
      realtimeService.closeSessions([ended.id]);
      void logActivity(ended.user_id, 'LOGOUT', 'users', ended.user_id, { message: 'User logged out successfully.' });
    }
  } catch (err) {
    console.error('[auth] session not ended at sign-out:', describeError(err));
  }
  clearSession(req, res);
  return res.json({ success: true, message: 'Signed out.' });
};

exports.getMe = async (req, res) => res.json({ success: true, user: req.user });

const stillSignedIn = async (client, req, user) => {
  if (!await sessionModel.stillValid(client, user, req.sessionId)) {
    throw new HttpError(401, 'Your password or your sign-in just changed. Sign in again.', { code: 'AUTH_FAILED' });
  }
};

exports.changePassword = async (req, res) => {
  const { current_password, new_password } = req.body;
  if (typeof current_password !== 'string' || !current_password || !new_password) {
    return res.status(400).json({ success: false, message: 'Current password and new password are required.' });
  }
  const pwCheck = validatePassword(new_password);
  if (!pwCheck.ok) return res.status(400).json({ success: false, code: 'WEAK_PASSWORD', message: pwCheck.message });

  const user = await userModel.findForSignIn(req.user.username);
  if (!(await tryPassword(req, res, user, req.user.username, current_password))) {
    return res.status(400).json({ success: false, code: 'WRONG_PASSWORD', message: 'Current password is incorrect.' });
  }
  const hashed = await userModel.hashPassword(new_password);

  // Kept in both modes, so switching modes never strands a user. The person's other devices are signed out.
  const ended = await withTransaction(async (client) => {
    // A reset by an admin, or a sign-out, at the same moment comes first: then nothing changes here.
    await stillSignedIn(client, req, user);
    if (supabaseAuth.isSupabaseAuthConfigured()) {
      const account = await supabaseAuth.findByInvexId(user.id);
      await supabaseAuth.updateUser(account.id, { password: new_password });
    }
    await userModel.updateUser(client, user.id, { password: hashed });
    await signInTryModel.forget(client, user.id);
    return sessionModel.end(user.id, { exceptId: req.sessionId }, client);
  });
  realtimeService.closeSessions(ended);
  void logActivity(user.id, 'CHANGE_PASSWORD', 'users', user.id);
  return res.json({ success: true, message: 'Password changed. Your other devices were signed out.' });
};

/** PUT /api/auth/pin { pin }: my own, for shared devices. */
exports.setPin = async (req, res) => {
  await pinService.setPin(req.user, req.body.pin ?? undefined, (client) => stillSignedIn(client, req, req.user));
  void logActivity(req.user.id, 'SET_PIN', 'users', req.user.id);
  return res.json({ success: true, message: 'PIN saved.' });
};

/** POST /api/auth/guide-seen: I closed the first-use guide, or skipped it. */
exports.guideSeen = async (req, res) => res.json({ success: true, data: { guide_seen_at: await userModel.guideSeen(req.user.id) } });

/** GET /api/auth/sessions: the devices I am signed in on. */
exports.getSessions = async (req, res) => {
  return res.json({ success: true, data: await sessionModel.list(req.user.id, req.sessionId) });
};

/** DELETE /api/auth/sessions/:id: sign out one of my own devices. */
exports.endSession = async (req, res) => {
  const id = toId(req.params.id);
  const ended = id ? await sessionModel.end(req.user.id, { id }) : [];
  if (!ended.length) return res.status(404).json({ success: false, message: 'That device is already signed out.' });
  realtimeService.closeSessions(ended);
  void logActivity(req.user.id, 'END_SESSION', 'users', req.user.id);
  return res.json({ success: true, message: 'Device signed out.' });
};
