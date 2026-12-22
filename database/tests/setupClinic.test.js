// scripts/setup-clinic.js: a fresh database gets its sites and one super admin, and a second run repeats nothing.
// Run: pnpm test
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const bcrypt = require('bcrypt');
const { DB, rebuild, connect, addUser } = require('./setup');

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
const run = (args = ['--yes'], env = { SETUP_PASSWORD: PASSWORD }) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, file, ...args], {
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

test('a username that belongs to someone else is not taken over', async () => {
  await db.query('DELETE FROM invex.users');
  await addUser(db, 'owner', 'admin');
  const { status, out } = run();
  assert.equal(status, 1);
  assert.match(out, /username is already used/);
  assert.deepEqual(await owners(), []);
});
