#!/usr/bin/env node
/**
 * Sets up the clinic on a database that has every migration: its sites and the one super admin. Safe to run again: it updates names and never makes a second super admin.
 *
 *   cp clinic.setup.example.json clinic.setup.json    # then fill it in; git ignores it
 *   node scripts/setup-clinic.js [file]               # shows which database it would write to, changes nothing
 *   node scripts/setup-clinic.js [file] --yes         # does it
 *   node scripts/setup-clinic.js --new-password --yes # only this: a new password for the super admin who lost theirs
 *
 * It asks for the super admin's password without showing it. Scripts and tests may put it in SETUP_PASSWORD instead;
 * it is never read from the file or the command line, and never printed. Reads backend/.env for the database.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Writable } = require('stream');
process.env.NODE_ENV = 'production'; // no query log between the questions
const config = require('../backend/src/config/env');
const { query, pool } = require('../backend/src/config/db');
const { createAccount, syncSignIn } = require('../backend/services/accountService');
const { isSupabaseAuthConfigured } = require('../backend/services/supabaseAuthService');
const { emailTaken, hashPassword, updateUser } = require('../backend/models/userModel');
const sessionModel = require('../backend/models/sessionModel');
const { missingMigrations } = require('../backend/models/systemModel');
const signInTryModel = require('../backend/models/signInTryModel');
const { validatePassword } = require('../backend/src/utils/passwordPolicy');
const { readUsername, sameUsername } = require('../backend/src/utils/username');
const { withTransaction } = require('../backend/src/utils/transaction');

function readSetup(file) {
  if (!fs.existsSync(file)) throw new Error(`${file} not found. Copy clinic.setup.example.json to clinic.setup.json and fill it in.`);
  const setup = JSON.parse(fs.readFileSync(file, 'utf8'));
  const field = (value, label, max) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text || text.length > max) throw new Error(`${label} in ${path.basename(file)} must have 1 to ${max} characters.`);
    return text;
  };
  if (!Array.isArray(setup.sites) || !setup.sites.length) throw new Error('List at least one site.');
  // The opening hours may be left out: then they stay as they are, 09:00 to 18:00 for a new site.
  const time = (value, label) => {
    if (value !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error(`${label} in ${path.basename(file)} must be a time like "09:00".`);
    return value ?? null;
  };
  const sites = setup.sites.map((site, i) => ({
    name: field(site.name, `The name of site ${i + 1}`, 100), code: field(site.code, `The code of site ${i + 1}`, 20).toUpperCase(),
    open_time: time(site.open_time, `The open_time of site ${i + 1}`), close_time: time(site.close_time, `The close_time of site ${i + 1}`),
  }));
  if (new Set(sites.map((site) => site.code)).size < sites.length) throw new Error('Two sites have the same code.');
  const owner = {
    username: field(setup.super_admin?.username, 'super_admin.username', 50),
    full_name: field(setup.super_admin?.full_name, 'super_admin.full_name', 100),
    email: field(setup.super_admin?.email, 'super_admin.email', 100),
  };
  if (!/^\S+@\S+$/.test(owner.email)) throw new Error('super_admin.email must be a full email address.');
  return { sites, owner };
}

const askHidden = (question) => new Promise((resolve) => {
  const silent = new Writable({ write: (chunk, encoding, done) => done() });
  const input = readline.createInterface({ input: process.stdin, output: silent, terminal: true });
  input.on('SIGINT', () => process.exit(130));
  process.stdout.write(question);
  input.question('', (answer) => { input.close(); process.stdout.write('\n'); resolve(answer); });
});

async function newPassword(username) {
  let password = process.env.SETUP_PASSWORD;
  if (!password) {
    if (!process.stdin.isTTY) throw new Error('Run this in a terminal, so it can ask for the password.');
    password = await askHidden(`Password for ${username} (not shown): `);
    if (password !== await askHidden('The same password again: ')) throw new Error('The two passwords differ. Nothing was changed.');
  }
  const { ok, message } = validatePassword(password);
  if (!ok) throw new Error(message);
  return password;
}

const showDatabase = () => {
  const { connectionString, host, database } = config.db;
  const target = connectionString ? new URL(connectionString) : { hostname: host, pathname: `/${database}` };
  console.log(`Database: ${target.pathname.slice(1)} on ${target.hostname}`);
};
const ASK_YES = 'Nothing was changed. Is that the right database? Run it again with --yes.';

/** The way back for a super admin who lost the password. Whoever can run this on the server can read the database anyway. */
async function resetPassword(username, yes) {
  showDatabase();
  const { rows } = await query("SELECT id, username, email FROM invex.users WHERE role = 'super_admin' AND is_deleted = FALSE AND disabled_at IS NULL ORDER BY id");
  if (!rows.length) throw new Error('This database has no super admin yet. Set the clinic up first, without --new-password.');
  const [owner, ...others] = username ? rows.filter((row) => sameUsername(row.username, username)) : rows;
  if (!owner || others.length) {
    throw new Error(`Say whose password: node scripts/setup-clinic.js --new-password <username>. Super admins: ${rows.map((row) => row.username).join(', ')}.`);
  }
  console.log(`Super admin: ${owner.username}`);
  if (!yes) return console.log(ASK_YES);

  const password = await newPassword(owner.username);
  const hashed = await hashPassword(password);
  const signOut = (client) => sessionModel.end(owner.id, {}, client);
  await withTransaction(async (client) => {
    await updateUser(client, owner.id, { password: hashed });
    await signInTryModel.forget(client, owner.id);
    await signOut(client);
    await client.query("INSERT INTO invex.activity_logs (user_id, action, entity_type, entity_id, details) VALUES ($1, 'RESET_PASSWORD', 'users', $1, $2)",
      [owner.id, JSON.stringify({ username: owner.username })]);
  });
  if (isSupabaseAuthConfigured()) {
    await syncSignIn(owner, password).catch((err) => { throw new Error(`saved here, but not at Supabase (${err.message}). Run it again.`); });
    await signOut();
  }
  console.log(`Done. ${owner.username} is signed out everywhere and signs in with the new password.`);
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !['--yes', '--new-password'].includes(arg));
  if (files.length > 1 || files[0]?.startsWith('-')) throw new Error('Usage: node scripts/setup-clinic.js [file] [--yes], or --new-password [username] [--yes]');
  if (args.includes('--new-password')) return resetPassword(files[0], args.includes('--yes'));
  const { sites, owner } = readSetup(path.resolve(files[0] ?? path.join(__dirname, '../clinic.setup.json')));

  showDatabase();
  console.log(`Sites: ${sites.map((site) => `${site.name} (${site.code})`).join(', ')}\nSuper admin: ${owner.username}`);
  if (!args.includes('--yes')) return console.log(ASK_YES);

  const missing = await missingMigrations();
  if (missing.length) throw new Error(`This database is missing migrations. Run these files of database/migrations first, in this order: ${missing.join(', ')}`);
  const { rows: [existing] } = await query(
    "SELECT id, username FROM invex.users WHERE role = 'super_admin' AND is_deleted = FALSE ORDER BY username = $1 DESC, id LIMIT 1",
    [owner.username]);
  if (!existing) {
    owner.username = readUsername(owner.username);
    if (await emailTaken(owner.email)) throw new Error('Another account already uses that email.');
  }
  const password = existing ? null : await newPassword(owner.username);

  await withTransaction(async (client) => {
    for (const { name, code, open_time, close_time } of sites) {
      await client.query(
        `INSERT INTO invex.locations (name, code, type, open_time, close_time) VALUES ($1, $2, 'storeroom', COALESCE($3::time, '09:00'), COALESCE($4::time, '18:00'))
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, open_time = COALESCE($3, locations.open_time), close_time = COALESCE($4, locations.close_time)`,
        [name, code, open_time, close_time]);
    }
    if (existing?.username === owner.username) {
      await client.query('UPDATE invex.users SET full_name = $2 WHERE id = $1', [existing.id, owner.full_name]);
    }
  });
  if (!existing) await createAccount({ ...owner, password, role: 'super_admin', location_id: null });

  console.log(existing ? `Done. The super admin is still ${existing.username}; the password was not changed.`
    : `Done. ${owner.username} can sign in now and add the other accounts.`);
}

main()
  .catch((err) => { console.error(`Set-up failed: ${err.message}`); process.exitCode = 1; })
  .finally(() => pool.end());
