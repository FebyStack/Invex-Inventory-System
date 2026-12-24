// A backup is put back while devices still hold records that were made after it. Every one of them reaches the product and the
// transfer it was made for, or waits for an admin with words; none lands on something new. The restored copy gets a server of its
// own. Needs pg_dump and pg_restore on the path. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');
const { DB, signIn, addUser } = require('./setup');
const { kit, PIN } = require('./transferKit');
const { shareDevice, setPin } = require('./pins');
const { openBrowser } = require('./browser');
const config = require('../../backend/src/config/env');
const backupService = require('../../backend/services/backupService');
const sessionModel = require('../../backend/models/sessionModel');

const root = path.resolve(__dirname, '../..');
const COPY = `${DB.database}_copy`;
const KEY = randomBytes(32).toString('hex');
const pg = (cmd, ...args) => execFileSync(cmd, ['-h', DB.host, '-p', String(DB.port), '-U', DB.user, ...args]);

let k; let dir; let copy; let child; let port; let script;
const there = {}; // what was made after the backup
const waiting = {};
const read = async (sql, params) => (await copy.query(sql, params)).rows;
const call = async (token, method, url, body, headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}/api${url}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
/** `typed`: what somebody types in a terminal; without it there is none. */
const restore = (database, typed) => spawnSync(process.execPath, [...(typed ? ['--import', 'data:text/javascript,process.stdin.isTTY=true'] : []), path.join(root, 'scripts/restore-backup.js'), path.join(dir, fs.readdirSync(dir)[0]), database, '--yes'], {
  cwd: root, encoding: 'utf8', timeout: 60_000, input: typed ?? '', env: { ...process.env, BACKUP_KEY: KEY } });
const record = (kind, location_id, data) => ({ id: randomUUID(), v: 1, kind, location_id, made_at: new Date().toISOString(), live: false, data });
const send = async (token, ...records) => {
  const r = await call(token, 'POST', '/sync', { device_time: new Date().toISOString(), records });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.results;
};
const numbers = async (db) => Object.fromEntries((await db.query(`SELECT sequencename AS name, last_value::float8 AS n FROM pg_sequences WHERE schemaname = 'invex'`)).rows.map((s) => [s.name, s.n]));
const stock = async (product, site) => (await read('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [product, site]))[0]?.quantity ?? 0;
/** Signs in for good, as a browser does: with a cookie. */
const browser = async (id) => { const { token } = await sessionModel.create({ userId: id }, 'test'); return `invex_session=${token}`; };
const refresh = (cookie) => call(null, 'POST', '/auth/refresh', {}, { Cookie: cookie });

before(async () => {
  k = await kit();
  const { t, db, ids, people } = k;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invex-restore-'));
  config.backup = { hour: 2, dir, key: KEY, keepDays: 30 };
  there.known = await k.product({ L1: [50, '2027-12-31'] });
  there.sent = k.saved(await k.send([[there.known, 6]])).id;
  await setPin(t, people.a, PIN);
  there.ipad = await shareDevice(t, { name: 'Front desk' });
  there.lost = await shareDevice(t, { name: 'Lost iPad' });
  there.app = openBrowser('homeScreen', { toString: () => port ?? t.port }, there.ipad.cookie);
  there.page = await there.app.load();
  there.ana = await browser(people.a);
  there.ben = await browser(people.a2);
  await db.query(`UPDATE invex.products SET sku = 'P-5000000' WHERE id = $1`, [ids.empty]);
  // The backup is two hours old when it is put back.
  await db.query(`ALTER TABLE invex.backup_runs ALTER started_at SET DEFAULT now() - interval '2 hours'`);
  there.backedUp = await numbers(db);
  await (await backupService.now(ids.user)).done;

  // After the backup: a product, a transfer, an account with a session, a record; and somebody loses their access.
  there.product = await k.product({ X1: [20, '2027-12-31'] });
  there.transfer = k.saved(await k.send([[there.known, 5]])).id;
  k.saved(await k.sync('stock_out', { reason: 'used', items: [{ product_id: there.known, quantity: 1 }] }, { by: 'a', site: ids.storeA }));
  there.reference = (await k.rows('SELECT reference_no FROM invex.orders'))[0].reference_no;
  assert.equal((await t.call(k.token.admin, 'DELETE', `/devices/${there.lost.id}`)).status, 200);
  // The iPad at the front desk has no connection: two records wait on it.
  there.app.net.down = true;
  await there.page.sync.syncNow(); // it notices
  for (const quantity of [1, 2]) {
    await there.page.sync.saveRecord('stock_out', ids.storeA, { reason: 'used', items: [{ product_id: there.known, quantity }] },
      { title: 'Stock out', lines: [] }, AbortSignal.abort(), { user_id: people.a, pin: PIN });
  }
  there.dan = await addUser(db, 'dan', 'staff', ids.storeA);
  there.danCookie = await browser(there.dan);
  there.danToken = await signIn(db, there.dan);
  await db.query(`UPDATE invex.products SET sku = 'P-5000001' WHERE id = $1`, [there.product]);
  there.numbers = await numbers(db);

  const out = (product_id, quantity) => record('stock_out', ids.storeA, { reason: 'used', items: [{ product_id, quantity }] });
  const receive = (transfer_id, quantity) => record('transfer_receive', ids.storeB, { transfer_id, items: [{ product_id: there.known, quantity }] });
  Object.assign(waiting, {
    lostProduct: out(there.product, 4), known: out(there.known, 8), lostTransfer: receive(there.transfer, 5), known2: receive(there.sent, 6), dan: out(there.known, 3), stolen: out(there.known, 9) });
  waiting.stolen.who = await there.lost.sign(waiting.stolen, people.a, PIN);

  pg('dropdb', '--if-exists', '--force', COPY);
  pg('createdb', COPY);
  script = restore(COPY);
  assert.equal(script.status, 0, script.stderr);
  copy = new Client({ ...DB, database: COPY });
  await copy.connect();
  there.first = await numbers(copy);
  child = spawn(process.execPath, ['-e', `const s = require('./backend/src/app').listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port))`], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, DB_NAME: COPY } });
  port = await new Promise((resolve, reject) => {
    child.stdout.on('data', (text) => { const at = /PORT (\d+)/.exec(text); if (at) resolve(at[1]); });
    child.on('exit', () => reject(new Error('the server of the copy did not start')));
  });
});
after(async () => {
  child?.kill();
  await copy?.end();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  pg('dropdb', '--if-exists', '--force', COPY);
  await k?.t.stop();
});

test('a restore signs everybody out, and an old token never becomes another person', async () => {
  const old = { ana: k.token.a, admin: k.token.admin, dan: there.danToken };
  const refused = async (when) => {
    for (const [who, token] of Object.entries(old)) assert.equal((await call(token, 'GET', '/auth/me')).status, 401, `${who} ${when}`);
    for (const who of ['ana', 'ben', 'danCookie']) assert.equal((await refresh(there[who])).status, 401, `${who} ${when}`);
  };
  await refused('at once');
  for (let i = 0; i < 40; i += 1) await signIn(copy, k.ids.admin);
  await refused('after others signed in');
});

test('no shared iPad reads or sends anything before an admin confirmed it, one that was removed after the backup neither', async () => {
  const saved = () => read('SELECT (SELECT count(*)::int FROM invex.orders) AS orders, (SELECT count(*)::int FROM invex.stock_reviews) AS reviews, (SELECT count(*)::int FROM invex.submissions) AS submissions');
  const before = await saved();
  for (const { token, cookie } of [there.lost, there.ipad]) {
    for (const url of ['/auth/me', '/sync/snapshot', '/records', '/restock', '/transfers']) assert.equal((await call(token, 'GET', url)).status, 401, url);
    assert.equal((await call(token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [waiting.stolen] })).status, 401);
    // Not "removed" and not "expired": an app that hears that clears the iPad.
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });
    const body = await res.json();
    assert.deepEqual([res.status, body.code, 'token' in body, res.headers.get('set-cookie')], [403, 'DEVICE_UNCONFIRMED', false, null]);
    assert.match(body.message, /confirm this iPad .*Shared iPads/);
    const over = await call(null, 'POST', '/sync/handover', { device_time: new Date().toISOString(), records: [waiting.stolen] }, { Cookie: cookie });
    assert.deepEqual([over.status, over.body.code], [403, 'DEVICE_UNCONFIRMED']);
    // It stays the iPad: nobody signs in over it, or out.
    for (const url of ['/auth/login', '/auth/logout']) {
      const r = await call(null, 'POST', url, { username: 'staff-a', password: 'x' }, { Cookie: cookie });
      assert.equal(r.body.code, 'SHARED_DEVICE', url);
    }
  }
  assert.deepEqual(await saved(), before);
});

test('an iPad that is not confirmed keeps its records and says why; confirmed, it sends each once', async () => {
  const { app, page: { sync } } = there;
  const waits = () => sync.getSync().waiting.map((e) => e.record.data.items[0].quantity);
  const said = /An admin has to confirm this iPad .*stays on it/;
  app.net.down = false;
  await sync.syncNow();
  assert.deepEqual([waits(), said.test(sync.getSync().error)], [[1, 2], true], sync.getSync().error);
  // Opened again it is still the iPad.
  const { sync: again, session } = await app.load();
  assert.deepEqual([again.getSync().waiting.length, again.getSync().phase, session.isShared(), said.test(again.getSync().error)], [2, 'ready', true, true], again.getSync().error);

  const admin = await signIn(copy, k.ids.admin);
  const list = async () => (await call(admin, 'GET', '/devices')).body.data.map((d) => [d.name, d.unconfirmed]);
  assert.deepEqual(await list(), [['Front desk', true], ['Lost iPad', true]]);
  assert.equal((await call(await signIn(copy, k.people.a), 'POST', `/devices/${there.ipad.id}/confirm`)).status, 403);
  assert.equal((await call(admin, 'POST', `/devices/${there.ipad.id}/confirm`)).status, 200);
  assert.equal((await call(admin, 'POST', `/devices/${there.ipad.id}/confirm`)).status, 404);
  assert.deepEqual(await list(), [['Front desk', false], ['Lost iPad', true]]);

  const before = await stock(there.known, k.ids.storeA);
  await again.syncNow();
  await again.syncNow();
  assert.deepEqual([again.getSync().waiting, again.getSync().error, before - await stock(there.known, k.ids.storeA)], [[], '', 3]);
  assert.deepEqual(await read(`SELECT i.quantity, o.user_id FROM invex.orders o JOIN invex.order_items i ON i.order_id = o.id WHERE o.device_id = $1 ORDER BY 1`, [there.ipad.id]),
    [{ quantity: 1, user_id: k.people.a }, { quantity: 2, user_id: k.people.a }]);

  // Removed, the other one hears that, and hands over what it has: an admin looks at it.
  assert.equal((await call(admin, 'DELETE', `/devices/${there.lost.id}`)).status, 200);
  assert.equal((await call(admin, 'POST', `/devices/${there.lost.id}/confirm`)).status, 404);
  assert.equal((await refresh(there.lost.cookie)).body.code, 'SESSION_ENDED');
});

test('no number that was given out after the backup is given out again', async () => {
  const now = await numbers(copy);
  for (const [name, n] of Object.entries(there.numbers)) assert.ok(now[name] > (n ?? 0) + 100_000, `${name}: ${n}, now ${now[name]}`);
  // Further with every second: the same file put back once more goes on above what the first copy gave out.
  for (const [name, n] of Object.entries(there.backedUp)) assert.ok(now[name] >= (n ?? 0) + 1_000_000 + 10 * 7200, `${name}: ${n}, now ${now[name]}`);
  const code = (await call(await signIn(copy, k.ids.admin), 'GET', '/products/next-sku')).body;
  assert.match(JSON.stringify(code), /"P-60\d{5}"/);
});

test('what waits on devices reaches what it was made for, or an admin, and never something new', async () => {
  const { ids, people } = k;
  // New things, which would have had the numbers of the lost ones.
  const { rows: [{ id: other }] } = await copy.query(`INSERT INTO invex.products (name, sku, category_id, track_expiry) SELECT 'OTHER', 'OTHER', min(id), FALSE FROM invex.categories RETURNING id`);
  await copy.query('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 30)', [other, ids.storeA]);
  const fay = await addUser(copy, 'fay', 'staff', ids.storeA);
  const [a, b] = [await signIn(copy, people.a), await signIn(copy, people.b)];
  const [parcel] = await send(await signIn(copy, people.a2), { ...record('transfer_send', ids.storeA, { to_location_id: ids.storeB, items: [{ product_id: there.known, quantity: 7 }] }), live: true });
  assert.equal(parcel.status, 'saved');
  const before = await stock(there.known, ids.storeA);

  const [lost, known] = await send(a, waiting.lostProduct, waiting.known);
  assert.deepEqual([lost.status, lost.code, known.status], ['held', 'PRODUCT_NOT_FOUND', 'saved']);
  const [{ reference_no }] = await read('SELECT reference_no FROM invex.orders ORDER BY id DESC LIMIT 1');
  assert.match(reference_no, /^OUT-MOVE001-\d{7}$/);
  assert.notEqual(reference_no, there.reference);
  assert.deepEqual([await stock(other, ids.storeA), await stock(there.known, ids.storeA)], [30, before - 8]);

  const [gone, came] = await send(b, waiting.lostTransfer, waiting.known2);
  assert.deepEqual([gone.status, gone.code, came.status], ['held', 'TRANSFER_NOT_FOUND', 'saved']);
  assert.deepEqual(await read('SELECT id, status FROM invex.transfers ORDER BY id'), [{ id: there.sent, status: 'received' }, { id: parcel.record.id, status: 'in_transit' }]);
  assert.equal(await stock(there.known, ids.storeB), 6);

  // An account that is not in the backup: its records stay on the device, and nobody else gets them.
  const lostPerson = await call(a, 'POST', '/sync/handover', { device_time: new Date().toISOString(), from_user_id: there.dan, records: [waiting.dan] });
  assert.deepEqual([lostPerson.status, lostPerson.body.code], [400, 'INVALID_PERSON']);
  assert.deepEqual(await read('SELECT id FROM invex.stock_reviews WHERE user_id = $1 UNION ALL SELECT id FROM invex.orders WHERE user_id = $1', [fay]), []);
  assert.equal(await stock(there.known, ids.storeA), before - 8);

  const reviews = (await call(await signIn(copy, ids.admin), 'GET', '/reviews')).body.data.filter((r) => r.kind === 'held');
  assert.deepEqual(reviews.map((r) => [r.reason, Boolean(r.details.message)]).sort().slice(0, 2), [['product_not_found', true], ['transfer_not_found', true]]);
  assert.deepEqual(await read('SELECT * FROM invex.vw_batch_drift'), []);
});

test('the same file put back twice in a row never gives the same numbers, and in a terminal it asks which iPads stay', async () => {
  const again = `${COPY}2`;
  pg('dropdb', '--if-exists', '--force', again);
  pg('createdb', again);
  const db = new Client({ ...DB, database: again });
  try {
    const run = restore(again, '7\n2\n'); // the first is no iPad on the list
    assert.equal(run.status, 0, run.stderr);
    await db.connect();
    const second = await numbers(db);
    for (const [name, n] of Object.entries(there.first)) assert.ok(second[name] > n && second[name] < n + 100_000, `${name}: ${n}, then ${second[name]}`);
    assert.match(run.stdout, /1\. Front desk, Store A, set up \d{4}-\d\d-\d\d\n.*2\. Lost iPad, Store A/);
    const { rows } = await db.query(`SELECT d.name FROM invex.devices d JOIN invex.sessions s ON s.device_id = d.id WHERE s.ended_at IS NULL`);
    assert.deepEqual(rows, [{ name: 'Lost iPad' }], 'only the one that was chosen');
  } finally {
    await db.end();
    pg('dropdb', '--if-exists', '--force', again);
  }
});

test('the script says from when the data is and what to do again', () => {
  assert.match(script.stdout, /as it was on \d{4}-\d\d-\d\d at \d\d:\d\d \(Manila\)/);
  for (const words of [/everybody is signed out/i, /accounts .*disabled/i, /passwords or PINs/i, /iPad .*removed/i, /stays on the device/, /1\. Front desk, Store A/, /None .*confirmed/]) assert.match(script.stdout, words);
  // The iPads come last, when the stock that is gone from them as well is entered.
  const places = [/start Invex/, /are gone, also from the devices/, /disable them again/, /Confirm .*Shared iPads/, /To review/].map((words) => script.stdout.search(words));
  assert.ok(places.every((at, i) => at > (places[i - 1] ?? 0)), places.join());
});
