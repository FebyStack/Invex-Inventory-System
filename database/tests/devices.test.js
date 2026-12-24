// Shared devices and PINs: what a device may do, whose record it is, and what a wrong PIN does.
// Which routes a device may call at all is in access.test.js.
// Run: pnpm test
const { test, before, after, afterEach, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');
const { seal, shareDevice, setPin } = require('./pins');

let t;
let ids;
let admin; // token
let ipad; // shared, at Store A
const people = {}; // name → id

const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const day = (d) => new Date(Date.now() + d * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
const PIN = { ana: '4821', ben: '7730', far: '5512', manager: '9064' };

before(async () => {
  t = await start();
  ids = t.ids;
  admin = await signIn(t.db, ids.admin);
  people.ana = await addUser(t.db, 'ana', 'staff', ids.storeA);
  people.ben = await addUser(t.db, 'ben', 'staff', ids.storeA);
  people.far = await addUser(t.db, 'far', 'staff', ids.storeB);
  people.manager = ids.admin;
  for (const [name, pin] of Object.entries(PIN)) await setPin(t, people[name], pin);
  ipad = await shareDevice(t);
  // `ledger` rows of the tests below: a tracked product with lots, and one without.
  await t.db.query('UPDATE invex.products SET track_expiry = TRUE WHERE id = $1', [ids.widget]);
});
after(() => t.stop());
beforeEach(async () => {
  await t.db.query('UPDATE invex.users SET pin_failed = 0, pin_locked_until = NULL, disabled_at = NULL');
  await setStock(t.db, ids.widget, ids.storeA, 100);
  await t.db.query(`UPDATE invex.product_batches SET quantity = 100, expiry_date = $2 WHERE id = $1`, [ids.batch, day(400)]);
  await setStock(t.db, ids.gadget, ids.storeA, 100);
});
afterEach(async () => {
  assert.deepEqual(await rows(`SELECT p.name, s.quantity, COALESCE(sum(b.quantity), 0)::int AS lots
      FROM invex.product_stock s JOIN invex.products p ON p.id = s.product_id AND p.track_expiry
      LEFT JOIN invex.product_batches b ON b.product_id = s.product_id AND b.location_id = s.location_id AND NOT b.is_deleted
     GROUP BY s.location_id, 1, 2 HAVING s.quantity <> COALESCE(sum(b.quantity), 0) OR s.quantity < 0`), []);
});

const stock = async (id) => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, ids.storeA])).quantity;
const failed = async (name) => (await one('SELECT pin_failed AS n FROM invex.users WHERE id = $1', [people[name]])).n;
const orderOf = async (id) => one('SELECT user_id, device_id FROM invex.orders WHERE id = $1', [id]);
/** What a review says of the record of `record`. */
const ONE = { kind: 'stock_out', reason: 'used', items: [{ product_id: 2, name: 'GADGET', quantity: 1 }] };
const reviewsOf = (key) => rows('SELECT kind, status, user_id, device_id, details FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id', [key]);

const record = (extra = {}) => ({
  id: randomUUID(), kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: true,
  data: { reason: 'used', items: [{ product_id: ids.gadget, quantity: 1 }] }, ...extra });
const send = async (records, token = ipad.token) => {
  const r = await t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records });
  assert.equal(r.status, 200, r.text);
  return r.body.results;
};
/** One record from the shared device, with the PIN `pin` typed for `name`. */
const save = async (name, pin = PIN[name], extra = {}) => {
  const rec = record(extra);
  if (name) rec.who = await ipad.sign(rec, people[name], pin);
  const [result] = await send([rec]);
  return { ...result, sent: rec };
};

// ---- the device itself

test('an admin turns this browser into a shared device: their session here ends, the device is signed in', async () => {
  const token = await signIn(t.db, ids.admin);
  const own = await one('SELECT max(id) AS id FROM invex.sessions WHERE user_id = $1', [ids.admin]);
  const r = await t.call(token, 'POST', '/devices', { name: '  Room 2 iPad ', location_id: ids.storeA });
  assert.equal(r.status, 201, r.text);
  const user = { id: null, username: null, full_name: null, email: null, role: 'staff', location_id: ids.storeA, location_name: 'Store A',
    device: { id: r.body.data.id, name: 'Room 2 iPad' }, capabilities: ['stock.move', 'stock.count', 'transfers.move', 'records.view', 'records.undo.own', 'restock.alerts'] };
  assert.deepEqual(r.body.user, user);
  assert.ok((await one('SELECT ended_at FROM invex.sessions WHERE id = $1', [own.id])).ended_at);
  assert.equal((await t.call(token, 'GET', '/auth/me')).status, 401);
  assert.deepEqual((await t.call(r.body.token, 'GET', '/auth/me')).body.user, user);

  const setCookie = r.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const again = await t.call(null, 'POST', '/auth/refresh', {}, { Cookie: setCookie.split(';')[0] });
  assert.deepEqual(again.body.user, user);
  assert.match(again.headers.get('set-cookie') || '', /invex_session=[0-9a-f]{64}/, 'the cookie of a device is renewed');
  assert.equal((await one('SELECT expires_at = \'infinity\' AS ok FROM invex.sessions WHERE device_id = $1', [user.device.id])).ok, true);

  const { data } = (await t.call(admin, 'GET', '/devices')).body;
  const row = data.find((d) => d.id === user.device.id);
  assert.deepEqual({ ...row, created_at: null, last_seen_at: null },
    { id: user.device.id, name: 'Room 2 iPad', location_id: ids.storeA, location_name: 'Store A', created_by: 'manager', created_at: null, last_seen_at: null, waiting: null, unconfirmed: false });
});

test('a device needs a name and a site that exists', async () => {
  for (const [body, code] of [[{ name: ' ', location_id: ids.storeA }, 'INVALID_NAME'], [{ name: 'x'.repeat(61), location_id: ids.storeA }, 'INVALID_NAME'], [{ name: 5, location_id: ids.storeA }, 'INVALID_NAME'],
    [{ name: 'A' }, 'INVALID_SITE'], [{ name: 'A', location_id: 999999 }, 'INVALID_SITE']]) {
    const r = await t.call(admin, 'POST', '/devices', body);
    assert.deepEqual([r.status, r.body.code], [400, code]);
  }
  assert.equal((await t.call(admin, 'GET', '/auth/me')).status, 200, 'a refused try signs nobody out');
});

test('a device is set up only by somebody who may do that, and is signed in, at that very moment', async () => {
  const id = await addUser(t.db, 'leaving', 'admin');
  const made = async () => (await one('SELECT count(*)::int AS n FROM invex.devices')).n;
  const before = await made();
  const during = async (sql) => {
    const token = await signIn(t.db, id);
    const r = await t.during(sql, [id], () => t.call(token, 'POST', '/devices', { name: 'Too late', location_id: ids.storeA }));
    return [r.status, r.body.code, r.headers.get('set-cookie')];
  };
  assert.deepEqual(await during('UPDATE invex.sessions SET ended_at = now() WHERE user_id = $1'), [401, 'AUTH_FAILED', null]);
  assert.deepEqual(await during(`UPDATE invex.users SET role = 'staff', location_id = ${ids.storeA} WHERE id = $1`), [403, 'NOT_ALLOWED', null]);
  await t.db.query("UPDATE invex.users SET role = 'admin', location_id = NULL WHERE id = $1", [id]);
  assert.deepEqual(await during('UPDATE invex.users SET disabled_at = now() WHERE id = $1'), [403, 'NOT_ALLOWED', null]);
  assert.equal(await made(), before);
});

test('nobody signs in or out on a shared device', async () => {
  const headers = { Cookie: ipad.cookie };
  const login = await t.call(null, 'POST', '/auth/login', { username: 'manager', password: 'whatever' }, headers);
  assert.deepEqual([login.status, login.body.code], [409, 'SHARED_DEVICE']);
  const logout = await t.call(null, 'POST', '/auth/logout', {}, headers);
  assert.deepEqual([logout.status, logout.body.code], [403, 'SHARED_DEVICE']);
  assert.equal((await t.call(ipad.token, 'GET', '/auth/me')).status, 200);
});

// ---- PINs

test('a PIN is exactly four digits and not one everybody tries first', async () => {
  const ana = await signIn(t.db, people.ana);
  for (const pin of [undefined, 4821, '482', '48210', '48 1', 'abcd', '４８２１', '-482', null]) {
    const r = await t.call(ana, 'PUT', '/auth/pin', { pin });
    assert.deepEqual([r.status, r.body.code], [400, 'INVALID_PIN'], String(pin));
  }
  for (const pin of ['0000', '1111', '9999', '1234']) {
    const r = await t.call(ana, 'PUT', '/auth/pin', { pin });
    assert.deepEqual([r.status, r.body.code], [400, 'WEAK_PIN'], pin);
  }
  assert.equal((await t.call(ana, 'PUT', '/auth/pin', { pin: '0420' })).status, 200);
  assert.equal((await save('ana', '0420')).status, 'saved');
  assert.equal((await t.call(ana, 'PUT', '/auth/pin', { pin: PIN.ana })).status, 200);
  assert.equal((await t.call(await signIn(t.db, ids.user), 'PUT', '/auth/pin', { pin: '4821' })).status, 403, 'who moves no stock needs none');
});

test('an admin sets, removes and unlocks the PIN of staff, not of another admin', async () => {
  const other = await addUser(t.db, 'manager-2', 'admin');
  assert.equal((await t.call(admin, 'PUT', `/users/${other}/pin`, { pin: '4821' })).status, 403);
  assert.equal((await t.call(await signIn(t.db, people.ana), 'PUT', `/users/${people.ben}/pin`, { pin: '4821' })).status, 403);
  await t.db.query(`UPDATE invex.users SET pin_failed = 5, pin_locked_until = now() + INTERVAL '9 minutes' WHERE id = $1`, [people.ben]);
  const listed = async () => (await t.call(admin, 'GET', '/users')).body.data.find((u) => u.id === people.ben);
  assert.ok((await listed()).pin_locked_until);
  const r = await t.call(admin, 'PUT', `/users/${people.ben}/pin`, { pin: PIN.ben });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.data.has_pin, r.body.data.pin_locked_until], [true, null]);
  assert.equal((await save('ben')).status, 'saved');
  assert.equal((await t.call(admin, 'PUT', `/users/${people.ben}/pin`, { pin: null })).body.data.has_pin, false);
  assert.equal((await save('ben')).code, 'WHO_UNKNOWN');
  await setPin(t, people.ben, PIN.ben);
  assert.equal((await t.call(await signIn(t.db, people.ben), 'GET', '/auth/me')).body.user.has_pin, true);
});

test('a PIN that somebody else may know does not stay when the person becomes an admin', async () => {
  const id = await addUser(t.db, 'promoted', 'staff', ids.storeA);
  const top = await signIn(t.db, ids.user);
  const give = (body) => t.call(top, 'PUT', `/users/${id}`, body);
  const pin = async () => (await one('SELECT pin_hash FROM invex.users WHERE id = $1', [id])).pin_hash;
  const byAdmin = () => t.call(admin, 'PUT', `/users/${id}/pin`, { pin: '6184' });

  assert.equal((await byAdmin()).body.data.has_pin, true);
  await t.db.query("UPDATE invex.users SET pin_failed = 5, pin_locked_until = now() + INTERVAL '5 minutes' WHERE id = $1", [id]);
  assert.equal((await give({ full_name: 'Still staff', location_id: ids.storeB })).body.data.has_pin, true); // only the role matters
  const up = (await give({ role: 'admin' })).body.data;
  assert.deepEqual([up.role, up.has_pin, up.pin_locked_until], ['admin', false, null]);
  const own = await signIn(t.db, id);
  assert.equal((await t.call(own, 'PUT', '/auth/pin', { pin: '7315' })).status, 200);
  assert.equal((await give({ role: 'staff', location_id: ids.storeA })).body.data.has_pin, true); // nobody else knows this one

  // Promoted at the very moment an admin sets it.
  const late = await t.during("UPDATE invex.users SET role = 'admin', location_id = NULL, pin_hash = NULL WHERE id = $1", [id], byAdmin);
  assert.deepEqual([late.status, late.body.code, await pin()], [403, 'NOT_ALLOWED', null]);
});

test('the snapshot of a shared device names who can be picked, and nothing else about them', async () => {
  await addUser(t.db, 'no-pin', 'staff', ids.storeA);
  const snapshot = async (token, site = '') => (await t.call(token, 'GET', `/sync/snapshot${site}`)).body;
  const { people: listed, pin_key } = await snapshot(ipad.token);
  assert.deepEqual(listed, [{ id: people.ana, full_name: 'ana' }, { id: people.ben, full_name: 'ben' }, { id: ids.admin, full_name: 'manager' }]);
  assert.equal(Buffer.from(pin_key, 'base64url').length, 65);
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [people.ben]);
  assert.equal((await snapshot(ipad.token)).people.length, 2);
  for (const own of [await snapshot(admin, `?location_id=${ids.storeA}`), await snapshot(await signIn(t.db, people.ana))]) {
    assert.deepEqual(['people' in own, 'pin_key' in own], [false, false]);
  }
});

test('two people with the same name on one shared device can be told apart: their usernames come along', async () => {
  const named = async (username, full_name, site = ids.storeA) => {
    const id = await addUser(t.db, username, 'staff', site);
    await t.db.query('UPDATE invex.users SET full_name = $2 WHERE id = $1', [id, full_name]);
    await setPin(t, id, '2468');
    return id;
  };
  const listed = async () => (await t.call(ipad.token, 'GET', '/sync/snapshot')).body.people.filter((p) => /ren/i.test(p.full_name));
  const first = await named('rene.a', 'Ren\u00e9 Cruz');
  await named('rene.c', 'Ren\u00e9 Cruz', ids.storeB); // is not on this list
  assert.deepEqual(await listed(), [{ id: first, full_name: 'Ren\u00e9 Cruz' }]);
  const second = await named('rene.b', ' rene\u0301  cruz ');
  assert.deepEqual((await listed()).sort((a, b) => a.id - b.id),
    [{ id: first, full_name: 'Ren\u00e9 Cruz', username: 'rene.a' }, { id: second, full_name: ' rene\u0301  cruz ', username: 'rene.b' }]);
  await t.db.query('UPDATE invex.users SET pin_hash = NULL WHERE id = ANY($1)', [[first, second]]);
});

// ---- whose record it is

test('the right PIN: the record is that person\'s, on that device, in the order, the audit trail and the activity log', async () => {
  const r = await save('ana');
  assert.equal(r.status, 'saved', JSON.stringify(r));
  assert.deepEqual(await orderOf(r.record.id), { user_id: people.ana, device_id: ipad.id });
  assert.deepEqual(await one(`SELECT changed_by, device_id FROM invex.audit_logs WHERE table_name = 'orders' AND record_id = $1`, [r.record.id]),
    { changed_by: people.ana, device_id: ipad.id });
  await new Promise((resolve) => setTimeout(resolve, 50)); // the activity log is written after the answer
  assert.deepEqual(await one(`SELECT user_id, device_id FROM invex.activity_logs WHERE entity_type = 'orders' AND entity_id = $1`, [r.record.id]),
    { user_id: people.ana, device_id: ipad.id });
  // Sent again without a PIN, or with a wrong one: the first answer, and no try is counted.
  const [again] = await send([{ ...r.sent, who: await ipad.sign(r.sent, people.ana, '1112') }]);
  assert.deepEqual([again.status, again.duplicate, again.record.id], ['saved', true, r.record.id]);
  assert.equal(await failed('ana'), 0);
  assert.equal(await stock(ids.gadget), 99);
});

test('a record without an answer: the device it was made on hears what became of it, whoever made it; nobody else does', async () => {
  const ask = async (key, token = ipad.token) => (await t.call(token, 'POST', '/sync/settle', { id: key })).body;
  const other = await shareDevice(t, { name: 'Another iPad' });
  const r = await save('ana');
  const { sent, ...first } = r;
  assert.deepEqual(await ask(r.id), { success: true, saved: true, record: first });
  for (const token of [other.token, admin, await signIn(t.db, people.ana)]) assert.deepEqual(await ask(r.id, token), { success: true, saved: false, record: null });
  assert.deepEqual(await ask(r.id), { success: true, saved: true, record: first });

  const late = record();
  assert.equal((await ask(late.id)).saved, false);
  late.who = await ipad.sign(late, people.ben, PIN.ben);
  const [refused] = await send([late]);
  assert.deepEqual([refused.status, refused.code], ['refused', 'ID_TAKEN']);
  assert.equal(await stock(ids.gadget), 99);
});

test('online, a record without a confirmed person is refused and nothing is saved', async () => {
  const n = (await one('SELECT count(*)::int AS n FROM invex.orders')).n;
  const sendAs = async (make, code) => {
    const rec = record();
    rec.who = await make(rec);
    const [r] = await send([rec]);
    assert.deepEqual([r.status, r.code], ['refused', code], JSON.stringify(r));
    return r;
  };
  await sendAs(() => undefined, 'WHO_REQUIRED');
  await sendAs(() => null, 'WHO_REQUIRED');
  await sendAs(() => 'ana', 'WHO_UNKNOWN');
  await sendAs((rec) => ipad.sign(rec, 999999, PIN.ana), 'WHO_UNKNOWN');
  await sendAs((rec) => ipad.sign(rec, people.far, PIN.far), 'WHO_UNKNOWN'); // works at another site
  await sendAs((rec) => ipad.sign(rec, ids.user, '4821'), 'WHO_UNKNOWN'); // moves no stock
  await sendAs((rec) => ipad.sign({ ...rec, id: randomUUID() }, people.ana, PIN.ana), 'PIN_UNREADABLE'); // made for another record
  await sendAs(async (rec) => ({ ...(await ipad.sign(rec, people.ben, PIN.ben)), user_id: people.ana }), 'PIN_UNREADABLE');
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [people.ben]);
  await sendAs((rec) => ipad.sign(rec, people.ben, PIN.ben), 'WHO_UNKNOWN');
  assert.deepEqual([await failed('ana'), await failed('ben')], [0, 0], 'none of these is a guess');
  assert.equal((await sendAs((rec) => ipad.sign(rec, people.ana, PIN.ben), 'PIN_WRONG')).tries_left, 4);
  assert.equal((await one('SELECT count(*)::int AS n FROM invex.orders')).n, n);
  assert.equal(await stock(ids.gadget), 100);
});

test('five wrong PINs in a row lock the person for 15 minutes, a right one starts the count again', async () => {
  const wrong = () => save('ana', '1112');
  for (const left of [4, 3, 2]) assert.equal((await wrong()).tries_left, left);
  assert.equal((await save('ana')).status, 'saved');
  for (const left of [4, 3, 2, 1]) assert.equal((await wrong()).tries_left, left);
  const locked = await wrong();
  assert.equal(locked.code, 'PIN_LOCKED');
  assert.ok(Math.abs(Date.parse(locked.until) - Date.now() - 15 * 60_000) < 5000, locked.until);
  const right = await save('ana');
  assert.deepEqual([right.status, right.code, right.until], ['refused', 'PIN_LOCKED', locked.until], 'also with the right PIN');
  assert.equal((await save('ben')).status, 'saved', 'only that person is locked');
  await t.db.query(`UPDATE invex.users SET pin_locked_until = now() - INTERVAL '1 second' WHERE id = $1`, [people.ana]);
  assert.equal((await wrong()).tries_left, 4, 'the count starts again after the lock');
  assert.equal((await save('ana')).status, 'saved');
  assert.deepEqual(await one('SELECT pin_failed, pin_locked_until FROM invex.users WHERE id = $1', [people.ana]), { pin_failed: 0, pin_locked_until: null });
});

test('every wrong PIN is in the activity log: whose, and on which device', async () => {
  const logged = () => rows(`SELECT user_id, device_id, entity_type, entity_id, location_id, details FROM invex.activity_logs WHERE action = 'PIN_WRONG' ORDER BY id`);
  const before = (await logged()).length;
  await save('ana');
  assert.equal((await logged()).length, before);
  await save('ana', '1112');
  await save('ben', '1113', { live: false });
  const what = (name) => ({ user_id: null, device_id: ipad.id, entity_type: 'users', entity_id: people[name], location_id: ids.storeA, details: JSON.stringify({ full_name: name, device: 'Front desk' }) });
  assert.deepEqual((await logged()).slice(before), [what('ana'), what('ben')]);
  const { data } = (await t.call(admin, 'GET', '/activity-logs?action=PIN_WRONG')).body;
  assert.deepEqual([data[0].device_name, data[0].full_name], ['Front desk', null]);
});

test('ten wrong PINs for one person within 24 hours: the admins of that site hear it, once a day', async () => {
  const cy = await addUser(t.db, 'cy', 'staff', ids.storeA);
  await setPin(t, cy, '6093');
  const socket = await t.openSocket(admin);
  const other = await t.openSocket(await signIn(t.db, people.ben));
  const bell = async (token = admin) => (await t.call(token, 'GET', '/notifications')).body.data.filter((n) => n.type === 'WRONG_PINS' && n.title.endsWith(' cy'));
  const type = async (pin) => { const rec = record(); return (await send([{ ...rec, who: await ipad.sign(rec, cy, pin) }]))[0]; };
  const wrong = async (n) => { for (let i = 0; i < n; i += 1) { assert.equal((await type('1112')).code, 'PIN_WRONG'); if (i % 3 === 2) assert.equal((await type('6093')).status, 'saved'); } };
  await wrong(9);
  assert.deepEqual(await bell(), []);
  await wrong(1);
  const [alert, ...more] = await bell();
  assert.deepEqual([more.length, alert.location_id, alert.link, alert.title], [0, ids.storeA, '/users', 'Wrong PINs for cy']);
  assert.match(alert.body, /^10 in 24 hours, the last one on Front desk at Store A\./);
  assert.doesNotMatch(JSON.stringify(alert), /1112|6093/);
  assert.equal((await bell(await signIn(t.db, ids.user))).length, 1);
  assert.deepEqual([await bell(await signIn(t.db, people.ben)), (await t.call(await signIn(t.db, people.ben), 'POST', '/notifications/read-all')).status], [[], 200]);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  const heard = (s) => s.messages.filter((m) => m.type === 'notification:new' && m.data[0].type === 'WRONG_PINS' && m.data[0].title.endsWith(' cy')).length;
  assert.deepEqual([heard(socket), heard(other)], [1, 0]);

  // It stays while the stock is looked at, is read once, and comes again only a day later.
  assert.equal((await t.call(await signIn(t.db, ids.user), 'POST', '/notifications/scan')).status, 200);
  assert.equal((await bell()).length, 1);
  await t.call(admin, 'POST', `/notifications/${alert.id}/read`);
  await type('6093');
  await wrong(3);
  assert.deepEqual(await bell(), []);
  await t.db.query(`UPDATE invex.notifications SET created_at = created_at - INTERVAL '25 hours' WHERE id = $1`, [alert.id]);
  await wrong(1);
  assert.match((await bell())[0].body, /^14 in/);
  await t.db.query(`UPDATE invex.notifications SET created_at = created_at - INTERVAL '25 hours' WHERE id = $1`, [alert.id]);
  await t.call(admin, 'POST', `/notifications/${alert.id}/read`);
  await t.db.query(`UPDATE invex.activity_logs SET created_at = created_at - INTERVAL '25 hours' WHERE action = 'PIN_WRONG'`);
  await type('6093');
  await wrong(4);
  assert.deepEqual(await bell(), [], 'older ones do not count');
});

test('a PIN changed after a record was made: the record is not a try, and an admin looks at it', async () => {
  const dan = await addUser(t.db, 'dan', 'staff', ids.storeA);
  await setPin(t, dan, '6093');
  const wait = [];
  const before = new Date(Date.now() - 60_000).toISOString();
  for (let i = 0; i < 6; i += 1) { const rec = record({ live: false, made_at: before }); wait.push({ ...rec, who: await ipad.sign(rec, dan, i % 2 ? '6093' : '1112') }); }
  await setPin(t, dan, '7185');
  const answers = await send(wait);
  assert.ok(answers.every((r) => r.status === 'review' && r.reviews.join() === 'person'), JSON.stringify(answers));
  assert.deepEqual((await reviewsOf(wait[0].id))[0].details, { picked: dan, picked_name: 'dan', why: 'changed', ...ONE });
  assert.deepEqual(await one('SELECT pin_failed, pin_locked_until FROM invex.users WHERE id = $1', [dan]), { pin_failed: 0, pin_locked_until: null });
  // The new PIN says no more about it than the old one, so nobody can try PINs this way.
  const old = record({ live: false, made_at: before });
  assert.equal((await send([{ ...old, who: await ipad.sign(old, dan, '7185') }]))[0].status, 'review');
  const rec = record({ live: false });
  assert.equal((await send([{ ...rec, who: await ipad.sign(rec, dan, '7185') }]))[0].status, 'saved');
  const guess = record({ live: false });
  await send([{ ...guess, who: await ipad.sign(guess, dan, '6093') }]);
  assert.equal((await one('SELECT pin_failed AS n FROM invex.users WHERE id = $1', [dan])).n, 1);
});

test('guesses sent at the same moment cannot slip past the lock', async () => {
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => save('ana', String(2000 + i))));
  const codes = results.map((r) => r.code);
  assert.equal(codes.filter((c) => c === 'PIN_WRONG').length, 4);
  assert.equal(codes.filter((c) => c === 'PIN_LOCKED').length, 21);
  assert.deepEqual(results.filter((r) => r.tries_left).map((r) => r.tries_left).sort(), [1, 2, 3, 4]);
  // And right ones sent at the same moment never lock anybody out.
  assert.deepEqual([...new Set((await Promise.all(Array.from({ length: 12 }, () => save('ben')))).map((r) => r.status))], ['saved']);
});

test('made offline: never lost, saved as made by the device and shown to an admin', async () => {
  const cases = [
    ['missing', () => undefined, null], ['unknown', (rec) => ipad.sign(rec, people.far, PIN.far), null], ['wrong', (rec) => ipad.sign(rec, people.ana, '1112'), 'ana'],
    ['unreadable', (rec) => ipad.sign({ ...rec, id: 'something-else' }, people.ana, PIN.ana), 'ana'],
    ['locked', (rec) => ipad.sign(rec, people.ben, PIN.ben), 'ben'],
  ];
  await t.db.query(`UPDATE invex.users SET pin_failed = 5, pin_locked_until = now() + INTERVAL '9 minutes' WHERE id = $1`, [people.ben]);
  let gone = 0;
  for (const [why, make, name] of cases) {
    const rec = record({ live: false });
    rec.who = await make(rec);
    const [r] = await send([rec]);
    gone += 1;
    assert.deepEqual([r.status, r.reviews], ['review', ['person']], `${why}: ${JSON.stringify(r)}`);
    assert.deepEqual(await orderOf(r.record.id), { user_id: null, device_id: ipad.id }, why);
    const [review, ...more] = await reviewsOf(rec.id);
    assert.deepEqual([more.length, review.kind, review.user_id, review.device_id, review.details],
      [0, 'person', null, ipad.id, { picked: name && people[name], picked_name: name, why, ...ONE }]);
    const [again] = await send([rec]);
    assert.equal(again.duplicate, true);
  }
  assert.equal(await stock(ids.gadget), 100 - gone);
  assert.equal(await failed('ana'), 1, 'one wrong try, although it was sent twice');
  // The next offline ones count too, and lock.
  for (let i = 0; i < 4; i += 1) assert.equal((await save('ana', '1112', { live: false })).status, 'review');
  assert.equal((await save('ana')).code, 'PIN_LOCKED');
  // Disabled meanwhile: kept as well.
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [people.ana]);
  assert.deepEqual((await save('ana', PIN.ana, { live: false })).reviews, ['person']);
});

test('a review names who was picked only when they belong to the site of the device', async () => {
  const gone = await addUser(t.db, 'left-us', 'staff', ids.storeA);
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [gone]);
  for (const [userId, name] of [[people.far, null], [ids.user, null], [999999, null], [people.ben, 'ben'], [ids.admin, 'manager'], [gone, 'left-us']]) {
    const rec = record({ live: false });
    rec.who = await ipad.sign(rec, userId, '1112');
    await send([rec]);
    const left = record({ live: false, who: rec.who });
    assert.equal((await t.call(admin, 'POST', '/sync/handover', { from_device_id: ipad.id, records: [left] })).status, 200);
    for (const { id } of [rec, left]) {
      const [{ details }] = await reviewsOf(id);
      assert.deepEqual([details.picked, details.picked_name], [name && userId, name]);
    }
  }
});

test('made offline with the right PIN: that person\'s, without a review', async () => {
  const r = await save('ana', PIN.ana, { live: false });
  assert.equal(r.status, 'saved', JSON.stringify(r));
  assert.deepEqual(await orderOf(r.record.id), { user_id: people.ana, device_id: ipad.id });
});

test('a record that cannot be saved is held with who was picked, and an admin can still apply it', async () => {
  const gone = (await one(`INSERT INTO invex.products (name, sku, category_id, is_deleted, track_expiry) SELECT 'GONE', 'GONE', min(id), TRUE, FALSE FROM invex.categories RETURNING id`)).id;
  const r = await save('ana', '1112', { live: false, data: { reason: 'used', items: [{ product_id: gone, quantity: 2 }] } });
  assert.equal(r.status, 'held');
  const [held] = await reviewsOf(r.sent.id);
  assert.deepEqual([held.user_id, held.device_id, held.details.picked_name, held.details.why], [null, ipad.id, 'ana', 'wrong']);
  assert.equal('who' in held.details.record, false);
  await setStock(t.db, gone, ids.storeA, 5);
  await t.db.query('UPDATE invex.products SET is_deleted = FALSE WHERE id = $1', [gone]);
  const { id } = await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1', [r.sent.id]);
  const applied = await t.call(admin, 'POST', `/reviews/${id}/decide`, { action: 'apply' });
  assert.equal(applied.status, 200, applied.text);
  assert.deepEqual([applied.body.data.made_by, applied.body.data.device], [null, 'Front desk']);
  assert.deepEqual(await orderOf(applied.body.result.record.id), { user_id: null, device_id: ipad.id });
});

test('an admin on a shared device keeps their rights, at this site only', async () => {
  const away = await save('manager', PIN.manager, { location_id: ids.storeB });
  assert.deepEqual([away.status, away.code], ['refused', 'LOCATION_FORBIDDEN']);
  // Their own write-off needs no second look, a staff member's does.
  const damaged = { data: { reason: 'damaged', items: [{ product_id: ids.widget, quantity: 2 }] } };
  assert.equal((await save('manager', PIN.manager, damaged)).status, 'saved');
  assert.equal(await stock(ids.widget), 98);
  const waiting = await save('ana', PIN.ana, damaged);
  assert.equal(waiting.status, 'review');
  const { id } = await one(`SELECT id FROM invex.stock_reviews WHERE submission_id = $1`, [waiting.sent.id]);

  const decide = async (name, pin = PIN[name], about = `decide:${id}`, review = id) => t.call(ipad.token, 'POST', `/reviews/${review}/decide`,
    { action: 'approve', ...(name && { who: await ipad.who(people[name], about, pin, ['approve', null, null, null]) }) });
  assert.deepEqual((await decide(null)).body.code, 'WHO_REQUIRED');
  assert.deepEqual((await decide('manager', '1112')).body.tries_left, 4);
  assert.deepEqual((await decide('manager', PIN.manager, 'decide:1')).body.code, 'PIN_UNREADABLE');
  const staff = await decide('ana');
  assert.deepEqual([staff.status, staff.body.code], [403, 'NOT_ALLOWED']);
  const ok = await decide('manager');
  assert.equal(ok.status, 200, ok.text);
  assert.equal(await stock(ids.widget), 96);
  assert.deepEqual(await one(`SELECT decided_by, status FROM invex.stock_reviews WHERE id = $1`, [id]), { decided_by: ids.admin, status: 'approved' });
  assert.deepEqual(await one(`SELECT user_id, device_id FROM invex.stock_adjustments ORDER BY id DESC LIMIT 1`), { user_id: ids.admin, device_id: ipad.id });

  const elsewhere = (await one(`INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ('clock', $1, $2) RETURNING id`, [ids.storeB, people.far])).id;
  assert.equal((await decide('manager', PIN.manager, `decide:${elsewhere}`, elsewhere)).status, 404);
  const seen = (await t.call(ipad.token, 'GET', '/reviews')).body;
  assert.ok(seen.total > 0);
  assert.deepEqual([...new Set(seen.data.map((r) => r.location_id))], [ids.storeA]);
  const { waiting: count } = (await t.call(ipad.token, 'GET', '/reviews/count')).body.data;
  assert.equal(count, (await one(`SELECT count(*)::int AS n FROM invex.stock_reviews WHERE status = 'waiting' AND location_id = $1`, [ids.storeA])).n);
});

test('a pack size from a shared device needs a person too', async () => {
  const { id } = await one(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, 'BOX-1') RETURNING id`, [ids.widget]);
  const put = (body) => t.call(ipad.token, 'PUT', `/products/${ids.widget}/barcodes/${id}/pack-size`, body);
  assert.equal((await put({ pack_size: 10 })).body.code, 'WHO_REQUIRED');
  const once = randomUUID();
  const r = await put({ pack_size: 10, once, who: await ipad.who(people.ana, `pack:${id}`, PIN.ana, [ipad.id, 10, once]) });
  assert.deepEqual([r.status, r.body.data?.pack_size], [200, 10], r.text);
  assert.deepEqual(await one(`SELECT changed_by, device_id FROM invex.audit_logs WHERE table_name = 'product_barcodes' ORDER BY id DESC LIMIT 1`),
    { changed_by: people.ana, device_id: ipad.id });
});

test('a personal phone never sends a PIN', async () => {
  const ana = await signIn(t.db, people.ana);
  const rec = record();
  rec.who = await ipad.sign(rec, people.ben, PIN.ben);
  assert.deepEqual((await send([rec], ana)).map((r) => [r.status, r.code]), [['refused', 'WHO_NOT_ALLOWED']]);
  assert.deepEqual((await send([{ ...rec, live: false }], ana)).map((r) => [r.status, r.code]), [['held', 'WHO_NOT_ALLOWED']]);
  const { id } = await one(`INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ('clock', $1, $2) RETURNING id`, [ids.storeA, people.ana]);
  const r = await t.call(admin, 'POST', `/reviews/${id}/decide`, { action: 'checked', who: await ipad.who(ids.admin, `decide:${id}`, PIN.manager) });
  assert.deepEqual([r.status, r.body.code], [400, 'WHO_NOT_ALLOWED']);
});

test('no PIN and no envelope is written down anywhere, and none is printed', async () => {
  const printed = [];
  const real = {};
  for (const how of ['log', 'error', 'warn', 'info']) { real[how] = console[how]; console[how] = (...args) => printed.push(args.map(String).join(' ')); }
  const sent = [];
  try {
    for (const live of [true, false]) {
      sent.push((await save('ana', '3951', { live })).sent.who, (await save('ana', PIN.ana, { live })).sent.who);
      sent.push((await save('ana', '3951', { live, data: { reason: 'nonsense' } })).sent.who);
    }
    await t.call(await signIn(t.db, people.ben), 'PUT', '/auth/pin', { pin: '3951' });
    await setPin(t, people.ben, PIN.ben);
  } finally { Object.assign(console, real); }
  await new Promise((resolve) => setTimeout(resolve, 50));
  const secret = new RegExp(['3951', ...sent.flatMap((w) => [w.ct, w.epk, w.iv])].map((s) => s.replace(/[^\w]/g, '\\$&')).join('|'));
  const tables = await rows(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'invex' AND table_type = 'BASE TABLE'`);
  for (const { table_name } of tables) {
    // Keys, hashes and times hold digits by chance; a PIN in clear would stand in a text or in JSON.
    const text = JSON.stringify((await rows(`SELECT * FROM invex.${table_name}`)).map((row) => Object.entries(row)
      .filter(([k, v]) => v !== null && !/_at$|_until$|^key$|hash$|submission_id/.test(k) && typeof v !== 'number').map(([, v]) => v)));
    const found = secret.exec(text.replace(/"(id|submission_id|key|token_hash|request_hash)":"[^"]*"/g, '').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, ''));
    assert.equal(found, null, `${table_name}: ${found && text.slice(Math.max(0, found.index - 80), found.index + 40)}`);
  }
  assert.doesNotMatch(printed.join('\n'), secret);
  const hash = (await one('SELECT pin_hash FROM invex.users WHERE id = $1', [people.ana])).pin_hash;
  assert.match(hash, /^\$2[aby]\$1\d\$/);
  for (const url of ['/users', `/users/${people.ana}`, '/audit-logs?table_name=users&limit=100', '/activity-logs']) {
    assert.doesNotMatch((await t.call(admin, 'GET', url)).text, /pin_hash|\$2[aby]\$/, url);
  }
});

// ---- what a PIN was given for

test('a PIN counts only for the record as the person saw it', async () => {
  const seen = record({ live: false });
  const who = await ipad.sign(seen, people.ana, PIN.ana);
  const gadgets = (quantity) => ({ reason: 'used', items: [{ product_id: ids.gadget, quantity }] });
  const changes = [{ data: gadgets(50) }, { data: { ...gadgets(1), note: 'x' } }, { kind: 'stock_in' }, { location_id: ids.storeB }, { made_at: new Date(Date.now() - 60_000).toISOString() }];
  for (const change of changes) {
    const [live] = await send([{ ...seen, ...change, live: true, who }]);
    assert.deepEqual([live.status, live.code], ['refused', 'PIN_UNREADABLE'], JSON.stringify(change));
  }
  assert.equal(await failed('ana'), 0);
  const [changed] = await send([{ ...seen, data: gadgets(3), who }]);
  assert.deepEqual([changed.status, changed.reviews], ['review', ['person']]);
  assert.deepEqual(await orderOf(changed.record.id), { user_id: null, device_id: ipad.id });
  assert.equal((await reviewsOf(seen.id))[0].details.why, 'unreadable');
  // The same contents with the keys in another order are the same contents.
  const rec = record({ live: false, data: { reason: 'used', note: 'Café 😀 \ud83d', items: [{ product_id: ids.gadget, quantity: 1 }] } });
  rec.who = await ipad.sign(rec, people.ana, PIN.ana);
  const [r] = await send([{ ...rec, data: { items: [{ quantity: 1, product_id: ids.gadget }], note: rec.data.note, reason: 'used' } }]);
  assert.equal(r.status, 'saved', JSON.stringify(r));
});

test('a new device takes no PIN that is not sealed with its record, from the first one on', async () => {
  const pad = await shareDevice(t, { name: 'Room 4 iPad' });
  for (const [live, answer] of [[true, ['refused', 'PIN_OLD_APP']], [false, ['review', undefined]]]) {
    const rec = record({ live });
    const { body } = await t.call(pad.token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [{ ...rec, who: await pad.who(people.ana, rec.id, PIN.ana) }] });
    assert.deepEqual([body.results[0].status, body.results[0].code], answer);
    if (!live) assert.equal((await reviewsOf(rec.id))[0].details.why, 'old_app');
  }
});

test('a record that the app before 024 sealed still arrives; once the device has the new app, an admin looks at it', async () => {
  const old = await shareDevice(t, { name: 'Room 3 iPad' });
  await t.db.query('UPDATE invex.devices SET pin_contents_since = NULL WHERE id = $1', [old.id]); // it was there before 024
  const post = async (rec) => (await t.call(old.token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [rec] })).body.results[0];
  const before = async (extra) => { const rec = record(extra); return { ...rec, who: await old.who(people.ana, rec.id, PIN.ana) }; };
  for (const live of [false, true]) {
    const r = await post(await before({ live }));
    assert.equal(r.status, 'saved', JSON.stringify(r));
    assert.equal((await orderOf(r.record.id)).user_id, people.ana);
  }
  const fresh = record({ live: false });
  assert.equal((await post({ ...fresh, who: await old.sign(fresh, people.ben, PIN.ben) })).status, 'saved');
  // From now on.
  assert.deepEqual(await post(await before({ live: true })).then((r) => [r.status, r.code]), ['refused', 'PIN_OLD_APP']);
  const rec = await before({ live: false });
  const r = await post(rec);
  assert.deepEqual([r.status, r.reviews], ['review', ['person']]);
  assert.deepEqual((await reviewsOf(rec.id))[0].details, { picked: people.ana, picked_name: 'ana', why: 'old_app', ...ONE });
  assert.equal((await orderOf(r.record.id)).user_id, null);
  assert.equal(await failed('ana'), 0);
  assert.equal((await post(await before({ live: false }))).status, 'review');
  assert.equal((await save('ana')).status, 'saved', 'another device is not touched by it');
});

test('a PIN for a decision or an undo counts only for that decision, with its note, and never sealed the old way', async () => {
  const waiting = async () => {
    const { sent } = await save('ana', PIN.ana, { data: { reason: 'damaged', items: [{ product_id: ids.widget, quantity: 1 }] } });
    return (await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1', [sent.id])).id;
  };
  const id = await waiting();
  const decide = (body, who) => t.call(ipad.token, 'POST', `/reviews/${id}/decide`, { ...body, who });
  const who = await ipad.who(ids.admin, `decide:${id}`, PIN.manager, ['refuse', 'Counted twice', null, null]);
  for (const body of [{ action: 'approve' }, { action: 'approve', note: 'Counted twice' }, { action: 'refuse' }, { action: 'refuse', note: 'x' }]) {
    const r = await decide(body, who);
    assert.deepEqual([r.status, r.body.code], [400, 'PIN_UNREADABLE'], JSON.stringify(body));
  }
  const early = await decide({ action: 'refuse', note: 'Counted twice' }, await ipad.who(ids.admin, `decide:${id}`, PIN.manager));
  assert.deepEqual([early.status, early.body.code], [409, 'PIN_OLD_APP']);
  assert.match(early.body.message, /open it again/);
  assert.equal((await decide({ action: 'refuse', note: 'Counted twice' }, who)).status, 200);

  const { record: { undo } } = await save('ana');
  const undoIt = (reason, sealed) => t.call(ipad.token, 'POST', `/records/${undo.kind}/${undo.id}/undo`, { reason, who: sealed });
  const about = `undo:${undo.kind}:${undo.id}`;
  const sealed = await ipad.who(people.ana, about, PIN.ana, ['Wrong box']);
  assert.equal((await undoIt('Something else', sealed)).body.code, 'PIN_UNREADABLE');
  assert.equal((await undoIt('Wrong box', await ipad.who(people.ana, about, PIN.ana))).body.code, 'PIN_OLD_APP');
  assert.equal((await undoIt('Wrong box', sealed)).status, 200);
});

test('a PIN for a decision counts for what somebody saw that it may be the same as', async () => {
  const { sent } = await save('ana', PIN.ana, { data: { reason: 'damaged', items: [{ product_id: ids.widget, quantity: 1 }] } });
  const { id } = await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1', [sent.id]);
  const decide = (body, who) => t.call(ipad.token, 'POST', `/reviews/${id}/decide`, { ...body, who });
  const seal = (...again) => ipad.who(ids.admin, `decide:${id}`, PIN.manager, ['approve', null, null, null, ...again]);
  assert.equal((await decide({ action: 'approve', again: ['order:1'] }, await seal())).body.code, 'PIN_UNREADABLE');
  assert.equal((await decide({ action: 'approve' }, await seal(['order:1']))).body.code, 'PIN_UNREADABLE');
  assert.equal((await decide({ action: 'approve', again: ['order:1'] }, await seal(['order:1']))).status, 200);
});

test('a PIN for a decision counts for its number of pieces too', async () => {
  const { id: barcode_id } = await one(`INSERT INTO invex.product_barcodes (product_id, code, pack_size) VALUES ($1, 'BOX-3', 10) RETURNING id`, [ids.widget]);
  const { id } = await one(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, product_id, details) VALUES ('pack_size', $1, $2, $3, $4) RETURNING id`,
    [ids.storeA, people.ana, ids.widget, { barcode_id, pack_size: 10 }]);
  const decide = (body) => t.call(ipad.token, 'POST', `/reviews/${id}/decide`, body);
  const size = async () => (await one('SELECT pack_size FROM invex.product_barcodes WHERE id = $1', [barcode_id])).pack_size;
  const seal = (pack_size) => ipad.who(ids.admin, `decide:${id}`, PIN.manager, ['checked', null, null, pack_size]);
  for (const [seen, sent] of [[null, 1000], [20, 1000], [20, undefined]]) {
    const r = await decide({ action: 'checked', pack_size: sent, who: await seal(seen) });
    assert.deepEqual([r.status, r.body.code], [400, 'PIN_UNREADABLE'], `${seen} seen, ${sent} sent`);
  }
  assert.equal(await size(), 10);
  assert.equal((await one('SELECT status FROM invex.stock_reviews WHERE id = $1', [id])).status, 'waiting');
  const r = await decide({ action: 'checked', pack_size: 20, who: await seal(20) });
  assert.equal(r.status, 200, r.text);
  assert.equal(await size(), 20);
});

test('a PIN for a pack size counts for that number, on that device, once', async () => {
  const { id } = await one(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, 'BOX-2') RETURNING id`, [ids.widget]);
  const put = (body, token = ipad.token) => t.call(token, 'PUT', `/products/${ids.widget}/barcodes/${id}/pack-size`, body);
  const size = async () => (await one('SELECT pack_size FROM invex.product_barcodes WHERE id = $1', [id])).pack_size;
  const sealed = (n, once, device = ipad) => device.who(ids.admin, `pack:${id}`, PIN.manager, [device.id, n, once]);
  const once = randomUUID();
  const who = await sealed(10, once);
  assert.equal((await put({ pack_size: 99, once, who })).body.code, 'PIN_UNREADABLE');
  assert.equal((await put({ pack_size: 10, once: randomUUID(), who })).body.code, 'PIN_UNREADABLE');
  assert.equal((await put({ pack_size: 10, once, who })).status, 200);
  const next = randomUUID();
  assert.equal((await put({ pack_size: 12, once: next, who: await sealed(12, next) })).status, 200);
  const again = await put({ pack_size: 10, once, who });
  assert.deepEqual([again.status, again.body.duplicate, await size()], [200, true, 12]);
  const other = await shareDevice(t, { name: 'Room 4 iPad' });
  assert.equal((await put({ pack_size: 10, once, who }, other.token)).body.code, 'PIN_UNREADABLE');
  for (const bad of [undefined, null, 'short', 5]) {
    assert.deepEqual(await put({ pack_size: 5, once: bad, who: await sealed(5, bad ?? null) }).then((r) => [r.status, r.body.code]), [400, 'INVALID_REQUEST']);
  }
  assert.equal((await put({ pack_size: 5, who: await ipad.who(ids.admin, `pack:${id}`, PIN.manager) })).body.code, 'PIN_OLD_APP');
  assert.equal(await size(), 12);
  // Someone's own device sends neither.
  assert.equal((await put({ pack_size: 11 }, admin)).status, 200);
});

// ---- the end of a shared device

test('removing a device cuts it off at once; what it still held goes to an admin', async () => {
  const old = await shareDevice(t, { name: 'Old iPad' });
  const rec = record({ live: false });
  rec.who = await old.sign(rec, people.ana, PIN.ana);

  assert.equal((await t.call(await signIn(t.db, people.ana), 'DELETE', `/devices/${old.id}`)).status, 403);
  assert.equal((await t.call(admin, 'DELETE', `/devices/${old.id}`)).status, 200);
  assert.equal((await t.call(admin, 'DELETE', `/devices/${old.id}`)).status, 404);
  assert.equal((await t.call(admin, 'GET', '/devices')).body.data.some((d) => d.id === old.id), false);
  assert.equal((await t.call(old.token, 'GET', '/auth/me')).status, 401);
  const headers = { Cookie: old.cookie };
  assert.equal((await t.call(null, 'POST', '/auth/refresh', {}, headers)).body.code, 'SESSION_ENDED');

  const r = await t.call(null, 'POST', '/sync/handover', { device_time: new Date().toISOString(), records: [rec] }, headers);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.results, [{ id: rec.id, status: 'held' }]);
  const [held] = await reviewsOf(rec.id);
  assert.deepEqual([held.kind, held.user_id, held.device_id, held.details.picked_name], ['held', null, old.id, 'ana']);
  assert.equal('who' in held.details.record, false);
  assert.equal(await stock(ids.gadget), 100);

  // Applied, it keeps who was picked, as not confirmed.
  const apply = async (id, action = 'apply') => {
    const review = await one(`SELECT id FROM invex.stock_reviews WHERE submission_id = $1 AND status = 'waiting'`, [id]);
    const r = await t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action });
    assert.equal(r.status, 200, r.text);
    return r.body.result.record;
  };
  const seen = async (kind, id) => {
    const row = (await t.call(admin, 'GET', `/records?kind=${kind}&limit=200`)).body.data.find((r) => r.id === String(id));
    return [row.by, row.device, row.picked_by, row.sent_by];
  };
  assert.deepEqual(await seen('stock_out', (await apply(rec.id)).id), [null, 'Old iPad', 'ana', null]);

  // The cookie is gone too, and someone else is signed in now: they are named as well, in every kind of record.
  const left = record({ live: false });
  left.who = await old.sign(left, people.ana, PIN.ana);
  const damaged = record({ live: false, data: { reason: 'damaged', items: [{ product_id: ids.widget, quantity: 1 }] } });
  const later = await t.call(admin, 'POST', '/sync/handover', { from_device_id: old.id, device_time: new Date().toISOString(), records: [left, damaged] });
  assert.equal(later.status, 200, later.text);
  assert.equal((await reviewsOf(left.id))[0].device_id, old.id);
  assert.deepEqual(await seen('stock_out', (await apply(left.id)).id), [null, 'Old iPad', 'ana', 'manager']);
  await apply(damaged.id);
  assert.deepEqual(await seen('write_off', damaged.id), [null, 'Old iPad', null, 'manager']);
  const own = record({ live: false });
  await t.call(admin, 'POST', '/sync/handover', { from_user_id: people.ben, device_time: new Date().toISOString(), records: [own] });
  assert.deepEqual(await seen('stock_out', (await apply(own.id)).id), ['ben', null, null, 'manager']);
  // Applied in two parts, both name them.
  const unknown = 900_001;
  const parts = { ...record({ live: false, data: { items: [{ product_id: ids.widget, quantity: 1, expiry: '2030-01-31' }, { product_id: unknown, quantity: 1 }] } }), kind: 'stock_in' };
  parts.who = await old.sign(parts, people.ana, PIN.ana);
  await t.call(admin, 'POST', '/sync/handover', { from_device_id: old.id, device_time: new Date().toISOString(), records: [parts] });
  assert.deepEqual(await seen('stock_in', (await apply(parts.id)).id), [null, 'Old iPad', 'ana', 'manager']);
  await t.db.query(`INSERT INTO invex.products (id, name, sku, category_id, unit_price) VALUES ($1, 'LATE', 'LATE', (SELECT min(id) FROM invex.categories), 1)`, [unknown]);
  assert.deepEqual(await seen('stock_in', (await apply(parts.id)).id), [null, 'Old iPad', 'ana', 'manager']);
  // A confirmed one, and one that was saved at once without a confirmed person.
  assert.deepEqual(await seen('stock_out', (await save('ana')).record.id), ['ana', 'Front desk', null, null]);
  assert.deepEqual(await seen('stock_out', (await save('ben', '1112', { live: false })).record.id), [null, 'Front desk', 'ben', null]);
  // A shared iPad that Invex does not know: an admin hands in what it kept, under the name it had.
  const gone = record({ live: false, made_as: 'Ana on iPad 1' });
  const send = (token) => t.call(token, 'POST', '/sync/handover', { from_device_id: 999999, device_time: new Date().toISOString(), records: [gone] });
  assert.equal((await send(await signIn(t.db, people.ana))).status, 400);
  assert.deepEqual((await send(admin)).body.results, [{ id: gone.id, status: 'held' }]);
  assert.deepEqual(await seen('stock_out', (await apply(gone.id)).id), ['Ana on iPad 1 (not confirmed)', null, null, 'manager']);
});
