const userModel = require('../models/userModel');
const sessionModel = require('../models/sessionModel');
const signInTryModel = require('../models/signInTryModel');
const pinService = require('../services/pinService');
const { createAccount, syncSignIn, friendly, usernameUsed } = require('../services/accountService');
const supabaseAuth = require('../services/supabaseAuthService');
const realtimeService = require('../services/realtimeService');
const { can, canManage } = require('../src/utils/capabilities');
const { toId, siteId } = require('../src/utils/ids');
const { logActivity } = require('../src/utils/logger');
const { validatePassword } = require('../src/utils/passwordPolicy');
const { readUsername, sameUsername } = require('../src/utils/username');
const { withTransaction, HttpError } = require('../src/utils/transaction');

const notAllowed = (message) => new HttpError(403, message, { code: 'NOT_ALLOWED' });

/** May this person see and change that account? Their own too, when they look after every account. */
const manages = (asker, user) => canManage(asker.role, user.role) || can(asker.role, 'users.admins');

/** The account in the address, once the person asking may manage it. */
async function managedUser(req) {
  const id = toId(req.params.id);
  const user = id && await userModel.getUserById(id);
  if (!user) throw new HttpError(404, 'Account not found.');
  if (!manages(req.user, user)) throw notAllowed('You can only manage staff accounts.');
  return user;
}

/** Someone who works at one site needs it; anyone else has none. */
function siteFor(role, raw) {
  if (can(role, 'sites.all')) return null;
  const id = siteId(raw);
  if (!id) throw new HttpError(400, 'Choose the site this person works at.');
  return id;
}

/** A trimmed text field: undefined when it was not sent, an error when it was sent empty. */
function text(value, label) {
  if (value === undefined) return undefined;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) throw new HttpError(400, `${label} is required.`);
  return trimmed;
}

async function checkEmail(raw, exceptId) {
  if (raw === undefined) return undefined;
  const email = String(raw ?? '').trim();
  if (!email) {
    if (supabaseAuth.isSupabaseAuthConfigured()) throw new HttpError(400, 'Email is required: the sign-in uses it.');
    return null;
  }
  if (!/^\S+@\S+$/.test(email)) throw new HttpError(400, 'Enter a full email address, like name@example.com.');
  if (await userModel.emailTaken(email, exceptId)) {
    throw new HttpError(409, 'Another account already uses this email.', { code: 'EMAIL_TAKEN' });
  }
  return email;
}

/** Both accounts as they are now, locked, when the person asking may still manage the other one: { asker, now }. */
async function stillManages(client, req, id) {
  const accounts = await userModel.lockAccounts(client, [req.user.id, id]);
  const [asker, now] = [accounts.get(req.user.id), accounts.get(id)];
  if (!now) throw new HttpError(404, 'Account not found.');
  if (!asker || asker.disabled_at || !manages(asker, now)) throw notAllowed('You cannot change this account any more. Ask the super admin.');
  return { asker, now };
}

function checkPassword(password) {
  const { ok, message } = validatePassword(password);
  if (!ok) throw new HttpError(400, message, { code: 'WEAK_PASSWORD' });
}

exports.getAllUsers = async (req, res) => {
  const users = await userModel.getAllUsers();
  return res.json({ success: true, data: users.filter((user) => manages(req.user, user)) });
};

exports.getUserById = async (req, res) => res.json({ success: true, data: await managedUser(req) });

exports.createUser = async (req, res) => {
  const { password, role = 'staff' } = req.body;
  if (!canManage(req.user.role, role)) throw notAllowed('You cannot create an account with this role.');
  const username = readUsername(req.body.username);
  const full_name = text(req.body.full_name ?? '', 'Full name');
  checkPassword(password);
  const location_id = siteFor(role, req.body.location_id);
  const email = await checkEmail(req.body.email ?? '');

  const id = await createAccount({ username, full_name, email, password, role, location_id }, async (client) => {
    const asker = (await userModel.lockAccounts(client, [req.user.id])).get(req.user.id);
    if (!asker || asker.disabled_at || !canManage(asker.role, role)) throw notAllowed('You cannot create an account with this role.');
  });
  void logActivity(req.user.id, 'CREATE_USER', 'users', id, { username, role, location_id }, location_id);
  return res.status(201).json({ success: true, data: await userModel.getUserById(id) });
};

/**
 * PUT /api/users/:id: details, password, role, site, and `disabled`. Changes only what was sent. Accounts are never
 * deleted: records name them.
 */
exports.updateUser = async (req, res) => {
  const user = await managedUser(req);
  const own = user.id === req.user.id;
  const { disabled } = req.body;
  const password = req.body.password || undefined;

  if (disabled !== undefined && typeof disabled !== 'boolean') throw new HttpError(400, 'disabled must be true or false.');
  if (password) checkPassword(password);
  const changes = {
    username: [undefined, user.username].includes(req.body.username) ? undefined : readUsername(req.body.username),
    full_name: text(req.body.full_name, 'Full name'),
    email: await checkEmail(req.body.email, user.id),
  };
  changes.password = password && await userModel.hashPassword(password);

  const { ended, moved } = await withTransaction(async (client) => {
    // Role, site and who may change them are decided on both accounts as they are now, not as they were a moment ago.
    const { asker, now } = await stillManages(client, req, user.id);
    const { role = now.role } = req.body;
    if (own && (role !== now.role || disabled)) {
      throw new HttpError(400, 'You cannot change your own role or disable your own account.', { code: 'OWN_ACCOUNT' });
    }
    if (role !== now.role) {
      if (!(can(asker.role, 'users.admins') && canManage(asker.role, role))) throw notAllowed('You cannot give this role.');
      changes.role = role;
    }
    if (role !== now.role || req.body.location_id !== undefined) {
      changes.location_id = siteFor(role, req.body.location_id === undefined ? now.location_id : req.body.location_id);
    }
    if (disabled !== undefined) changes.disabled_at = disabled ? now.disabled_at || new Date() : null;
    // A new name is checked; new capitals on their own name are not (older data may hold such a pair).
    if (changes.username && !sameUsername(changes.username, now.username)
        && await userModel.usernameTaken(client, changes.username, user.id)) throw usernameUsed();
    if (password) await signInTryModel.forget(client, user.id);
    // Up from staff: whoever looked after this account may know the PIN, or be signed in with a password they chose. The person
    // sets a new PIN and signs in again.
    const promoted = can(role, 'users.staff') && !can(now.role, 'users.staff');
    if (promoted) Object.assign(changes, { pin_hash: null, pin_failed: 0, pin_locked_until: null });
    await userModel.updateUser(client, user.id, changes);
    return {
      moved: role !== now.role || (changes.location_id !== undefined && changes.location_id !== now.location_id),
      // A disabled person, or one whose password was reset, is signed out everywhere at once.
      ended: password || disabled || promoted ? await sessionModel.end(user.id, { exceptId: own ? req.sessionId : null }, client) : [],
    };
  }).catch((err) => { throw friendly(err); });
  realtimeService.closeSessions(ended);
  if (moved) realtimeService.closeUser(user.id);

  const updated = await userModel.getUserById(user.id);
  void logActivity(req.user.id, 'UPDATE_USER', 'users', user.id, {
    updatedFields: Object.keys(req.body), ...(disabled !== undefined && { disabled }),
  }, updated.location_id);

  // Password or email changes reach the Supabase sign-in too. Done after the save, holding no DB connection; the
  // sync is idempotent, so if it fails the admin saves again.
  if (supabaseAuth.isSupabaseAuthConfigured() && (password || changes.email)) {
    try {
      await syncSignIn(updated, password);
      // Until now Supabase still took the old password: whoever used it meanwhile is signed out too.
      if (password) realtimeService.closeSessions(await sessionModel.end(user.id, { exceptId: own ? req.sessionId : null }));
    } catch (e) {
      throw new HttpError(e.statusCode === 409 ? 409 : 502,
        `Saved, but the sign-in was not updated (${e.statusCode === 409 ? 'that email already has a sign-in account' : e.message}). Save again to retry.`);
    }
  }
  return res.json({ success: true, data: updated });
};

/** PUT /api/users/:id/pin { pin }: sets it, removes it (null), and ends a lock. */
exports.setPin = async (req, res) => {
  const user = await managedUser(req);
  await pinService.setPin(user, req.body.pin, (client) => stillManages(client, req, user.id));
  void logActivity(req.user.id, 'SET_PIN', 'users', user.id, { username: user.username, ...(req.body.pin === null && { removed: true }) });
  return res.json({ success: true, data: await userModel.getUserById(user.id) });
};

/** POST /api/users/:id/pin/unlock: ends the lock after too many wrong PINs; the PIN stays. */
exports.unlockPin = async (req, res) => {
  const user = await managedUser(req);
  await pinService.unlock(user.id);
  void logActivity(req.user.id, 'UNLOCK_PIN', 'users', user.id, { username: user.username });
  return res.json({ success: true, data: await userModel.getUserById(user.id) });
};

/** GET /api/users/:id/sessions: the devices this person is signed in on. */
exports.getSessions = async (req, res) => {
  const user = await managedUser(req);
  return res.json({ success: true, data: await sessionModel.list(user.id, req.sessionId) });
};

/** DELETE /api/users/:id/sessions/:sessionId: sign out one device, e.g. a lost phone. */
exports.endSession = async (req, res) => {
  const user = await managedUser(req);
  const id = toId(req.params.sessionId);
  const ended = id ? await sessionModel.end(user.id, { id }) : [];
  if (!ended.length) throw new HttpError(404, 'That device is already signed out.');
  realtimeService.closeSessions(ended);
  void logActivity(req.user.id, 'END_SESSION', 'users', user.id, { username: user.username });
  return res.json({ success: true, message: 'Device signed out.', ended: ended.length });
};

/** DELETE /api/users/:id/sessions: sign this person out everywhere. */
exports.endAllSessions = async (req, res) => {
  const user = await managedUser(req);
  const ended = await sessionModel.end(user.id);
  realtimeService.closeSessions(ended);
  void logActivity(req.user.id, 'END_SESSION', 'users', user.id, { username: user.username, all: true });
  return res.json({ success: true, message: 'Signed out on every device.', ended: ended.length });
};
