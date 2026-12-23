// Notifications outside the app: who may subscribe, where the server will and will not send, what ends a subscription.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { addUser, signIn } = require('./setup');
const { start } = require('./api');
const { shareDevice } = require('./pins');
const { pushBox } = require('./pushBox');
const config = require('../../backend/src/config/env');
const pushModel = require('../../backend/models/pushModel');
const pushService = require('../../backend/services/pushService');

let t; let db; let ids; let box; let staff; let staffId;
const real = { ...pushService.wire };

before(async () => {
  t = await start();
  ({ db, ids } = t);
  box = await pushBox();
  staffId = await addUser(db, 'staff-a', 'staff', ids.storeA);
  staff = await signIn(db, staffId);
});
after(async () => { await box.stop(); await t.stop(); });
beforeEach(async () => { await db.query('DELETE FROM invex.push_subscriptions'); box.got.length = 0; });

const subscribe = (token, sub) => t.call(token, 'POST', '/push/subscribe', sub);
const saved = async () => (await db.query('SELECT endpoint, fail_count, last_error, last_ok_at IS NOT NULL AS ok FROM invex.push_subscriptions ORDER BY id')).rows
  .map((r) => ({ ...r, endpoint: r.endpoint.split('/').pop() }));
const receivers = async (site) => (await pushModel.forRestock(site)).map((s) => s.endpoint.split('/').pop()).sort();
const quiet = async (work) => {
  const lines = [];
  const { error } = console;
  console.error = (...args) => lines.push(args.join(' '));
  try { return [await work(), lines]; } finally { console.error = error; }
};

test('the key is public, and says so when push is not set up', async () => {
  assert.deepEqual((await t.call(staff, 'GET', '/push/key')).body, { success: true, key: box.publicKey });
  const { push } = config;
  config.push = { publicKey: '', privateKey: '', subject: '' };
  try {
    assert.deepEqual((await t.call(staff, 'GET', '/push/key')).body, { success: true, key: null });
    for (const [url, body] of [['/push/subscribe', box.subscribe('x')], ['/push/test']]) {
      const r = await t.call(staff, 'POST', url, body);
      assert.deepEqual([r.status, r.body.code], [503, 'PUSH_OFF'], url);
    }
    assert.deepEqual(await pushService.send(await pushModel.ofUser(staffId), { title: 'x' }), { sent: 0, failed: 0 });
  } finally { config.push = push; }
});

test('only a real subscription at a public https address is taken', async () => {
  const good = box.subscribe('good');
  const at = (endpoint) => ({ ...good, endpoint });
  const keys = (more) => ({ ...good, keys: { ...good.keys, ...more } });
  for (const wrong of [{}, { endpoint: good.endpoint }, keys({ auth: undefined }), keys({ auth: 'x' }), keys({ p256dh: 5 }), keys({ p256dh: good.keys.p256dh.slice(0, 40) }),
    keys({ p256dh: `BB${good.keys.p256dh.slice(2)}` }), at('http://push.example.com/x'), at('https://127.0.0.1/x'), at('https://2130706433/x'), at('https://0x7f.1/x'), at('https://[::1]/x'),
    at('https://[2606:4700::1111]/x'), at('https://8.8.8.8/x'), at('https://localhost/x'), at('https://push.example.com:8443/x'), at('https://me:secret@push.example.com/x'), at('ftp://push.example.com'),
    at('/x'), at(5), at(`https://push.example.com/${'x'.repeat(2000)}`)]) {
    const r = await subscribe(staff, wrong);
    assert.deepEqual([r.status, r.body.code], [400, 'INVALID_SUBSCRIPTION'], JSON.stringify(wrong));
  }
  assert.deepEqual(await saved(), []);
  assert.deepEqual((await subscribe(staff, good)).body, { success: true });
  assert.deepEqual((await subscribe(staff, { ...good, expirationTime: null })).body, { success: true });
  assert.equal((await saved()).length, 1);
});

test('the server connects to public addresses only, whatever a name points to', async () => {
  const { isPublic } = pushService;
  for (const address of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.9.9.9', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.5', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', '2001:db8::1', '2002:7f00:1::']) {
    assert.equal(isPublic(address), false, address);
  }
  for (const address of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '142.250.1.95', '2607:f8b0:4005::200a', '2a00:1450:4001::5f']) assert.equal(isPublic(address), true, address);

  // The real thing: a name that is this computer.
  await subscribe(staff, box.subscribe('home'));
  await db.query(`UPDATE invex.push_subscriptions SET endpoint = 'https://localhost/home'`);
  const fake = pushService.wire.request;
  pushService.wire.request = real.request;
  const [result, log] = await quiet(async () => pushService.send(await pushModel.ofUser(staffId), { title: 'x' }));
  pushService.wire.request = fake;
  assert.deepEqual([result, (await saved())[0].last_error], [{ sent: 0, failed: 1 }, 'PRIVATE_ADDRESS']);
  assert.equal(log.length, 1);
});

test('a test message reaches every browser of that person, and nobody else', async () => {
  const other = await signIn(db, staffId);
  const boss = await signIn(db, ids.user);
  assert.equal((await t.call(staff, 'POST', '/push/test')).body.code, 'NO_SUBSCRIPTION');
  for (const [token, name] of [[staff, 'phone'], [other, 'tablet'], [boss, 'boss']]) assert.equal((await subscribe(token, box.subscribe(name))).status, 200);
  assert.deepEqual((await t.call(staff, 'POST', '/push/test')).body, { success: true, sent: 2, failed: 0 });
  assert.deepEqual(box.got.map((g) => g.name).sort(), ['phone', 'tablet']);
  const [{ headers, message }] = box.got;
  assert.deepEqual([message.title, message.link, message.tag], ['Notifications work', '/profile', 'test']);
  assert.match(headers.authorization, /^vapid t=/);
  assert.equal(headers.ttl, '3600');
});

test('gone is deleted, a failure is counted, a redirect is not followed, and none of them stops the others', async () => {
  const names = ['gone', 'missing', 'broken', 'moved', 'silent', 'fine'];
  for (const name of names) await subscribe(await signIn(db, staffId), box.subscribe(name));
  Object.assign(box.answer, { gone: 410, missing: 404, broken: 500, moved: 302, silent: (req) => req.socket.destroy() });
  const [result, log] = await quiet(() => t.call(staff, 'POST', '/push/test'));
  assert.deepEqual(result.body, { success: true, sent: 1, failed: 5 });
  assert.deepEqual(box.got.map((g) => g.name).sort(), [...names].sort());
  assert.deepEqual((await saved()).map((r) => [r.endpoint, r.fail_count, r.last_error, r.ok]),
    [['broken', 1, 'HTTP 500', false], ['moved', 1, 'HTTP 302', false], ['silent', 1, 'ECONNRESET', false], ['fine', 0, null, true]]);
  const { rows } = await db.query('SELECT endpoint, p256dh, auth FROM invex.push_subscriptions');
  for (const secret of rows.flatMap((r) => Object.values(r))) assert.ok(!log.join().includes(secret));
  assert.equal(log.length, 3);
  box.answer.broken = 201;
  await quiet(() => t.call(staff, 'POST', '/push/test'));
  assert.deepEqual((await saved())[0], { endpoint: 'broken', fail_count: 0, last_error: null, ok: true });
});

test('an address that never answers is given up on', async () => {
  await subscribe(staff, box.subscribe('slow'));
  box.answer.slow = () => {};
  const { timeout } = pushService.wire;
  pushService.wire.timeout = 200;
  const [result] = await quiet(() => t.call(staff, 'POST', '/push/test'));
  pushService.wire.timeout = timeout;
  assert.deepEqual([result.body.failed, (await saved())[0].last_error, timeout], [1, 'TIMEOUT', 10_000]);
});

test('one browser has one subscription, and it is whoever is signed in there now', async () => {
  await subscribe(staff, box.subscribe('old'));
  const renewed = box.subscribe('new');
  await subscribe(staff, renewed);
  assert.deepEqual((await saved()).map((r) => r.endpoint), ['new']);
  const admin = await signIn(db, ids.admin);
  await subscribe(admin, renewed);
  assert.deepEqual([(await pushModel.ofUser(staffId)).length, (await pushModel.ofUser(ids.admin)).length], [0, 1]);

  const drop = (token, endpoint) => t.call(token, 'DELETE', '/push/subscribe', { endpoint });
  assert.deepEqual((await drop(staff, renewed.endpoint)).body, { success: true }); // not theirs: nothing happens
  assert.equal((await saved()).length, 1);
  for (const none of [undefined, 5, 'x']) assert.equal((await drop(admin, none)).status, 200);
  await drop(admin, renewed.endpoint);
  assert.deepEqual(await saved(), []);
});

test('who gets the restock message: staff of the site and admins, as things are now; never a shared device', async () => {
  const device = await shareDevice(t);
  const people = { a: staff, b: await signIn(db, await addUser(db, 'staff-b', 'staff', ids.storeB)), admin: await signIn(db, ids.admin), boss: await signIn(db, ids.user) };
  for (const [name, token] of Object.entries(people)) assert.equal((await subscribe(token, box.subscribe(name))).status, 200, name);
  assert.equal((await subscribe(device.token, box.subscribe('ipad'))).body.code, 'NOT_ON_SHARED_DEVICE');
  const { rows: [session] } = await db.query('SELECT id FROM invex.sessions WHERE device_id = $1', [device.id]);
  await pushModel.save(session.id, pushService.readSubscription(box.subscribe('ipad')), 'x'); // one from before
  assert.deepEqual([await receivers(ids.storeA), await receivers(ids.storeB)], [['a', 'admin'], ['admin', 'b']]);

  await db.query('UPDATE invex.users SET location_id = $2 WHERE id = $1', [staffId, ids.storeB]);
  assert.deepEqual([await receivers(ids.storeA), await receivers(ids.storeB)], [['admin'], ['a', 'admin', 'b']]);
  await db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [staffId]);
  assert.deepEqual(await receivers(ids.storeB), ['admin', 'b']);
  await db.query('UPDATE invex.users SET disabled_at = NULL, location_id = $2 WHERE id = $1', [staffId, ids.storeA]);

  assert.equal((await t.call(people.admin, 'DELETE', `/devices/${device.id}`)).status, 200);
  assert.deepEqual((await saved()).map((r) => r.endpoint).includes('ipad'), false);
  await db.query(`UPDATE invex.sessions SET expires_at = now() WHERE user_id = $1`, [ids.admin]);
  assert.deepEqual(await receivers(ids.storeA), ['a']);
  await db.query(`UPDATE invex.sessions SET ended_at = now() WHERE user_id = $1`, [staffId]); // signed out
  assert.deepEqual((await saved()).map((r) => r.endpoint), ['b', 'admin', 'boss']);
});
