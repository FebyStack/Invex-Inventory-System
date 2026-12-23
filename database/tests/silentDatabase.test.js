// A database that stops answering without closing the line: a request gives up, its connection is thrown away, and what
// may or may not have been saved is saved once when it is sent again. Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { DB, setStock, signIn } = require('./setup');
const { start } = require('./api');
const { pool, query, isStuck } = require('../../backend/src/config/db');
const { withTransaction } = require('../../backend/src/utils/transaction');

const HONEST = pool.options.query_timeout;
// The way to the database: 'open', or 'silent' (nothing gets through any more), or 'commit' (what is sent arrives; from a COMMIT on nothing comes back).
let way = 'open';
const wires = new Set();
const wire = net.createServer((app) => {
  const db = net.connect(DB.host.startsWith('/') ? `${DB.host}/.s.PGSQL.${DB.port}` : { host: DB.host, port: DB.port });
  const line = { quiet: false };
  wires.add(app);
  app.on('data', (data) => {
    if (way === 'silent') line.quiet = true;
    if (line.quiet) return;
    if (way === 'commit' && data.includes('COMMIT')) line.quiet = true;
    db.write(data);
  });
  db.on('data', (data) => { if (!line.quiet) app.write(data); });
  app.on('close', () => { wires.delete(app); db.destroy(); }).on('error', () => {});
  db.on('close', () => { if (!line.quiet) app.destroy(); }).on('error', () => {});
});

let t; let admin;
before(async () => {
  await new Promise((resolve) => { wire.listen(0, '127.0.0.1', resolve); });
  t = await start();
  Object.assign(pool.options, { host: '127.0.0.1', port: wire.address().port, query_timeout: 400 });
  admin = await signIn(t.db, t.ids.admin);
  await setStock(t.db, t.ids.widget, t.ids.storeA, 10);
});
afterEach(() => { way = 'open'; });
after(async () => { await t.stop(); wire.close(); wires.forEach((w) => w.destroy()); });

const stock = async () => (await t.db.query('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [t.ids.widget, t.ids.storeA])).rows[0].quantity;
const timed = async (work) => { const from = Date.now(); const result = await work(); return [result, Date.now() - from]; };

test('no query waits for ever: the app gives up a little after the database itself does', async () => {
  const { rows: [now] } = await pool.query("SELECT current_setting('statement_timeout') AS statement, current_setting('idle_in_transaction_session_timeout') AS idle");
  assert.deepEqual(now, { statement: '30s', idle: '1min' });
  assert.equal(HONEST, 35_000);
});

test('reads and writes that get no answer fail in time, and the next request works', async () => {
  await Promise.all(Array.from({ length: 5 }, () => query('SELECT 1')));
  const asked = pool.totalCount;
  way = 'silent';
  const [answers, ms] = await timed(() => Promise.all([
    t.call(admin, 'GET', '/products'), query('SELECT 1').catch((err) => err),
    withTransaction((client) => client.query('SELECT 1')).catch((err) => err), withTransaction((client) => client.query('SELECT 1')).catch((err) => err)]));
  assert.ok(answers[0].status >= 500 && answers.slice(1).every(isStuck), JSON.stringify(answers));
  assert.ok(ms < 1500, `${ms} ms: one wait each, none for a ROLLBACK behind it`);
  assert.ok(asked > 1);

  way = 'open';
  assert.equal((await t.call(admin, 'GET', '/products')).status, 200);
  assert.equal((await Promise.all(Array.from({ length: pool.options.max }, () => query('SELECT 1 AS n')))).length, pool.options.max); // no connection is lost
});

test('a query that needs longer can ask for it', async () => {
  await assert.rejects(pool.query('SELECT pg_sleep(0.8)'), isStuck);
  await pool.query({ text: 'SELECT pg_sleep(0.8)', query_timeout: 5000 });
});

test('saved, but the answer never came: the same form or record sent again is saved once', async () => {
  const { widget: product_id, storeA: location_id } = t.ids;
  const { rows: [{ id: reason_code_id }] } = await t.db.query("SELECT id FROM invex.reason_codes WHERE code = 'FOUND'");
  const form = () => t.call(admin, 'POST', '/adjustments', { product_id, location_id, adjustment_type: 'INCREASE', quantity_change: 5, reason_code_id }, { 'Idempotency-Key': 'form-1234567890-abc' });
  const record = { id: 'record-1234567890-abc', kind: 'stock_out', location_id, made_at: new Date().toISOString(), live: false, v: 1,
    data: { reason: 'used', items: [{ product_id, quantity: 2 }] } };
  const sync = () => t.call(admin, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: [record] });

  for (const [send, after] of [[form, 15], [sync, 13]]) {
    await t.call(admin, 'GET', '/products');
    way = 'commit';
    const lost = await send();
    assert.ok(lost.status >= 500, lost.text);
    way = 'open';
    for (let i = 0; i < 100 && await stock() !== after; i += 1) await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(await stock(), after); // it was saved
    const again = await send();
    assert.equal(again.status, 200, again.text);
    assert.equal(await stock(), after);
  }
});
