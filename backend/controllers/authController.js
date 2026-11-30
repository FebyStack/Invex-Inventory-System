const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const userModel = require('../models/userModel');
const config = require('../src/config/env');
const { logActivity } = require('../src/utils/logger');
const { validatePassword } = require('../src/utils/passwordPolicy');
const supabaseAuth = require('../services/supabaseAuthService');

const signToken = (user) =>
  jwt.sign({ id: user.id, username: user.username, role: user.role, location_id: user.location_id ?? null }, config.jwt.secret, { expiresIn: config.jwt.expiresIn || '8h' });

const safeUser = (user) => ({ id: user.id, username: user.username, full_name: user.full_name, email: user.email, role: user.role, location_id: user.location_id ?? null });

const syntheticUserFromSupabase = (supaUser) => ({
  id: 0,
  username: supaUser.user_metadata?.username || (supaUser.email || 'user').split('@')[0],
  full_name: supaUser.user_metadata?.full_name || supaUser.user_metadata?.name || (supaUser.email || 'User'),
  email: supaUser.email || '',
  role: supaUser.app_metadata?.role || supaUser.user_metadata?.role || 'super_admin',
  location_id: null,
});

exports.register = async (req, res, next) => {
  try {
    const { username, password, full_name, email, role: requestedRole } = req.body;
    const role = 'staff';
    if (!username || !password || !full_name || !email) return res.status(400).json({ success: false, message: 'Username, password, full name, and email are required.' });
    if (requestedRole && requestedRole !== 'staff') return res.status(403).json({ success: false, message: 'Registration with privileged roles is not allowed. Please contact an administrator.' });
    const pwCheck = validatePassword(password);
    if (!pwCheck.ok) return res.status(400).json({ success: false, code: 'WEAK_PASSWORD', message: pwCheck.message });

    if (supabaseAuth.isSupabaseAuthConfigured()) {
      try {
        const sb = await supabaseAuth.signUp({ email, password, options: { data: { full_name, username } } });
        let newUser = null;
        try { newUser = await userModel.createWithHashedPassword({ username, password: await bcrypt.hash(password, 10), full_name, email, role }); } catch {}
        return res.status(201).json({ success: true, message: sb?.session ? 'User registered successfully.' : 'User registered. Check email for confirmation before signing in.', user: newUser || { username, full_name, email, role }, supabase: { email_confirmation_required: !sb?.session } });
      } catch (e) { return res.status(e.statusCode || 400).json({ success: false, message: e.message || 'Registration failed.' }); }
    }

    if (await userModel.usernameExists(username)) return res.status(400).json({ success: false, message: 'Username is already taken.' });
    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = await userModel.createWithHashedPassword({ username, password: hashedPassword, full_name, email, role });
    return res.status(201).json({ success: true, message: 'User registered successfully.', user: newUser });
  } catch (error) { return next(error); }
};

exports.login = async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if ((!email && !username) || !password) return res.status(400).json({ success: false, message: 'Email/username and password are required.' });

    if (supabaseAuth.isSupabaseAuthConfigured()) {
      let loginEmail = email;
      if (!loginEmail && username) {
        try { const byUsername = await userModel.findByUsernameWithPassword(username); loginEmail = byUsername?.email || ''; } catch {}
        if (!loginEmail) loginEmail = username.includes('@') ? username : '';
        if (!loginEmail) return res.status(400).json({ success: false, message: 'Please sign in with your email when using Supabase Auth.' });
      }
      const data = await supabaseAuth.signInWithPassword(loginEmail, password);
      const supaUser = data.user;
      let localUser = null;
      try { localUser = await userModel.getByEmail(supaUser.email); } catch {}
      const user = localUser ? safeUser(localUser) : syntheticUserFromSupabase(supaUser);
      try { if (localUser) void logActivity(localUser.id, 'LOGIN', 'users', localUser.id, { username: localUser.username, auth: 'supabase' }); } catch {}
      return res.json({ success: true, message: 'Login successful.', token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at, user });
    }

    if (!username) return res.status(400).json({ success: false, message: 'Username and password are required.' });
    const user = await userModel.findByUsernameWithPassword(username);
    if (!user || !(await bcrypt.compare(password, user.password))) return res.status(401).json({ success: false, message: 'Invalid username or password.' });
    const token = signToken(user);
    return res.json({ success: true, message: 'Login successful.', token, user: safeUser(user) });
  } catch (error) { return next(error); }
};

exports.logout = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : null;
    if (supabaseAuth.isSupabaseAuthConfigured() && token) await supabaseAuth.signOut(token).catch(() => {});
    return res.json({ success: true, message: 'Logout successful.' });
  } catch (error) { return next(error); }
};

exports.getMe = async (req, res, next) => {
  try {
    if (req.user?.id === 0) return res.json({ success: true, user: req.user });
    const user = await userModel.getUserById(req.user.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
    return res.json({ success: true, user });
  } catch (error) { return next(error); }
};

exports.changePassword = async (req, res, next) => {
  try {
    return res.status(501).json({ success: false, message: 'Password change through this endpoint is not configured for Supabase-only auth yet.' });
  } catch (error) { return next(error); }
};
