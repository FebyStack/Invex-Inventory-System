// How often and how much at the same time one person may ask for what costs the server most. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { signIn, setStock, addUser } = require('./setup');
const { start } = require('./api');
const { pool, query, actor } = require('../../backend/src/config/db');
const { withTransaction } = require('../../backend/src/utils/transaction');
const { slots } = require('../../backend/src/utils/slots');

let t; let admin; let staff; let staffId;
before(async () => {
  t = await start();
  admin = await signIn(t.db, t.ids.admin);
  staffId = await addUser(t.db, 'staff-a', 'staff', t.ids.storeA);
  staff = await signIn(t.db, staffId);
  await setStock(t.db, t.ids.widget, t.ids.storeA, 1000);
});
after(() => t.stop());

const statuses = async (n, work) => (await Promise.all(Array.from({ length: n }, (_, i) => work(i)))).map((r) => r.status);
const count = (list, status) => list.filter((s) => s === status).length;
const record = (i) => ({ id: `record-${String(i).padStart(10, '0')}-abc`, kind: 'stock_out', location_id: t.ids.storeA, made_at: new Date().toISOString(),
  live: false, v: 1, data: { reason: 'used', items: [{ product_id: t.ids.widget, quantity: 1 }] } });

test('a busy clinic meets no limit: two boxes a second for minutes, 300 waiting records, ten exports in a row', async () => {
  assert.equal(count(await statuses(400, () => t.call(staff, 'POST', '/scan/code', { code: '4006381333931', location_id: t.ids.storeA })), 429), 0);
  for (let from = 0; from < 300; from += 20) {
    const { status, body } = await t.call(staff, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: Array.from({ length: 20 }, (_, i) => record(from + i)) });
    assert.equal(status, 200);
    assert.ok(body.results.every((r) => r.status === 'saved'), JSON.stringify(body.results[0]));
  }
  for (let i = 0; i < 10; i += 1) assert.equal((await t.call(admin, 'GET', '/export/products?format=xlsx')).status, 200);
});

test('an import counts once', async () => {
  const sent = await statuses(20, () => t.call(admin, 'POST', '/import/products/commit', { rows: [] })); // 30 a minute
  assert.deepEqual([...new Set(sent)], [400]);
});

test('too often: the answer says when to try again, only that person waits, and the record is saved once afterwards', async () => {
  const sync = (token, i) => t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: i === undefined ? [] : [record(i)] });
  let refused;
  for (let i = 0; i < 40 && !refused; i += 1) refused = (await Promise.all(Array.from({ length: 40 }, () => sync(staff)))).find((r) => r.status === 429);
  assert.ok(refused, 'never refused');
  assert.equal(refused.body.code, 'TOO_MANY_REQUESTS');
  assert.ok(refused.body.retry_after_seconds >= 1 && refused.body.retry_after_seconds <= 60);
  assert.equal(refused.headers.get('retry-after'), String(refused.body.retry_after_seconds));
  assert.match(refused.body.message, /Try again in \d+ seconds?\.$/);
  assert.equal((await sync(admin)).status, 200); // someone else is not held up

  let last = await sync(staff, 900);
  for (let i = 0; i < 20 && last.status === 429; i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, last.body.retry_after_seconds * 1000); });
    last = await sync(staff, 900);
  }
  assert.equal(last.body.results[0].status, 'saved');
  const { rows } = await t.db.query("SELECT count(*)::int AS n FROM invex.submissions WHERE key = $1", [record(900).id]);
  assert.equal(rows[0].n, 1);
});

test('files and reports: only a few at the same time, and the daily work goes on meanwhile', async () => {
  const exports = statuses(30, () => t.call(admin, 'GET', '/export/movement-log?format=pdf'));
  const from = Date.now();
  assert.equal((await t.call(staff, 'GET', '/products')).status, 200);
  assert.ok(Date.now() - from < 3000);
  assert.equal(count(await exports, 200), 30); // the others waited for their turn
});

test('files are made one at a time: a large one takes much memory', async () => {
  const importExport = require('../../backend/models/reportModel');
  const { exportProducts } = importExport;
  let now = 0; let most = 0;
  importExport.exportProducts = async (...args) => {
    now += 1; most = Math.max(most, now);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    try { return await exportProducts(...args); } finally { now -= 1; }
  };
  try {
    assert.equal(count(await statuses(6, (i) => t.call(i % 2 ? admin : staff, 'GET', `/export/products?format=${i % 3 ? 'csv' : 'xlsx'}`)), 200), 6);
  } finally { importExport.exportProducts = exportProducts; }
  assert.equal(most, 1);
});

test('one person never has all database connections, also inside a transaction', async () => {
  const as = (user_id, work) => actor.run({ user_id, device_id: null }, work);
  const half = Math.ceil(pool.options.max / 2);
  let now = 0; let most = 0;
  const slow = async (client) => { now += 1; most = Math.max(most, now); await client.query('SELECT pg_sleep(0.2)'); await query('SELECT 1'); now -= 1; };
  const flood = as(t.ids.admin, () => Promise.all(Array.from({ length: half * 4 }, () => withTransaction(slow))));
  const from = Date.now();
  await as(staffId, () => query('SELECT 1'));
  assert.ok(Date.now() - from < 150, 'someone else does not wait');
  await flood; // a query of its own inside each transaction did not wait for ever
  assert.equal(most, half);
});

test('a place is given back once, and who waits too long is told', async () => {
  const take = slots({ each: 1, all: 2, ms: 30 });
  const back = await take('a');
  await assert.rejects(take('a'), { statusCode: 503 });
  const other = await take('b');
  await assert.rejects(take('c'), { statusCode: 503 }); // all taken
  const next = take('a');
  back(); back();
  (await next)();
  other();
  (await take('c'))();
});
