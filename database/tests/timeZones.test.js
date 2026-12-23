// The older columns hold a time without its zone, written in the zone of the database. What the server says of them is right wherever the
// server itself runs, and a day in a filter is a day in Manila. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { signIn, addUser, connect, DB } = require('./setup');
const { start } = require('./api');

const PAGES = ['/activity-logs', '/audit-logs', '/audit-logs?table_name=orders', '/orders', '/records', '/categories', '/suppliers', '/locations', '/users', '/products', '/batches', '/adjustments',
  '/notifications', '/reason-codes', '/reports/dashboard', '/reports/movement-log'];
let t; let ids; let db; let boss; let ana;
const homeZone = process.env.TZ;

before(async () => { t = await start(); ids = t.ids; ana = await addUser(t.db, 'ana', 'staff', ids.storeA); });
after(async () => {
  if (homeZone === undefined) delete process.env.TZ; else process.env.TZ = homeZone;
  await db?.end();
  await t?.stop();
});

// Columns that hold a day and no time.
const DAYS = /expir|received_date|Series\.#\.date$/;
/** Every time in an answer, with where it stands: [['.data.#.created_at', '2026-…'], …]. */
const timesIn = (value, at = '') => (value && typeof value === 'object'
  ? Object.entries(value).flatMap(([key, v]) => timesIn(v, `${at}.${/^\d+$/.test(key) ? '#' : key}`))
  : typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(value) && !DAYS.test(at) ? [[at, value]] : []);

for (const [database, server] of [['UTC', 'Asia/Manila'], ['Asia/Manila', 'UTC'], ['America/New_York', 'Asia/Manila'], ['Asia/Manila', 'Asia/Manila']]) {
  test(`the database in ${database}, the server in ${server}`, async () => {
    // Everybody connects again, as after a move, and what is there was written just now, in that zone.
    await t.db.query(`ALTER DATABASE ${DB.database} SET timezone = '${database}'`);
    const log = console.error;
    console.error = () => {};
    await t.db.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()');
    await new Promise((r) => { setTimeout(r, 200); });
    console.error = log;
    db = await connect();
    process.env.TZ = server;
    await db.query(`DO $$ DECLARE c record; BEGIN
      SET LOCAL session_replication_role = replica;
      FOR c IN SELECT table_name, column_name FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
                WHERE table_schema = 'invex' AND table_type = 'BASE TABLE' AND data_type = 'timestamp without time zone' LOOP
        EXECUTE format('UPDATE invex.%I SET %I = LOCALTIMESTAMP WHERE %I IS NOT NULL', c.table_name, c.column_name, c.column_name);
      END LOOP; END $$`);
    await db.query("DELETE FROM invex.audit_logs"); // rows as text, of before the move
    boss = await signIn(db, ids.user);
    const staff = await signIn(db, ana);
    const id = randomUUID();
    const sent = await t.call(staff, 'POST', '/sync', { device_time: new Date().toISOString(), records: [{ id, kind: 'stock_out', location_id: ids.storeA,
      made_at: new Date().toISOString(), v: 1, data: { reason: 'used', items: [{ product_id: ids.gadget, quantity: 1 }] } }] });
    assert.equal(sent.body.results?.[0].status, 'saved', sent.text);
    await db.query(`INSERT INTO invex.notifications (type, title, body, dedup_key) VALUES ('LOW_STOCK', 'x', 'x', $1)`, [id]);

    let seen = 0;
    for (const page of PAGES) {
      const r = await t.call(boss, 'GET', page);
      assert.equal(r.status, 200, `${page} ${r.text.slice(0, 200)}`);
      for (const [at, value] of timesIn(r.body)) {
        assert.match(value, /(Z|[+-]\d\d:\d\d)$/, `${page} ${at} ${value}: which zone?`);
        assert.ok(Math.abs(Date.now() - Date.parse(value)) < 120_000, `${page} ${at}: ${value} is not now`);
        seen += 1;
      }
    }
    assert.ok(seen > 40, `${seen} times`);

    // Half past eleven at night, half past midnight, and the same a day later, in Manila.
    const moments = ['2026-03-09T23:30:00+08', '2026-03-10T00:30:00+08', '2026-03-10T23:30:00+08', '2026-03-11T00:30:00+08'];
    await db.query('DELETE FROM invex.activity_logs WHERE action = $1', ['TZ']);
    await db.query('INSERT INTO invex.activity_logs (user_id, action, created_at) SELECT $1, $2, at::timestamptz::timestamp FROM unnest($3::text[]) at', [ids.user, 'TZ', moments]);
    await db.query(`DELETE FROM invex.audit_logs WHERE table_name = 'counts'`);
    await db.query(`INSERT INTO invex.audit_logs (table_name, record_id, action, changed_at) SELECT 'counts', 1, 'INSERT', at::timestamptz::timestamp FROM unnest($1::text[]) at`, [moments]);
    await db.query(`DELETE FROM invex.orders WHERE reference_no LIKE 'TZ%'`);
    await db.query(`INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no, order_date) SELECT 'OUT', $1, $2, 'TZ' || at, at::timestamptz::timestamp FROM unnest($3::text[]) at`,
      [ids.storeA, ids.user, moments]);
    const of = async (url, time) => (await t.call(boss, 'GET', url)).body.data.map((row) => new Date(row[time]).toISOString());
    const day = ['2026-03-10T15:30:00.000Z', '2026-03-09T16:30:00.000Z'];
    assert.deepEqual(await of('/activity-logs?action=TZ&start_date=2026-03-10&end_date=2026-03-10', 'created_at'), day);
    assert.deepEqual(await of('/audit-logs?table_name=counts&start_date=2026-03-10&end_date=2026-03-10', 'changed_at'), day);
    assert.deepEqual(await of('/orders?date_from=2026-03-10&date_to=2026-03-10', 'order_date'), day);
    await db.end();
    db = null;
  });
}
