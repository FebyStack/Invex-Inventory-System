// The System page, what is kept about sign-ins and errors (and what is not), unlocking a PIN, the guide, and the names of actions.
// Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { addUser, signIn } = require('./setup');
const { start } = require('./api');
const { shareDevice, setPin } = require('./pins');
const { photos } = require('./photos');
const { findInDatabase } = require('./ai');
const { pool } = require('../../backend/src/config/db');
const config = require('../../backend/src/config/env');
const eventModel = require('../../backend/models/eventModel');
const systemModel = require('../../backend/models/systemModel');
const { describeError } = require('../../backend/src/utils/describeError');
const { nameOf, NAMES, TABLES } = require('../../backend/src/utils/actionNames');

// Earlier versions wrote these; their rows are still in the log.
const OLDER = ['UPDATE_ORDER', 'DELETE_ORDER', 'CREATE_TRANSFER_ORDER', 'REGISTER', 'DELETE_USER', 'SECURITY_VIOLATION', 'TRANSFER', 'DELETE_TRANSFER', 'CREATE_REASON_CODE', 'DELETE_REASON_CODE',
  'DELETE_ADJUSTMENT', 'ADJUST_STOCK_BATCH', 'IMPORT_STOCK', 'EXPORT_PRODUCTS', 'STOCK_ADJUSTMENT'];

let t; let ids; let boss; let admin; let ana; let staff;
const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const health = async () => { const r = await t.call(boss, 'GET', '/system/health'); assert.equal(r.status, 200, r.text); return r.body.data; };
const login = (username, password) => t.call(null, 'POST', '/auth/login', { username, password });
/** Waits until `read` gives something: these rows are written without anybody waiting for them. */
const until = async (read) => { for (let i = 0; i < 100; i += 1) { const value = await read(); if (value) return value; await new Promise((r) => { setTimeout(r, 10); }); } return assert.fail('it did not come'); };
const settle = () => new Promise((r) => { setTimeout(r, 60); });
/** Runs `work` and gives back what was printed meanwhile. */
async function printed(work) {
  const real = {}; const lines = [];
  for (const how of ['log', 'error', 'warn', 'info']) { real[how] = console[how]; console[how] = (...a) => lines.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')); }
  try { await work(); await settle(); } finally { Object.assign(console, real); }
  return lines.join('\n');
}
/** Every query fails with what `make` gives, except the ones that write an event down. */
async function broken(make, work) {
  const { query, connect } = pool;
  pool.query = function fail(sql, ...rest) { return /server_errors|security_events|invex\.sessions/.test(sql?.text ?? sql) ? query.call(this, sql, ...rest) : Promise.reject(make()); };
  pool.connect = (done) => (done ? connect.call(pool, done) : Promise.reject(make())); // pool.query() itself calls it with `done`
  try { return await work(); } finally { Object.assign(pool, { query, connect }); }
}

before(async () => {
  t = await start();
  ({ ids } = t);
  boss = await signIn(t.db, ids.user);
  admin = await signIn(t.db, ids.admin);
  ana = await addUser(t.db, 'ana', 'staff', ids.storeA);
  staff = await signIn(t.db, ana);
});
after(() => t.stop());
afterEach(async () => { await settle(); await t.db.query('DELETE FROM invex.security_events; DELETE FROM invex.server_errors; DELETE FROM invex.sign_in_tries'); });

// ---------------------------------------------------------------- sign-ins

test('wrong passwords are noted, for an account by name and otherwise only counted', async () => {
  assert.equal((await login('ana', 'not-her-password')).status, 401);
  assert.equal((await login('my-password-1', 'x')).status, 401);
  await until(async () => (await rows('SELECT 1 FROM invex.security_events')).length === 2);
  assert.deepEqual(await rows('SELECT type, user_id, username, device_id FROM invex.security_events ORDER BY user_id'), [
    { type: 'sign_in_failed', user_id: ana, username: 'ana', device_id: null },
    { type: 'sign_in_failed', user_id: null, username: null, device_id: null }]);
  const { sign_ins: block } = await health();
  assert.deepEqual([block.status, block.failed, block.unknown.count, block.people.length], ['ok', 2, 1, 1]);
  assert.deepEqual([block.people[0].username, block.people[0].location_name, block.people[0].sign_in_failed, block.people[0].pin_locked], ['ana', 'Store A', 1, 0]);
});

test('the right password on a disabled account is noted; a sign-in that works is not', async () => {
  const bcrypt = require('bcrypt');
  const id = await addUser(t.db, 'carl', 'staff', ids.storeA);
  await t.db.query('UPDATE invex.users SET password = $2 WHERE id = $1', [id, await bcrypt.hash('Correct-Horse-1', 4)]);
  assert.equal((await login('carl', 'Correct-Horse-1')).status, 200);
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [id]);
  assert.equal((await login('carl', 'Correct-Horse-1')).body.code, 'ACCOUNT_DISABLED');
  await until(async () => (await rows('SELECT 1 FROM invex.security_events')).length);
  await settle();
  assert.deepEqual(await rows('SELECT type, username FROM invex.security_events'), [{ type: 'account_disabled_try', username: 'carl' }]);
});

test('nobody can fill the database: so many alike an hour, so many a day, and old ones go', async () => {
  const count = async (where = 'TRUE') => (await rows(`SELECT count(*)::int AS n FROM invex.security_events WHERE ${where}`))[0].n;
  for (let i = 0; i < 25; i += 1) await eventModel.security('sign_in_failed', null);
  for (let i = 0; i < 25; i += 1) await eventModel.security('sign_in_failed', { id: ana, username: 'ana' });
  assert.deepEqual([await count('user_id IS NULL'), await count('user_id IS NOT NULL')], [10, 10]);
  await t.db.query(`UPDATE invex.security_events SET created_at = now() - INTERVAL '61 minutes'`);
  await eventModel.security('sign_in_failed', null);
  assert.equal(await count(), 21);
  await t.db.query(`INSERT INTO invex.security_events (type, created_at) SELECT 'sign_in_failed', now() - INTERVAL '2 hours' FROM generate_series(1, 979)`);
  await eventModel.security('pin_failed', { id: ana, username: 'ana' });
  assert.equal(await count(), 1000);
  await t.db.query(`UPDATE invex.security_events SET created_at = now() - INTERVAL '91 days'`);
  await eventModel.security('pin_failed', { id: ana, username: 'ana' });
  assert.equal(await count(), 1);
});

test('signing in answers the same when nothing can be noted, and never waits for it', async () => {
  await t.db.query('ALTER TABLE invex.security_events RENAME TO gone');
  try {
    const log = await printed(async () => {
      for (const name of ['ana', 'nobody-at-all']) {
        const r = await login(name, 'wrong');
        assert.deepEqual([r.status, r.body], [401, { success: false, code: 'INVALID_LOGIN', message: 'Wrong username or password.' }]);
      }
    });
    assert.match(log, /\[events\] not noted: PostgreSQL 42P01/);
  } finally { await t.db.query('ALTER TABLE invex.gone RENAME TO security_events'); }
  await t.db.query('BEGIN; LOCK TABLE invex.security_events');
  try { assert.equal((await login('ana', 'wrong')).status, 401); } finally { await t.db.query('ROLLBACK'); }
});

// ---------------------------------------------------------------- PINs

test('wrong PINs and the lock are noted with the device; the super admin sees it and an admin unlocks', async () => {
  await setPin(t, ana, '4821');
  const ipad = await shareDevice(t);
  const send = async (pin) => {
    const id = randomUUID();
    const record = { id, kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data: { reason: 'used', items: [{ product_id: ids.widget, quantity: 1 }] } };
    const r = await t.call(ipad.token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [{ ...record, who: await ipad.sign(record, ana, pin) }] });
    return r.body.results?.[0] ?? r.body;
  };
  for (let i = 0; i < 6; i += 1) await send('9999');
  await until(async () => (await rows('SELECT 1 FROM invex.security_events')).length === 5);
  assert.deepEqual(await rows('SELECT type, username, device_id, count(*)::int AS n FROM invex.security_events GROUP BY 1, 2, 3 ORDER BY 1'), [
    { type: 'pin_failed', username: 'ana', device_id: ipad.id, n: 4 }, { type: 'pin_locked', username: 'ana', device_id: ipad.id, n: 1 }]);
  let { sign_ins: block } = await health();
  assert.deepEqual([block.status, block.locked.map((l) => [l.user_id, l.username, l.location_name])], ['check', [[ana, 'ana', 'Store A']]]);
  assert.ok(Date.parse(block.locked[0].until) > Date.now());

  assert.equal((await t.call(staff, 'POST', `/users/${ana}/pin/unlock`)).status, 403);
  assert.equal((await t.call(admin, 'POST', `/users/${ids.user}/pin/unlock`)).status, 403, 'an admin does not manage the super admin');
  assert.equal((await t.call(admin, 'POST', '/users/999999/pin/unlock')).status, 404);
  const r = await t.call(admin, 'POST', `/users/${ana}/pin/unlock`);
  assert.deepEqual([r.status, r.body.data.id], [200, ana]);
  assert.equal(JSON.stringify(r.body).includes('pin_hash'), false);
  ({ sign_ins: block } = await health());
  assert.deepEqual(block.locked, []);
  assert.equal((await send('4821')).status, 'saved', 'the PIN is still the same');
  await until(async () => (await rows(`SELECT 1 FROM invex.activity_logs WHERE action = 'UNLOCK_PIN' AND user_id = $1 AND entity_id = $2`, [ids.admin, ana])).length);
});

// ---------------------------------------------------------------- server errors

test('nothing anybody typed gets into the tables or the log, whatever goes wrong', async () => {
  const typed = { password: 'Pass-7Qz-word', pin: '73914826', token: 'tok-Zx81-abcdef', note: 'note-Kj22-private', sql: 'param-Vv93', name: 'typed-Name-55' };
  const secrets = [...Object.values(typed), 'front-photo-Mark-9'];
  const pg = (code, message) => Object.assign(new Error(message), { severity: 'ERROR', code });
  const failures = [
    () => new Error(`could not use ${secrets.join(' ')}`),
    () => { try { return JSON.parse(typed.password); } catch (err) { return err; } },
    () => new TypeError(`first line\n    at ${typed.token} (/x/${typed.note}.js:1:1)`),
    () => pg('22P02', `invalid input syntax for type integer: "${typed.sql}"`),
    () => Object.assign(pg('XX000', 'cache lookup failed'), { detail: typed.note, where: typed.sql, query: typed.password }),
    () => Object.assign(new Error(`getaddrinfo ${typed.token}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: typed.token }),
    () => Object.assign(new Error('x'), { code: typed.token }),
  ];
  const box = photos('photo-Mark-9');
  const env = process.env.NODE_ENV;
  const log = await printed(async () => {
    for (const mode of ['test', 'development']) {
      process.env.NODE_ENV = mode;
      for (const make of failures) {
        await broken(make, async () => {
          const answers = [
            await login(typed.name, typed.password),
            await t.call(admin, 'GET', `/products?search=${typed.note}&token=${typed.token}`),
            await t.call(admin, 'PUT', `/products/${ids.widget}`, { name: typed.name, description: typed.note, photos: box }),
            await t.call(admin, 'GET', `/categories/${typed.token}?x=${typed.pin}`),
            await t.call(boss, 'PUT', `/users/${ana}/pin`, { pin: typed.pin, who: typed.sql }),
            await t.call(staff, 'POST', '/sync', { records: [{ id: typed.token, kind: 'stock_out', data: { note: typed.note } }] }),
          ];
          for (const a of answers) for (const secret of secrets) assert.equal(a.text.includes(secret), false, a.text);
        });
      }
    }
  });
  process.env.NODE_ENV = env;
  await t.raw(null, '/auth/login', `{"password":"${typed.password}"`);
  assert.ok((await rows('SELECT 1 FROM invex.server_errors')).length > 5);
  assert.match(log, /Error/);
  for (const secret of secrets) assert.equal(log.includes(secret), false, `the log has ${log.split('\n').find((line) => line.includes(secret))}`);
  assert.deepEqual(await findInDatabase(t.db, secrets), []);
});

test('an error in the server is kept with where it was, once for each until the limit, and shown', async () => {
  await t.db.query('ALTER TABLE invex.reason_codes RENAME TO gone');
  try {
    await printed(async () => { for (let i = 0; i < 14; i += 1) { assert.equal((await t.call(admin, 'GET', '/reason-codes?search=abc')).status, 500); await settle(); } }); // two at the same moment may pass the limit together
  } finally { await t.db.query('ALTER TABLE invex.gone RENAME TO reason_codes'); }
  const { errors } = await health();
  assert.deepEqual([errors.status, errors.count, errors.latest.length], ['check', 10, 10]);
  const { id, created_at, ...first } = errors.latest[0];
  assert.deepEqual(first, { method: 'GET', path: '/api/reason-codes', status: 500, message: 'PostgreSQL 42P01: relation "invex.reason_codes" does not exist', username: 'manager' });
  await t.db.query(`INSERT INTO invex.server_errors (method, path, status, message) SELECT 'GET', '/api/x', 500, 'E' || g FROM generate_series(1, 30) g`);
  const { errors: many } = await health();
  assert.deepEqual([many.count, many.latest.length], [40, 20]);
});

test('a record that could not be saved is an error too; a refusal, or an answer that a service is off, is not', async () => {
  await printed(() => broken(() => new Error('x'), async () => {
    const r = await t.call(staff, 'POST', '/sync', { device_time: new Date().toISOString(), records: [
      { id: randomUUID(), kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data: { reason: 'used', items: [{ product_id: ids.widget, quantity: 1 }] } }] });
    assert.ok(r.status >= 500, r.text);
  }));
  await until(async () => (await rows('SELECT 1 FROM invex.server_errors')).length);
  await t.db.query('DELETE FROM invex.server_errors');
  assert.equal((await t.call(admin, 'POST', '/push/test')).body.code, 'PUSH_OFF');
  assert.equal((await t.call(staff, 'POST', '/products', {})).status, 403);
  assert.equal((await t.call(admin, 'GET', '/products/999999')).status, 404);
  await settle();
  assert.deepEqual(await rows('SELECT path FROM invex.server_errors'), []);
});

test('a client that goes away while Invex looks who it is, is no error in the server', async () => {
  const { query } = pool;
  for (const body of ['', '{"records"', '{"records":[]}']) {
    let gone;
    const away = new Promise((resolve) => { gone = resolve; });
    let asked;
    const asks = new Promise((resolve) => { asked = resolve; });
    pool.query = async function wait(sql, ...rest) { if (/invex\.sessions/.test(sql?.text ?? sql)) { asked(); await away; } return query.call(this, sql, ...rest); };
    try {
      const socket = net.connect(t.port, '127.0.0.1');
      socket.write(`POST /api/sync HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${staff}\r\nContent-Type: application/json\r\nContent-Length: 14\r\n\r\n${body}`);
      await asks;
      socket.destroy();
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      await printed(async () => { gone(); await settle(); });
    } finally { pool.query = query; }
  }
  assert.deepEqual(await rows('SELECT path, status, message FROM invex.server_errors'), []);
});

test('describeError: the place in our own files, never the message', () => {
  assert.match(describeError(new TypeError('secret')), /^TypeError at database\/tests\/system\.test\.js:\d+:\d+$/);
  for (const odd of [undefined, null, 'secret', {}, { message: 'secret' }, Object.create(null)]) assert.doesNotMatch(describeError(odd), /secret/);
});

// ---------------------------------------------------------------- the cards

test('only the super admin sees it, and every card is there', async () => {
  for (const token of [staff, admin]) assert.equal((await t.call(token, 'GET', '/system/health')).body.code, 'NOT_ALLOWED');
  const data = await health();
  assert.deepEqual(Object.keys(data), ['checked_at', 'hourly', 'push', 'photo_reads', 'sign_ins', 'errors', 'database', 'waiting', 'app', 'backup', 'devices']);
  for (const [name, card] of Object.entries(data)) if (name !== 'checked_at') assert.ok(['ok', 'check'].includes(card.status), name);
});

test('a card that cannot be read says so, and the others are there', async () => {
  await t.db.query('ALTER TABLE invex.push_failures RENAME TO gone');
  try {
    const log = await printed(async () => {
      const data = await health();
      assert.deepEqual(data.push, { status: 'failed' });
      assert.equal(data.database.status, 'ok');
      assert.equal(Object.values(data).filter((card) => card.status === 'failed').length, 1);
    });
    assert.match(log, /\[system\] push: PostgreSQL 42P01/);
  } finally { await t.db.query('ALTER TABLE invex.gone RENAME TO push_failures'); }
});

test('the hourly check: hours in opening time without a run are missed, others are not', async () => {
  const siteOf = async () => (await health()).hourly.sites.find((s) => s.location_id === ids.storeA);
  await t.db.query(`UPDATE invex.locations SET open_time = '00:00', close_time = '23:59', created_at = now() - INTERVAL '3 days'`);
  const all = (await siteOf()).missed.length;
  assert.ok([23, 24].includes(all), `${all}`);
  assert.equal((await siteOf()).last_run, null);
  // Every hour but one, and one that was claimed long ago and never finished.
  await t.db.query(`INSERT INTO invex.restock_sends (location_id, hour, items, sent, failed, created_at)
    SELECT $1, h, 1, CASE WHEN h <> date_trunc('hour', now()) - INTERVAL '5 hours' THEN 1 END, 0, h
      FROM generate_series(date_trunc('hour', now()) - INTERVAL '24 hours', date_trunc('hour', now()), '1 hour') h WHERE h <> date_trunc('hour', now()) - INTERVAL '3 hours'`, [ids.storeA]);
  const { missed, last_run } = await siteOf();
  const hour = (n) => new Date(Math.floor(Date.now() / 3_600_000 - n) * 3_600_000).toISOString();
  assert.deepEqual([missed, last_run], [[hour(5), hour(3)], hour(0)]);
  await t.db.query(`UPDATE invex.restock_sends SET items = 0 WHERE sent IS NULL`);
  assert.deepEqual((await siteOf()).missed, [hour(3)], 'nothing to order: there was nothing to send');
  // A site opened an hour ago missed nothing before that; one that is closed misses nothing.
  await t.db.query(`UPDATE invex.locations SET created_at = now() - INTERVAL '1 hour' WHERE id = $1`, [ids.storeA]);
  assert.deepEqual((await siteOf()).missed, []);
  await t.db.query('DELETE FROM invex.restock_sends');
});

test('messages that failed, photo readings, records that wait, devices that do not sync', async () => {
  let data = await health();
  assert.deepEqual([data.push.status, data.push.failed, data.waiting.total, data.devices.devices.length], ['ok', 0, 0, 0]);
  for (const reason of ['HTTP 403', 'HTTP 403', 'TIMEOUT']) await eventModel.pushFailure(reason);
  await t.db.query(`INSERT INTO invex.photo_reads (purpose, outcome) SELECT 'scan', o FROM unnest($1::text[]) o`, [['ok', 'ok', 'timeout', 'limit']]);
  await t.db.query(`INSERT INTO invex.photo_reads (purpose, outcome, created_at) VALUES ('scan', 'ok', now() - INTERVAL '25 hours')`);
  await t.db.query(`INSERT INTO invex.stock_reviews (kind, user_id, created_at) VALUES ('held', $1, now() - INTERVAL '2 days'), ('clock', $1, now()), ('clock', $1, now())`, [ana]);
  await t.db.query(`UPDATE invex.sessions SET last_sync_at = now() - INTERVAL '30 hours', waiting = 4, user_agent = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Safari/604.1'
     WHERE id = (SELECT max(id) FROM invex.sessions WHERE user_id = $1)`, [ana]);
  await t.db.query(`UPDATE invex.sessions SET created_at = now() - INTERVAL '3 days' WHERE user_id = $1`, [ids.user]);
  data = await health();
  assert.deepEqual([data.push.status, data.push.failed, data.push.reasons], ['check', 3, [{ reason: 'HTTP 403', count: 2 }, { reason: 'TIMEOUT', count: 1 }]]);
  assert.deepEqual([data.photo_reads.used, data.photo_reads.limit, data.photo_reads.outcomes[0]], [3, config.groq.photoReadsPerDay, { outcome: 'ok', count: 2 }]);
  assert.deepEqual([data.waiting.status, data.waiting.total, data.waiting.kinds.map((k) => [k.kind, k.count])], ['check', 3, [['held', 1], ['clock', 2]]]);
  const [device, ...more] = data.devices.devices;
  assert.deepEqual([more, device.person, device.shared, device.waiting, device.location_name, data.devices.status], [[], 'ana', false, 4, 'Store A', 'check'], 'the super admin moves no stock: not in the list');
  assert.match(device.device, /iPad/);
  await t.db.query(`DELETE FROM invex.stock_reviews`);

  // Every kind of review the database knows, and transfers with missing pieces: an admin has to decide those too.
  const kinds = (await rows(`SELECT unnest(regexp_matches(pg_get_constraintdef(oid), '''([a-z_]+)''', 'g')) AS kind FROM pg_constraint WHERE conname = 'stock_reviews_kind_check'`)).map((r) => r.kind);
  assert.ok(kinds.includes('count_difference') && kinds.includes('transfer_difference'));
  await t.db.query('INSERT INTO invex.stock_reviews (kind, user_id) SELECT unnest($1::text[]), $2', [kinds, ana]);
  const [{ id }] = await rows(`INSERT INTO invex.transfers (from_location_id, to_location_id, status, sent_by, sent_at, received_by, received_at)
    VALUES ($1, $2, 'short', $3, now() - INTERVAL '2 days', $4, now() - INTERVAL '25 hours') RETURNING id`, [ids.storeA, ids.storeB, ana, ids.admin]);
  const { waiting } = await health();
  assert.deepEqual([waiting.status, waiting.total, waiting.kinds.map((k) => k.kind).sort()], ['check', kinds.length + 1, [...kinds, 'transfer_short'].sort()]);
  assert.equal(waiting.kinds[0].kind, 'transfer_short', 'the oldest first');
  await t.db.query('DELETE FROM invex.stock_reviews');
  await t.db.query('DELETE FROM invex.transfers WHERE id = $1', [id]);
  assert.deepEqual((await health()).waiting, { status: 'ok', total: 0, kinds: [] });
});

test('the app card: version, uptime, the newest migration, and keys as yes or no', async () => {
  const { app, database } = await health();
  assert.deepEqual([app.version, app.ai, app.push, app.supabase_sign_in], [require('../../package.json').version, false, false, false]);
  assert.ok(app.uptime_seconds >= 0 && Date.parse(app.started_at) <= Date.now());
  const newest = fs.readdirSync(path.join(__dirname, '../migrations')).filter((f) => /^0.*\.sql$/.test(f)).sort().at(-1).replace('.sql', '');
  assert.equal(app.migration, newest, 'a new migration goes on top of MIGRATIONS in systemModel.js');
  const files = fs.readdirSync(path.join(__dirname, '../migrations')).filter((f) => /^0.*\.sql$/.test(f) && f >= '018').map((f) => f.replace('.sql', ''));
  assert.deepEqual(systemModel.MIGRATIONS.map(([name]) => name), files.sort().reverse());
  const made = await rows('SELECT m FROM unnest($1::text[]) m WHERE to_regclass(m) IS NULL', [systemModel.MIGRATIONS.map(([, name]) => name)]);
  assert.deepEqual(made, []);
  assert.ok(database.bytes > 1e6);
  assert.deepEqual([database.tables.length, Object.keys(database.tables[0])], [5, ['name', 'bytes', 'rows']]);
});

test('a migration that is missing: the log and the System page name its file, a stranger only hears that Invex is being updated', async () => {
  assert.deepEqual((await health()).app.missing, []);
  const logged = [];
  const log = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  // In between and not only the newest: the way it looks when one was forgotten.
  await t.db.query('ALTER TABLE invex.product_photos RENAME TO away_photos');
  await t.db.query('ALTER TABLE invex.submissions RENAME TO away_submissions');
  try {
    for (let i = 0; i < 2; i += 1) {
      const r = await t.call(null, 'GET', '/health');
      assert.deepEqual([r.status, r.body.ok, r.body.code], [503, false, 'UPDATING']);
      assert.match(r.body.message, /being updated/);
      assert.doesNotMatch(r.text, /0\d\d|sql|photos|submissions/);
    }
    const { app } = await health();
    assert.deepEqual([app.status, app.missing, app.migration], ['check', ['018_submissions.sql', '021_product_photos_barcodes.sql'], '027_system_health']);
    const named = logged.filter((line) => /018_submissions\.sql, 021_product_photos_barcodes\.sql/.test(line));
    assert.equal(named.length, 1, 'said once, not at every question');
  } finally {
    console.error = log;
    await t.db.query('ALTER TABLE invex.away_photos RENAME TO product_photos');
    await t.db.query('ALTER TABLE invex.away_submissions RENAME TO submissions');
  }
  assert.deepEqual((await t.call(null, 'GET', '/health')).body, { ok: true });
});

// ---------------------------------------------------------------- guide and names

test('the guide: seen once is seen for good, and every answer with a person has it', async () => {
  const me = async () => (await t.call(staff, 'GET', '/auth/me')).body;
  const at = (body) => (body.user ?? body.data).guide_seen_at;
  assert.equal(at(await me()), null);
  const first = await t.call(staff, 'POST', '/auth/guide-seen');
  assert.deepEqual([first.status, typeof first.body.data.guide_seen_at], [200, 'string']);
  await settle();
  assert.deepEqual((await t.call(staff, 'POST', '/auth/guide-seen')).body, first.body);
  assert.equal(at(await me()), first.body.data.guide_seen_at);
  const ipad = await shareDevice(t);
  assert.equal('guide_seen_at' in ipad.user, false);
  assert.equal((await t.call(ipad.token, 'POST', '/auth/guide-seen')).body.code, 'NOT_ON_SHARED_DEVICE');
});

test('every action of the activity log and of Data changes has a name', async () => {
  const code = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? code(path.join(dir, f.name)) : f.name.endsWith('.js') ? [fs.readFileSync(path.join(dir, f.name), 'utf8')] : []));
  const used = new Set(code(path.join(__dirname, '../../backend')).flatMap((file) => [
    ...file.matchAll(/\b(?:logActivity|insertLog|log|change)\((?:[^()']|\([^()]*\))*'([A-Z][A-Z_]+)'/g), ...file.matchAll(/\b(?:action|log): '([A-Z][A-Z_]+)'/g),
  ].map((m) => m[1])));
  for (const known of ['LOGIN', 'CREATE_IN_ORDER', 'RESTOCK_ORDERED', 'UNDO_RECORD', 'CREATE_LABELS', 'BACKUP_NOW', 'DECIDE_REVIEW', 'SEND_TRANSFER', 'PIN_WRONG']) assert.ok(used.has(known), `the search misses ${known}`);
  for (const action of [...used, 'STOCK_INCREASE', 'STOCK_DECREASE', 'STOCK_TRANSFER', ...OLDER]) assert.ok(NAMES[action], `${action} has no name in backend/src/utils/actionNames.js`);
  assert.ok(Object.values(NAMES).every((name) => !name.includes('_')));
  assert.equal(nameOf('SOMETHING_NEW'), 'Something new');

  await t.call(admin, 'POST', `/users/${ana}/pin/unlock`);
  await until(async () => (await rows(`SELECT 1 FROM invex.activity_logs WHERE action = 'UNLOCK_PIN'`)).length);
  const { data } = (await t.call(admin, 'GET', '/activity-logs?action=UNLOCK_PIN')).body;
  assert.equal(data[0].action_label, 'Unlocked a PIN');
  const facets = (await t.call(admin, 'GET', '/activity-logs/facets')).body.data;
  assert.deepEqual([Object.keys(facets.action_labels), facets.action_labels.UNLOCK_PIN], [facets.actions, 'Unlocked a PIN']);
  const { data: audit, table_labels } = (await t.call(boss, 'GET', '/audit-logs?limit=100')).body;
  assert.deepEqual(Object.keys(table_labels).sort(), (await rows(
    `SELECT DISTINCT c.relname FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE g.tgfoid = 'invex.fn_audit_row'::regproc`)).map((r) => r.relname).sort());
  assert.ok(audit.every((row) => row.table_label === TABLES[row.table_name]));
  assert.ok(audit.length && audit.every((row) => ({ INSERT: 'Added', UPDATE: 'Changed', DELETE: 'Deleted' })[row.action] === row.action_label));
});
