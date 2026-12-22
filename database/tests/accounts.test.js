// Who may add, change and disable which account.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { addUser, signIn } = require('./setup');
const { start } = require('./api');

const PASSWORD = 'Correct-Horse-1';
let t;
let admin;
let boss;
let otherAdmin;
let staffId;

before(async () => {
  t = await start();
  admin = await signIn(t.db, t.ids.admin);
  boss = await signIn(t.db, t.ids.user);
  otherAdmin = await addUser(t.db, 'other-admin', 'admin');
  staffId = await addUser(t.db, 'helper', 'staff', t.ids.storeA);
});
after(() => t.stop());

const create = (token, body) => t.call(token, 'POST', '/users', { full_name: 'New Person', password: PASSWORD, ...body });
const update = (token, id, body) => t.call(token, 'PUT', `/users/${id}`, body);
const is = (r, status, code) => assert.deepEqual([r.status, r.body.code], [status, code], r.text);
const row = async (id) => (await t.db.query('SELECT * FROM invex.users WHERE id = $1', [id])).rows[0];

test('an admin lists staff only; the super admin lists everyone', async () => {
  const names = async (token) => (await t.call(token, 'GET', '/users')).body.data.map((u) => u.username).sort();
  assert.deepEqual(await names(admin), ['helper']);
  assert.deepEqual(await names(boss), ['helper', 'manager', 'other-admin', 'tester']);
  const [helper] = (await t.call(admin, 'GET', '/users')).body.data;
  assert.equal(helper.location_name, 'Store A');
  assert.equal(helper.disabled_at, null);
  assert.ok(!('password' in helper));
});

test('an admin adds staff at a site; the account can sign in', async () => {
  const r = await create(admin, { username: 'nurse1', email: 'nurse1@example.com', location_id: t.ids.storeB });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.body.data.role, r.body.data.location_name], ['staff', 'Store B']);
  assert.equal((await t.call(null, 'POST', '/auth/login', { username: 'nurse1', password: PASSWORD })).status, 200);
});

test('an admin cannot add, see, edit, disable or make an admin', async () => {
  for (const role of ['admin', 'super_admin', 'sub_admin', 'owner']) is(await create(admin, { username: `x-${role}`, role }), 403, 'NOT_ALLOWED');
  for (const id of [otherAdmin, t.ids.user, t.ids.admin]) {
    is(await t.call(admin, 'GET', `/users/${id}`), 403, 'NOT_ALLOWED');
    for (const body of [{ full_name: 'Changed' }, { disabled: true }, { password: PASSWORD }, { role: 'staff', location_id: t.ids.storeA }]) {
      is(await update(admin, id, body), 403, 'NOT_ALLOWED');
    }
  }
  for (const role of ['admin', 'super_admin']) is(await update(admin, staffId, { role }), 403, 'NOT_ALLOWED');
  assert.equal((await row(staffId)).role, 'staff');
  assert.equal((await row(otherAdmin)).disabled_at, null);
});

test('the super admin adds admins, changes roles and disables them, but never makes another super admin', async () => {
  const added = await create(boss, { username: 'admin2', role: 'admin', location_id: t.ids.storeA });
  assert.equal(added.status, 201, added.text);
  assert.equal(added.body.data.location_id, null); // an admin works at every site
  is(await create(boss, { username: 'boss2', role: 'super_admin' }), 403, 'NOT_ALLOWED');
  is(await update(boss, otherAdmin, { role: 'super_admin' }), 403, 'NOT_ALLOWED');

  const promoted = await update(boss, staffId, { role: 'admin' });
  assert.deepEqual([promoted.body.data.role, promoted.body.data.location_id], ['admin', null]);
  assert.equal((await update(boss, staffId, { role: 'staff' })).status, 400); // staff need a site
  assert.equal((await update(boss, staffId, { role: 'staff', location_id: t.ids.storeA })).status, 200);
  assert.ok((await update(boss, otherAdmin, { disabled: true })).body.data.disabled_at);
  assert.equal((await update(boss, otherAdmin, { disabled: false })).body.data.disabled_at, null);
});

test('nobody changes their own role or disables themselves', async () => {
  is(await update(boss, t.ids.user, { disabled: true }), 400, 'OWN_ACCOUNT');
  is(await update(boss, t.ids.user, { role: 'admin' }), 400, 'OWN_ACCOUNT');
  assert.equal((await update(boss, t.ids.user, { full_name: 'New Name' })).status, 200);
  const mine = await row(t.ids.user);
  assert.deepEqual([mine.role, mine.disabled_at, mine.full_name], ['super_admin', null, 'New Name']);
});

test('accounts are disabled, never deleted', async () => {
  assert.equal((await t.call(boss, 'DELETE', `/users/${staffId}`)).status, 404);
  assert.equal((await row(staffId)).is_deleted, false);
});

test('bad details are refused with a reason', async () => {
  const good = { username: 'nurse2', email: 'nurse2@example.com', location_id: t.ids.storeA };
  is(await create(admin, { ...good, password: 'short' }), 400, 'WEAK_PASSWORD');
  is(await create(admin, { ...good, username: 'helper' }), 409, 'USERNAME_TAKEN');
  is(await create(admin, { ...good, email: 'NURSE1@example.com' }), 409, 'EMAIL_TAKEN');
  for (const bad of [{ username: ' ' }, { full_name: '' }, { email: 'not-an-email' }, { location_id: null }, { location_id: 999999 },
    { username: 'x'.repeat(300) }]) {
    assert.equal((await create(admin, { ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await update(admin, staffId, { disabled: 'yes' })).status, 400);
  assert.equal((await update(admin, 'abc', {})).status, 404);
  assert.equal((await t.db.query(`SELECT 1 FROM invex.users WHERE username = 'nurse2'`)).rowCount, 0);
});
