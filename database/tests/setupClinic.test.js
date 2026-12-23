// scripts/setup-clinic.js: a fresh database gets its sites and one super admin, and a second run repeats nothing.
// Run: pnpm test
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const bcrypt = require('bcrypt');
const { DB, rebuild, connect, addUser, signIn } = require('./setup');

const SCRIPT = path.join(__dirname, '../../scripts/setup-clinic.js');
const PASSWORD = 'Correct-Horse-1';
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'invex-setup-'));
const file = path.join(folder, 'clinic.setup.json');
const example = require('../../clinic.setup.example.json');
let db;

before(async () => { rebuild(); db = await connect(); });
after(async () => { await db.end(); fs.rmSync(folder, { recursive: true }); });
beforeEach(() => save(example));

const save = (setup) => fs.writeFileSync(file, JSON.stringify(setup));
const run = (args = ['--yes'], env = { SETUP_PASSWORD: PASSWORD }, first = [file]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...first, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
      DB_SSL: 'false', DATABASE_URL: '', SUPABASE_DB_URL: '', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', SETUP_PASSWORD: '', ...env },
  });
  assert.ok(!(stdout + stderr).includes(PASSWORD), 'the password was printed');
  return { status, out: stdout + stderr };
};
const sites = async () => (await db.query(`SELECT name, code, to_char(open_time, 'HH24:MI') AS open_time, to_char(close_time, 'HH24:MI') AS close_time FROM invex.locations WHERE is_deleted = FALSE ORDER BY code`)).rows;
const owners = async () => (await db.query("SELECT * FROM invex.users WHERE role = 'super_admin' ORDER BY id")).rows;
const untouched = async () => assert.deepEqual([await sites(), await owners()], [[], []]);

test('without --yes it names the database and changes nothing', async () => {
  const { status, out } = run([]);
  assert.equal(status, 0);
  assert.match(out, new RegExp(`Database: ${DB.database} on ${DB.host}`));
  assert.match(out, /Nothing was changed/);
  await untouched();
});

test('a missing or weak password, a broken file or an unknown option changes nothing', async () => {
  assert.match(run(['--yes'], {}).out, /Run this in a terminal/);
  assert.match(run(['--yes'], { SETUP_PASSWORD: 'short' }).out, /at least 12 characters/);
  assert.match(run([`--password=x`, '--yes']).out, /Usage/);
  for (const broken of [{ ...example, sites: [] }, { ...example, sites: [{ name: 'Site A' }] }, { sites: example.sites },
    { ...example, sites: [example.sites[0], example.sites[0]] }, { ...example, sites: [{ ...example.sites[0], open_time: '9:00' }] }, { ...example, sites: [{ ...example.sites[0], close_time: 18 }] }, { ...example, super_admin: { ...example.super_admin, email: 'owner' } }]) {
    save(broken);
    const { status, out } = run();
    assert.equal(status, 1, out);
  }
  await untouched();
});

test('a database that misses migrations is left alone, and their files are named', async () => {
  await db.query('ALTER TABLE invex.counts RENAME TO away');
  const { status, out } = run();
  await db.query('ALTER TABLE invex.away RENAME TO counts');
  assert.equal(status, 1);
  assert.match(out, /026_counts\.sql/);
  await untouched();
});

test('it creates the sites and the super admin', async () => {
  const { status, out } = run();
  assert.equal(status, 0, out);
  assert.doesNotMatch(out, /DeprecationWarning/);
  assert.deepEqual(await sites(), example.sites);
  const [owner, ...others] = await owners();
  assert.deepEqual([owner.username, owner.full_name, owner.email, owner.location_id, others.length], ['owner', 'Full Name', 'owner@example.com', null, 0]);
  assert.ok(await bcrypt.compare(PASSWORD, owner.password));
});

test('a second run updates names and the opening hours that are given, keeps the password and makes no second super admin', async () => {
  const [first] = await owners();
  save({ ...example, sites: [{ ...example.sites[0], open_time: '08:30', close_time: '20:00' }] });
  assert.equal(run(['--yes'], {}).status, 0);
  save({ sites: [{ name: 'Site A renamed', code: 'site-a' }, example.sites[1]], super_admin: { ...example.super_admin, full_name: 'New Name' } });
  assert.equal(run(['--yes'], {}).status, 0); // needs no password
  assert.deepEqual(await sites(), [{ name: 'Site A renamed', code: 'SITE-A', open_time: '08:30', close_time: '20:00' }, example.sites[1]]);
  save({ ...example, super_admin: { username: 'second', full_name: 'Second', email: 'second@example.com' } });
  assert.match(run().out, /still owner/);
  assert.deepEqual(await owners(), [{ ...first, full_name: 'New Name' }]);
});

test('a super admin who lost the password gets a new one on the server: signed out everywhere, waits ended, in the log', async () => {
  const reset = (args, env = { SETUP_PASSWORD: NEW }) => run(['--new-password', ...args], env, []);
  const NEW = 'Second-Horse-2';
  const [owner] = await owners();
  await signIn(db, owner.id);
  const wait = createHash('sha256').update(`id:${owner.id}`).digest('hex');
  await db.query("INSERT INTO invex.sign_in_tries (account_hash, ip, tries) VALUES ($1, '10.0.0.1', 6), ('any', '10.0.0.1', 6)", [wait]);
  const state = async () => (await db.query(`SELECT u.password, (SELECT count(*)::int FROM invex.sessions WHERE user_id = u.id AND ended_at IS NULL) AS open,
    (SELECT count(*)::int FROM invex.sign_in_tries) AS waits, (SELECT count(*)::int FROM invex.activity_logs WHERE user_id = u.id AND action = 'RESET_PASSWORD') AS logged
    FROM invex.users u WHERE id = $1`, [owner.id])).rows[0];
  const before = await state();
  assert.deepEqual([before.open, before.waits, before.logged], [1, 2, 0]);

  const look = reset([]);
  assert.equal(look.status, 0);
  assert.match(look.out, new RegExp(`Database: ${DB.database} on ${DB.host}\nSuper admin: owner\nNothing was changed`));
  assert.match(reset(['--yes'], {}).out, /Run this in a terminal/);
  assert.match(reset(['--yes'], { SETUP_PASSWORD: 'short' }).out, /at least 12 characters/);
  assert.match(reset(['--yes', 'somebody']).out, /Super admins: owner/);
  assert.deepEqual(await state(), before);

  const { status, out } = reset(['--yes']);
  assert.equal(status, 0, out);
  assert.ok(!out.includes(NEW));
  const after = await state();
  assert.ok(await bcrypt.compare(NEW, after.password));
  assert.deepEqual([after.open, after.waits, after.logged], [0, 1, 1]);
});

test('without a super admin, or with two, a new password is given to nobody by guess', async () => {
  const reset = (...args) => run(['--new-password', ...args], undefined, []);
  const second = await addUser(db, 'second', 'super_admin');
  const [first] = await owners();
  assert.match(reset('--yes').out, /Super admins: owner, second/);
  assert.deepEqual((await owners())[0], first);
  assert.equal(reset('--yes', 'Second').status, 0);
  assert.ok(await bcrypt.compare(PASSWORD, (await owners())[1].password));
  assert.deepEqual((await owners())[0], first);
  await db.query('DELETE FROM invex.activity_logs WHERE user_id = $1', [second]);
  await db.query('DELETE FROM invex.users WHERE id = $1', [second]);
  await db.query("UPDATE invex.users SET role = 'admin' WHERE id = $1", [first.id]);
  assert.match(reset('--yes').out, /no super admin/);
  await db.query("UPDATE invex.users SET role = 'super_admin' WHERE id = $1", [first.id]);
});

test('a username that belongs to someone else is not taken over', async () => {
  await db.query('DELETE FROM invex.sessions');
  await db.query('DELETE FROM invex.activity_logs');
  await db.query('DELETE FROM invex.users');
  await addUser(db, 'owner', 'admin');
  const { status, out } = run();
  assert.equal(status, 1);
  assert.match(out, /username is already used/);
  save({ ...example, super_admin: { ...example.super_admin, username: 'owner@example.com' } });
  assert.match(run().out, /cannot contain @/);
  assert.deepEqual(await owners(), []);
});
