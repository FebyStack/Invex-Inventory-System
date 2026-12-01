const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const userModel = require('../models/userModel');
const config = require('../src/config/env');
const { logActivity } = require('../src/utils/logger');
const { validatePassword } = require('../src/utils/passwordPolicy');
const supabaseAuth = require('../services/supabaseAuthService');

// Two sign-in modes. With SUPABASE_URL + SUPABASE_SECRET_KEY set, Supabase Auth checks passwords and issues the
// tokens (see services/supabaseAuthService.js). Without them, the backend checks the bcrypt hash and signs its own JWT
// (local development and the test scripts).

const signToken = (user) =>
  jwt.sign(
    // `location_id` is on the token so the role middleware can scope queries without a DB lookup per request.
    { id: user.id, username: user.username, role: user.role, location_id: user.location_id ?? null },
    config.jwt.secret,
    { expiresIn: '8h' }
  );

const safeUser = (user) => ({
  id: user.id,
  username: user.username,
  full_name: user.full_name,
  email: user.email,
  role: user.role,
  location_id: user.location_id ?? null,
});

exports.register = async (req, res, next) => {
  try {
    const { username, password, full_name, email, role: requestedRole } = req.body;
    const role = 'staff'; // Public registration is always staff, with no location until a super admin assigns one.

    if (!username || !password || !full_name || !email) {
      return res.status(400).json({ success: false, message: 'Username, password, full name, and email are required.' });
    }

    // Security: block explicit attempts to register with privileged roles
    if (requestedRole && requestedRole !== 'staff') {
      void logActivity(0, 'SECURITY_VIOLATION', 'auth', null, {
        username,
        email,
        attemptedRole: requestedRole,
        message: 'Unauthorized attempt to register with privileged role via public endpoint.',
      });
      return res.status(403).json({
        success: false,
        message: 'Registration with privileged roles is not allowed. Please contact an administrator.',
      });
    }

    const pwCheck = validatePassword(password);
    if (!pwCheck.ok) return res.status(400).json({ success: false, code: 'WEAK_PASSWORD', message: pwCheck.message });

    if (await userModel.usernameExists(username)) {
      return res.status(400).json({ success: false, message: 'Username is already taken.' });
    }

    const supabaseOn = supabaseAuth.isSupabaseAuthConfigured();
    if (supabaseOn && await userModel.getByEmail(email)) {
      return res.status(400).json({ success: false, message: 'Email is already registered.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = await userModel.createWithHashedPassword({ username, password: hashedPassword, full_name, email, role });

    if (supabaseOn) {
      // The new account has no location, so it can do nothing until a super admin assigns one: that assignment is the
      // approval step, and the sign-in is created already confirmed (no email round-trip). createLinkedUser refuses an
      // email Supabase already has, so an existing account is never taken over. If it fails, the new row is removed.
      try {
        await supabaseAuth.createLinkedUser({ email, password, invexId: newUser.id, user_metadata: { full_name, username } });
      } catch (err) {
        await userModel.deleteNewUser(newUser.id);
        const status = err.statusCode === 409 ? 400 : err.statusCode || 500;
        const message = err.statusCode === 409 ? 'Email is already registered.' : err.message;
        return res.status(status).json({ success: false, message });
      }
    }

    void logActivity(newUser.id, 'REGISTER', 'users', newUser.id, {
      username: newUser.username,
      full_name: newUser.full_name,
      message: 'New user registered successfully.',
    });

    return res.status(201).json({ success: true, message: 'User registered successfully.', user: newUser });
  } catch (error) {
    return next(error);
  }
};

exports.login = async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if ((!email && !username) || !password) {
      return res.status(400).json({ success: false, message: 'Email or username, and password, are required.' });
    }

    if (supabaseAuth.isSupabaseAuthConfigured()) {
      const loginEmail = email || (await userModel.findByUsernameWithPassword(username))?.email;
      const invalid = () => res.status(401).json({ success: false, message: 'Invalid email/username or password.' });
      if (!loginEmail) return invalid();

      let data;
      try {
        data = await supabaseAuth.signInWithPassword(loginEmail, password);
      } catch (err) {
        if (err.statusCode === 503) return res.status(503).json({ success: false, message: err.message });
        return invalid();
      }

      const invexId = supabaseAuth.invexUserId(data.user);
      const user = invexId && await userModel.getUserById(invexId);
      if (!user) {
        void supabaseAuth.signOut(data.session.access_token);
        return res.status(403).json({ success: false, code: 'NO_PROFILE', message: 'This sign-in has no Invex account. Ask a super admin.' });
      }

      void logActivity(user.id, 'LOGIN', 'users', user.id, {
        username: user.username,
        full_name: user.full_name,
        message: 'User logged in successfully.',
      });
      return res.json({
        success: true,
        message: 'Login successful.',
        token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at: data.session.expires_at,
        user: safeUser(user),
      });
    }

    if (!username) return res.status(400).json({ success: false, message: 'Sign in with your username.' });
    const user = await userModel.findByUsernameWithPassword(username);
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ success: false, message: 'Invalid username or password.' });
    }

    void logActivity(user.id, 'LOGIN', 'users', user.id, {
      username: user.username,
      full_name: user.full_name,
      message: 'User logged in successfully.',
    });
    return res.json({ success: true, message: 'Login successful.', token: signToken(user), user: safeUser(user) });
  } catch (error) {
    return next(error);
  }
};

/** POST /api/auth/refresh — trades a Supabase refresh token for a new access token (Supabase mode only). */
exports.refresh = async (req, res, next) => {
  try {
    if (!supabaseAuth.isSupabaseAuthConfigured()) {
      return res.status(400).json({ success: false, message: 'Token refresh is not used with this sign-in mode.' });
    }
    const refreshToken = typeof req.body.refresh_token === 'string' ? req.body.refresh_token : '';
    if (!refreshToken) return res.status(400).json({ success: false, message: 'refresh_token is required.' });

    let session;
    try {
      session = await supabaseAuth.refreshSession(refreshToken);
    } catch (err) {
      if (err.statusCode === 503) return res.status(503).json({ success: false, message: err.message });
      return res.status(401).json({ success: false, code: 'TOKEN_EXPIRED', message: 'Session expired. Please sign in again.' });
    }
    return res.json({
      success: true,
      token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at,
    });
  } catch (error) {
    return next(error);
  }
};

exports.logout = async (req, res, next) => {
  try {
    if (supabaseAuth.isSupabaseAuthConfigured()) await supabaseAuth.signOut(req.authToken);
    void logActivity(req.user.id, 'LOGOUT', 'users', req.user.id, {
      username: req.user.username,
      message: 'User logged out successfully.',
    });
    return res.json({ success: true, message: 'Logout successful.' });
  } catch (error) {
    return next(error);
  }
};

exports.getMe = async (req, res, next) => {
  try {
    const user = await userModel.getUserById(req.user.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    // The backend's own JWT carries role and location, so after an admin changes either, hand back a token that
    // matches the database. Supabase tokens need nothing: role and location are read per request.
    const changed = user.role !== req.user.role || (user.location_id ?? null) !== req.user.location_id;
    const token = !supabaseAuth.isSupabaseAuthConfigured() && changed ? signToken(user) : undefined;
    return res.json({ success: true, user, ...(token && { token }) });
  } catch (error) {
    return next(error);
  }
};

exports.changePassword = async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      return res.status(400).json({ success: false, message: 'Current password and new password are required.' });
    }

    const pwCheck = validatePassword(new_password);
    if (!pwCheck.ok) return res.status(400).json({ success: false, code: 'WEAK_PASSWORD', message: pwCheck.message });

    if (supabaseAuth.isSupabaseAuthConfigured()) {
      let check;
      try {
        check = await supabaseAuth.signInWithPassword(req.user.email, current_password);
      } catch (err) {
        if (err.statusCode === 503) return res.status(503).json({ success: false, message: err.message });
        return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
      }
      void supabaseAuth.signOut(check.session.access_token); // that sign-in was only a password check
      await supabaseAuth.updateUser(req.user.supabase_id, { password: new_password });
    } else {
      const user = await userModel.getUserWithPasswordById(req.user.id);
      if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
      if (!(await bcrypt.compare(current_password, user.password))) {
        return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
      }
    }

    // Kept in sync in both modes, so switching modes never strands a user.
    await userModel.updatePasswordHash(req.user.id, await bcrypt.hash(new_password, 10));
    void logActivity(req.user.id, 'CHANGE_PASSWORD', 'users', req.user.id);
    return res.json({ success: true, message: 'Password changed successfully.' });
  } catch (error) {
    return next(error);
  }
};
