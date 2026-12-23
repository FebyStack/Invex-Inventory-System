// Signing in, staying signed in, and being signed out: sessions, cookies, wrong tries, devices and live sockets.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { addUser, signIn } = require('./setup');
const { start } = require('./api');

const PASSWORD = 'Correct-Horse-1';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let t;
let hash;
let boss; // an admin's token
let userId;
let n = 0;

before(async () => {
  t = await start();
  hash = await bcrypt.hash(PASSWORD, 4);
  boss = await signIn(t.db, t.ids.admin);
});
after(() => t.stop());

// Every test gets its own staff account at Store A, `user<n>` with email `user<n>@example.com`.
beforeEach(async () => {
  n += 1;
  userId = await addUser(t.db, `user${n}`, 'staff', t.ids.storeA);
  await t.db.query('UPDATE invex.users SET password = $2, email = $3 WHERE id = $1', [userId, hash, `User${n}@example.com`]);
});

const login = (body = {}, headers = {}) => t.call(null, 'POST', '/auth/login', { username: `user${n}`, password: PASSWORD, ...body }, headers);
/** Signs in and returns { token, cookie } the way a browser would hold them. */
const device = async (headers) => {
  const r = await login({}, headers);
  assert.equal(r.status, 200, r.text);
  return { token: r.body.token, cookie: r.headers.get('set-cookie').split(';')[0] };
};
const refresh = ({ cookie } = {}) => t.call(null, 'POST', '/auth/refresh', undefined, cookie ? { Cookie: cookie } : {});
const me = ({ token }) => t.call(token, 'GET', '/auth/me');
const signedOut = async (d, code = 'SESSION_ENDED') => {
  const r = await me(d);
  assert.deepEqual([r.status, r.body.code], [401, 'AUTH_FAILED']);
  const again = await refresh(d);
  assert.deepEqual([again.status, again.body.code], [401, code]);
};
const sessionRow = async ({ token }) => (await t.db.query('SELECT * FROM invex.sessions WHERE id = $1', [jwt.decode(token).sid])).rows[0];

test('sign-in works with a username or an email and says who the person is', async () => {
  const user = { id: userId, username: `user${n}`, full_name: `user${n}`, email: `User${n}@example.com`, role: 'staff',
    location_id: t.ids.storeA, location_name: 'Store A', has_pin: false, guide_seen_at: null, capabilities: ['stock.move', 'stock.count', 'transfers.move', 'records.view', 'records.undo.own', 'restock.alerts'] };
  for (const who of [{ username: `user${n}` }, { username: undefined, email: `user${n}@EXAMPLE.com` }, { username: `user${n}@example.com` }]) {
    const { status, body } = await login(who);
    assert.equal(status, 200, JSON.stringify(who));
    assert.deepEqual(Object.keys(body).sort(), ['expires_in', 'success', 'token', 'user']);
    assert.equal(body.expires_in, 900);
    assert.deepEqual(body.user, user);
    const { sid, iat, exp } = jwt.decode(body.token);
    assert.equal(exp - iat, 900);
    assert.ok(Number.isInteger(sid));
    assert.deepEqual((await me(body)).body.user, user);
  }
});

test('the session cookie is out of reach of scripts and other sites, and Secure over HTTPS', async () => {
  const flags = (r) => r.headers.getSetCookie()[0].split('; ').filter((part) => !/^(invex_session|Expires)=/.test(part)).sort();
  const plain = await login();
  assert.match(plain.headers.get('set-cookie'), /^invex_session=[0-9a-f]{64};/);
  assert.deepEqual(flags(plain), ['HttpOnly', 'Max-Age=2592000', 'Path=/api', 'SameSite=Strict']);
  assert.deepEqual(flags(await login({}, { 'X-Forwarded-Proto': 'https' })),
    ['HttpOnly', 'Max-Age=2592000', 'Path=/api', 'SameSite=Strict', 'Secure']);

  // The database never holds the token itself.
  const token = plain.headers.get('set-cookie').slice('invex_session='.length, 'invex_session='.length + 64);
  assert.notEqual((await sessionRow(plain.body)).token_hash, token);
  assert.ok(!plain.text.includes(token));
});

test('after 15 minutes the access token stops and the cookie gets a new one', async () => {
  const d = await device();
  await t.db.query("UPDATE invex.sessions SET last_used_at = now() - INTERVAL '1 day' WHERE id = $1", [jwt.decode(d.token).sid]);
  const old = jwt.sign({ sid: jwt.decode(d.token).sid }, process.env.JWT_SECRET, { expiresIn: -1 });
  const late = await me({ token: old });
  assert.deepEqual([late.status, late.body.code], [401, 'TOKEN_EXPIRED']);

  const fresh = await refresh(d);
  assert.equal(fresh.status, 200);
  assert.deepEqual(Object.keys(fresh.body).sort(), ['expires_in', 'last_sync_at', 'success', 'token', 'user']);
  assert.equal(fresh.headers.get('set-cookie'), null); // tabs share the cookie, so it stays as it is
  assert.equal((await me(fresh.body)).status, 200);
  assert.ok(Date.now() - (await sessionRow(d)).last_used_at < 60_000);
});

test('no cookie, a made-up cookie or a 30-day-old session is not signed in, and the cookie is cleared', async () => {
  const d = await device();
  await t.db.query("UPDATE invex.sessions SET expires_at = now() - INTERVAL '1 second' WHERE id = $1", [jwt.decode(d.token).sid]);
  await signedOut(d, 'SESSION_EXPIRED');
  for (const cookie of [undefined, `invex_session=${'0'.repeat(64)}`, 'invex_session=x']) {
    const r = await refresh({ cookie });
    assert.deepEqual([r.status, r.body.code], [401, 'NO_SESSION']);
    assert.match(r.headers.get('set-cookie'), /^invex_session=;.*Expires=Thu, 01 Jan 1970/);
  }
});

test('a token signed with another key or for no session is refused', async () => {
  const forged = [jwt.sign({ sid: 1 }, 'another-secret-another-secret-another'), jwt.sign({ sid: 999999 }, process.env.JWT_SECRET),
    jwt.sign({ id: t.ids.user, role: 'super_admin' }, process.env.JWT_SECRET), jwt.sign({ sid: '1 OR 1=1' }, process.env.JWT_SECRET)];
  for (const token of forged) assert.equal((await me({ token })).status, 401);
});

test('signing out ends the session at once, sockets included, and always answers 200', async () => {
  const d = await device();
  const other = await device();
  const socket = await t.openSocket(d.token);
  const r = await t.call(null, 'POST', '/auth/logout', undefined, { Cookie: d.cookie });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /^invex_session=;/);
  assert.equal(await socket.closed, 4401);
  await signedOut(d, 'SESSION_EXPIRED'); // nothing left to hand over
  assert.equal((await me(other)).status, 200);
  assert.equal((await t.call(null, 'POST', '/auth/logout')).status, 200);
});

test('a disabled account is cut off at once on HTTP and /ws, and cannot sign in until it is enabled', async () => {
  const d = await device();
  const socket = await t.openSocket(d.token);
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { disabled: true })).status, 200);
  assert.equal(await socket.closed, 4401);
  await signedOut(d);
  await assert.rejects(t.openSocket(d.token), /answered 401/);

  const right = await login();
  assert.deepEqual([right.status, right.body.code, right.body.message], [403, 'ACCOUNT_DISABLED', 'This account is disabled. Ask an admin.']);
  assert.equal(right.headers.get('set-cookie'), null);
  assert.equal((await login({ password: 'wrong' })).status, 401); // a wrong password learns nothing about the account

  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { disabled: false })).status, 200);
  await signedOut(d); // enabling does not bring old sessions back
  await device();
});

test('an account disabled straight in the database is refused too', async () => {
  const d = await device();
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [userId]);
  await signedOut(d);
});

test('changing my password signs out my other devices and keeps this one', async () => {
  const here = await device();
  const phone = await device();
  const socket = await t.openSocket(phone.token);
  const change = (body) => t.call(here.token, 'PUT', '/auth/change-password', body);
  const wrong = await change({ current_password: 'nope', new_password: 'Another-Horse-2' });
  assert.deepEqual([wrong.status, wrong.body.code], [400, 'WRONG_PASSWORD']); // not 401: the app would think I am signed out
  assert.equal((await change({ current_password: PASSWORD, new_password: 'short' })).body.code, 'WEAK_PASSWORD');
  assert.equal((await me(phone)).status, 200);

  assert.equal((await change({ current_password: PASSWORD, new_password: 'Another-Horse-2' })).status, 200);
  assert.equal(await socket.closed, 4401);
  await signedOut(phone);
  assert.equal((await me(here)).status, 200);
  assert.equal((await refresh(here)).status, 200);
  assert.equal((await login()).status, 401);
  assert.equal((await login({ password: 'Another-Horse-2' })).status, 200);
});

test('an admin setting a new password signs the person out everywhere', async () => {
  const devices = [await device(), await device()];
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { password: 'Another-Horse-2' })).status, 200);
  for (const d of devices) await signedOut(d);
});

test('I see my own devices and can sign one out', async () => {
  const phone = await device({ 'User-Agent': IPHONE });
  const here = await device({ 'User-Agent': 'curl/8' });
  const { body } = await t.call(here.token, 'GET', '/auth/sessions');
  assert.deepEqual(body.data.map((s) => [s.device, s.current]), [['Unknown device', true], ['Safari on iPhone', false]]);
  assert.deepEqual(Object.keys(body.data[0]).sort(), ['created_at', 'current', 'device', 'id', 'last_sync_at', 'last_used_at', 'waiting']);

  const socket = await t.openSocket(phone.token);
  const end = (id) => t.call(here.token, 'DELETE', `/auth/sessions/${id}`);
  assert.equal((await end(body.data[1].id)).status, 200);
  assert.equal(await socket.closed, 4401);
  await signedOut(phone);
  assert.equal((await end(body.data[1].id)).status, 404);
  assert.equal((await end(jwt.decode(boss).sid)).status, 404); // somebody else's
  assert.equal((await t.call(boss, 'GET', '/auth/me')).status, 200);
});

test('an admin sees and ends the devices of staff, one or all', async () => {
  const [one, two, three] = [await device({ 'User-Agent': IPHONE }), await device(), await device()];
  const url = `/users/${userId}/sessions`;
  const { body } = await t.call(boss, 'GET', url);
  assert.equal(body.data.length, 3);
  assert.ok(body.data.every((s) => s.current === false));

  const socket = await t.openSocket(one.token);
  assert.equal((await t.call(boss, 'DELETE', `${url}/${jwt.decode(one.token).sid}`)).status, 200);
  assert.equal(await socket.closed, 4401);
  await signedOut(one);
  assert.equal((await me(two)).status, 200);
  assert.equal((await t.call(boss, 'DELETE', url)).body.ended, 2);
  await signedOut(two);
  await signedOut(three);

  // An admin does not reach the super admin's devices, nor one person's session through another person.
  const top = jwt.decode(await signIn(t.db, t.ids.user)).sid;
  for (const [method, path] of [['GET', ''], ['DELETE', ''], ['DELETE', `/${top}`]]) {
    assert.equal((await t.call(boss, method, `/users/${t.ids.user}/sessions${path}`)).status, 403);
  }
  assert.equal((await t.call(boss, 'DELETE', `${url}/${top}`)).status, 404);
});

test('a changed role or site reaches open sockets: they reconnect', async () => {
  const d = await device();
  const socket = await t.openSocket(d.token);
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { location_id: t.ids.storeB })).status, 200);
  assert.equal(await socket.closed, 4401);
  assert.equal((await me(d)).body.user.location_name, 'Store B'); // still signed in, at the new site
});

// ---- something changes at the very moment somebody signs in ----

const sessions = async () => (await t.db.query('SELECT count(*)::int AS n FROM invex.sessions WHERE user_id = $1', [userId])).rows[0].n;

test('no session is opened with a password or an account that stopped being right while it was checked', async () => {
  const reset = await t.during('UPDATE invex.users SET password = $2 WHERE id = $1', [userId, await bcrypt.hash('Another-Horse-2', 4)], () => login());
  assert.deepEqual([reset.status, reset.body.code, reset.headers.get('set-cookie')], [401, 'INVALID_LOGIN', null]);
  const disabled = await t.during('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [userId], () => login({ password: 'Another-Horse-2' }));
  assert.deepEqual([disabled.status, disabled.body.code, disabled.headers.get('set-cookie')], [403, 'ACCOUNT_DISABLED', null]);
  assert.equal(await sessions(), 0);
});

test('a reset by an admin wins from a password change that was on its way', async () => {
  const d = await device();
  const reset = await bcrypt.hash('Another-Horse-2', 4);
  const change = await t.during('UPDATE invex.users SET password = $2 WHERE id = $1', [userId, reset],
    () => t.call(d.token, 'PUT', '/auth/change-password', { current_password: PASSWORD, new_password: 'Mine-Again-3' }));
  assert.deepEqual([change.status, change.body.code], [401, 'AUTH_FAILED'], change.text);
  assert.equal((await t.db.query('SELECT password FROM invex.users WHERE id = $1', [userId])).rows[0].password, reset);

  const pin = await t.during('UPDATE invex.sessions SET ended_at = now() WHERE user_id = $1', [userId], () => t.call(d.token, 'PUT', '/auth/pin', { pin: '4821' }));
  assert.equal(pin.status, 401, pin.text);
  assert.equal((await t.db.query('SELECT pin_hash FROM invex.users WHERE id = $1', [userId])).rows[0].pin_hash, null);
});

test('who becomes an admin signs in again, and nobody else sets their PIN at that moment', async () => {
  const d = await device();
  const pin = await t.during(`UPDATE invex.users SET role = 'admin', location_id = NULL WHERE id = $1`, [userId], () => t.call(boss, 'PUT', `/users/${userId}/pin`, { pin: '4821' }));
  assert.deepEqual([pin.status, pin.body.code], [403, 'NOT_ALLOWED'], pin.text);
  assert.equal((await t.db.query('SELECT pin_hash FROM invex.users WHERE id = $1', [userId])).rows[0].pin_hash, null);

  await t.db.query(`UPDATE invex.users SET role = 'staff', location_id = $2 WHERE id = $1`, [userId, t.ids.storeA]);
  assert.equal((await t.call(await signIn(t.db, t.ids.user), 'PUT', `/users/${userId}`, { role: 'admin' })).status, 200);
  await signedOut(d);
});

test('a sign-in and a refresh answer with the role and the site of that moment', async () => {
  const promoted = await t.during("UPDATE invex.users SET role = 'admin', location_id = NULL WHERE id = $1", [userId], () => login());
  assert.deepEqual([promoted.status, promoted.body.user.role, promoted.body.user.location_id], [200, 'admin', null]);
  assert.ok(promoted.body.user.capabilities.includes('sites.all'));

  const d = { cookie: promoted.headers.get('set-cookie').split(';')[0], token: promoted.body.token };
  const change = (sql) => t.during(`WITH used AS (UPDATE invex.sessions SET waiting = 0 WHERE user_id = $1) UPDATE invex.users SET ${sql} WHERE id = $1`,
    [userId], () => refresh(d));
  const demoted = await change(`role = 'staff', location_id = ${t.ids.storeB}`);
  assert.deepEqual([demoted.status, demoted.body.user.role, demoted.body.user.location_name], [200, 'staff', 'Store B']);
  assert.ok(!demoted.body.user.capabilities.includes('sites.all'));
  assert.equal((await change('disabled_at = now()')).status, 401);
});

// ---- wrong tries ----

const from = (ip) => ({ 'X-Forwarded-For': ip });

test('five wrong tries make that account wait from that address only', async () => {
  for (let i = 0; i < 5; i += 1) assert.equal((await login({ password: 'wrong' }, from('10.0.0.1'))).status, 401);
  const r = await login({}, from('10.0.0.1')); // even the right password waits
  assert.deepEqual([r.status, r.body.code], [429, 'TOO_MANY_TRIES']);
  assert.ok(r.body.retry_after > 890 && r.body.retry_after <= 900);
  assert.equal(r.headers.get('retry-after'), String(r.body.retry_after));

  assert.equal((await login({}, from('10.0.0.2'))).status, 200); // nobody can lock a colleague out from elsewhere
  assert.equal((await login({ username: 'tester', password: 'wrong' }, from('10.0.0.1'))).status, 401); // other accounts go on

  // It is in the database, so a restart forgets nothing; the wait ends by itself.
  await t.db.query("UPDATE invex.sign_in_tries SET reset_at = now() - INTERVAL '1 second' WHERE ip = '10.0.0.1'");
  assert.equal((await login({}, from('10.0.0.1'))).status, 200);
});

test('the username and the email of one account share the count', async () => {
  const typed = [`user${n}`, `user${n}@example.com`, `USER${n}@example.com`, `user${n}`, `user${n}@example.com`];
  for (const username of typed) assert.equal((await login({ username, password: 'wrong' }, from('10.0.1.1'))).status, 401);
  for (const username of new Set(typed)) assert.equal((await login({ username }, from('10.0.1.1'))).status, 429, username);
});

test('thirty wrong tries from one address, whatever the accounts, make that address wait', async () => {
  const ip = from('10.0.1.2');
  const wrong = async (i) => (await login({ username: `somebody-${i}`, password: 'wrong' }, ip)).status;
  for (let i = 0; i < 29; i += 1) assert.equal(await wrong(i), 401);
  for (let i = 0; i < 3; i += 1) assert.equal((await login({}, ip)).status, 200); // right ones do not count, nor clear the others
  assert.equal(await wrong(29), 401);

  const r = await login({}, ip);
  assert.deepEqual([r.status, r.body.code], [429, 'TOO_MANY_TRIES']);
  assert.ok(r.body.retry_after > 890 && r.body.retry_after <= 900);
  assert.equal((await login({}, from('10.0.1.3'))).status, 200);
  await t.db.query("UPDATE invex.sign_in_tries SET reset_at = now() - INTERVAL '1 second' WHERE ip = '10.0.1.2'");
  assert.equal((await login({}, ip)).status, 200);
});

test('TRUST_PROXY says how many proxies to believe: 1 unless set, and never a guess', () => {
  const trusted = (TRUST_PROXY) => {
    const { status, stdout } = spawnSync(process.execPath, ['-e', "console.log(require('./backend/src/app').get('trust proxy'))"],
      { cwd: path.join(__dirname, '../..'), encoding: 'utf8', env: { ...process.env, TRUST_PROXY } });
    return status === 0 ? stdout.trim() : 'refused';
  };
  assert.deepEqual(['', '0', '2', 'yes', '-1'].map(trusted), ['1', '0', '2', 'refused', 'refused']);
});

test('an account that does not exist answers exactly the same', async () => {
  const answers = async (username) => {
    const out = [];
    for (let i = 0; i < 6; i += 1) {
      const { status, body } = await login({ username, password: 'wrong' }, from('10.0.0.3'));
      out.push([status, body.code, body.message]);
    }
    return out;
  };
  assert.deepEqual(await answers('nobody-here'), await answers(`user${n}`));
});

test('a right password clears the count', async () => {
  for (let round = 0; round < 2; round += 1) {
    for (let i = 0; i < 4; i += 1) assert.equal((await login({ password: 'wrong' }, from('10.0.0.4'))).status, 401);
    assert.equal((await login({}, from('10.0.0.4'))).status, 200);
  }
});

test('a new password ends the wait of that account at every address, and of nothing else', async () => {
  const wait = async (ip) => { for (let i = 0; i < 5; i += 1) await login({ password: 'wrong' }, from(ip)); };
  const status = async (password, ip) => (await login({ password }, from(ip))).status;
  for (const ip of ['10.0.3.1', '10.0.3.2']) await wait(ip);
  const { token } = await device();
  assert.equal(await status(PASSWORD, '10.0.3.1'), 429);
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { full_name: 'Same password' })).status, 200);
  assert.equal(await status(PASSWORD, '10.0.3.1'), 429); // any other change says nothing about the tries

  assert.equal((await t.call(token, 'PUT', '/auth/change-password', { current_password: PASSWORD, new_password: 'Another-Horse-2' })).status, 200);
  for (const ip of ['10.0.3.1', '10.0.3.2']) assert.equal(await status('Another-Horse-2', ip), 200);

  await wait('10.0.3.1');
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { password: 'Third-Horse-3' })).status, 200);
  assert.equal(await status('Third-Horse-3', '10.0.3.1'), 200);

  // The wait of a whole address stays, whoever gets a new password.
  for (let i = 0; i < 30; i += 1) await login({ username: `somebody-${i}`, password: 'wrong' }, from('10.0.3.4'));
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { password: PASSWORD })).status, 200);
  assert.equal(await status(PASSWORD, '10.0.3.4'), 429);
});

test('tries sent at the same moment cannot slip past the limit', async () => {
  const all = await Promise.all(Array.from({ length: 12 }, () => login({ password: 'wrong' }, from('10.0.0.5'))));
  assert.equal(all.filter((r) => r.status === 401).length, 5);
  assert.equal(all.filter((r) => r.status === 429).length, 7);
});

test('the password cannot be guessed on a borrowed screen: a password change counts tries like a sign-in', async () => {
  const { token } = await device();
  const change = (current_password, ip, new_password = 'Another-Horse-2') =>
    t.call(token, 'PUT', '/auth/change-password', { current_password, new_password }, from(ip));

  // A right password clears the count, a request that never reaches the check is not a try, and sign-in shares the count.
  for (let i = 0; i < 4; i += 1) assert.equal((await change('wrong', '10.0.2.1')).status, 400);
  assert.equal((await login({}, from('10.0.2.1'))).status, 200);
  for (let i = 0; i < 3; i += 1) assert.equal((await change('wrong', '10.0.2.1')).body.code, 'WRONG_PASSWORD');
  assert.equal((await change('wrong', '10.0.2.1', 'short')).body.code, 'WEAK_PASSWORD');
  for (let i = 0; i < 2; i += 1) assert.equal((await login({ password: 'wrong' }, from('10.0.2.1'))).status, 401);

  const r = await change(PASSWORD, '10.0.2.1'); // even the right password waits
  assert.deepEqual([r.status, r.body.code], [429, 'TOO_MANY_TRIES']);
  assert.ok(r.body.retry_after > 890 && r.body.retry_after <= 900);
  assert.equal(r.headers.get('retry-after'), String(r.body.retry_after));
  assert.equal((await login({}, from('10.0.2.1'))).status, 429);
  assert.equal((await me({ token })).status, 200); // still signed in

  const all = await Promise.all(Array.from({ length: 12 }, () => change('wrong', '10.0.2.2')));
  assert.equal(all.filter((x) => x.status === 400).length, 5);
  assert.equal(all.filter((x) => x.status === 429).length, 7);

  for (let i = 0; i < 4; i += 1) assert.equal((await change('wrong', '10.0.2.3')).status, 400);
  assert.equal((await change(PASSWORD, '10.0.2.3')).status, 200);
  for (let i = 0; i < 5; i += 1) assert.equal((await change('wrong', '10.0.2.3')).status, 400);
  assert.equal((await change('wrong', '10.0.2.3')).status, 429);
});

test('a sign-in without a name or a password is 400 and not a try', async () => {
  for (const body of [{ username: '' }, { password: '' }, { password: { $ne: 1 } }, { username: ['tester'] }]) {
    assert.equal((await login(body, from('10.0.0.6'))).status, 400, JSON.stringify(body));
  }
  assert.equal((await t.db.query("SELECT 1 FROM invex.sign_in_tries WHERE ip = '10.0.0.6'")).rowCount, 0);
});

// ---- Supabase checks the passwords ----

test('with Supabase, only the password check changes: the session, the cookie and the limit stay ours', async (ctx) => {
  const supabase = require('../../backend/services/supabaseAuthService');
  const asked = [];
  let answer = async () => ({ user: { app_metadata: { invex_user_id: userId } }, session: { access_token: 'theirs' } });
  ctx.mock.method(supabase, 'isSupabaseAuthConfigured', () => true);
  ctx.mock.method(supabase, 'signInWithPassword', (...args) => { asked.push(args); return answer(); });
  const signOut = ctx.mock.method(supabase, 'signOut', async () => {});

  const r = await login({ password: 'typed' }, from('10.0.0.7'));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(asked, [[`User${n}@example.com`, 'typed']]);
  assert.deepEqual(signOut.mock.calls[0].arguments, ['theirs']); // their session is not kept
  assert.ok(!r.text.includes('theirs'));
  assert.equal((await refresh({ cookie: r.headers.get('set-cookie').split(';')[0] })).status, 200);

  // A sign-in linked to another person opens nothing.
  answer = async () => ({ user: { app_metadata: { invex_user_id: t.ids.user } }, session: { access_token: 'theirs' } });
  assert.equal((await login({}, from('10.0.0.7'))).status, 401);

  // A name nobody has takes as long as a wrong password does.
  answer = async () => { await new Promise((resolve) => { setTimeout(resolve, 200); }); throw Object.assign(new Error('Invalid login credentials'), { statusCode: 401 }); };
  for (const [username, ip] of [[undefined, '10.0.0.9'], ['nobody-here', '10.0.0.10']]) {
    const began = Date.now();
    assert.equal((await login({ password: 'wrong', ...(username && { username }) }, from(ip))).status, 401);
    const ms = Date.now() - began;
    assert.ok(ms >= 190 && ms < 500, `${username}: ${ms} ms`);
  }

  // Supabase down is not a wrong password, however often it happens.
  answer = async () => { throw Object.assign(new Error('The sign-in service is unavailable. Try again shortly.'), { statusCode: 503 }); };
  for (let i = 0; i < 7; i += 1) assert.equal((await login({}, from('10.0.0.8'))).status, 503);
  const change = { current_password: PASSWORD, new_password: 'Another-Horse-2' };
  for (let i = 0; i < 7; i += 1) assert.equal((await t.call(r.body.token, 'PUT', '/auth/change-password', change, from('10.0.0.8'))).status, 503);
});

test('with Supabase, a sign-in with the old password while it is being changed there does not last', async (ctx) => {
  const supabase = require('../../backend/services/supabaseAuthService');
  ctx.mock.method(supabase, 'isSupabaseAuthConfigured', () => true);
  ctx.mock.method(supabase, 'signInWithPassword', async () => ({ user: { app_metadata: { invex_user_id: userId } }, session: { access_token: 'theirs' } }));
  ctx.mock.method(supabase, 'signOut', async () => {});
  ctx.mock.method(supabase, 'findByInvexId', async () => ({ id: 'theirs', email: `user${n}@example.com` }));
  let early;
  ctx.mock.method(supabase, 'updateUser', async () => { early = await device(); });
  assert.equal((await t.call(boss, 'PUT', `/users/${userId}`, { password: 'Another-Horse-2' })).status, 200);
  await signedOut(early);
});

// ---- the outside world ----

test('search engines are told to stay out, and other websites get no access', async () => {
  const r = await t.call(null, 'GET', '/health', undefined, { Origin: 'https://elsewhere.example' });
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});
