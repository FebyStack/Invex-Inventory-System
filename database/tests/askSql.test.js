// Ask Invex layer 3: validateSql (pure), and runSql as invex_ask_reader against the throwaway test database.
// Migration 012 (views, role, Manila dates) is checked here too. Run: pnpm test
const { test, before, after } = require('node:test');
const { Client } = require('pg');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DB, ASK_DB, rebuild, seed, connect } = require('./setup');
const { arrange } = require('./askFixture');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', ASK_DB_USER: ASK_DB.user, ASK_DB_PASSWORD: ASK_DB.password,
});
const { pool } = require('../../backend/src/config/db');
const { validateSql, runSql, schemaFor, VIEWS, askPool } = require('../../backend/services/askSql');
const { manilaToday, daysBetween } = require('../../backend/services/askTime');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

let db;
let ids;
before(async () => {
  rebuild();
  db = await connect();
  ids = await arrange(db, await seed(db));
});
after(async () => {
  await db?.end();
  await pool.end();
  await askPool().end();
});

const MONEY = ['ask_v_stock_value', 'ask_v_order_value', 'ask_v_suppliers'];

// ---- validateSql ----

const ACCEPTED = [
  ['staff', 'SELECT product, on_hand FROM invex.ask_v_stock ORDER BY on_hand LIMIT 10;'],
  ['staff', 'WITH low AS (SELECT product FROM invex.ask_v_stock WHERE on_hand <= reorder_level) SELECT count(*) AS n FROM low ORDER BY n'],
  ['staff', 'SELECT s.product, b.batch_no FROM invex.ask_v_stock s JOIN invex.ask_v_batches b ON b.product = s.product ORDER BY 1 LIMIT 5'],
  ['staff', 'SELECT extract(month FROM order_date) AS m, count(*) FROM invex.ask_v_orders GROUP BY 1 ORDER BY 1'],
  ['staff', "SELECT on_hand FROM invex.ask_v_stock WHERE product = 'Coke (Zero)' ORDER BY 1"],
  ['staff', "SELECT product FROM invex.ask_v_stock WHERE product = 'it''s' ORDER BY 1"],
  ['staff', 'select lower(product) from invex.ask_v_stock order by 1'],
  ['staff', 'SELECT a.product FROM invex.ask_v_stock a, invex.ask_v_products b WHERE a.product = b.product ORDER BY 1'],
  ['staff', 'SELECT product FROM invex.ask_v_order_lines WHERE quantity IS DISTINCT FROM 0 ORDER BY 1'],
  ['admin', 'SELECT sum(stock_value) FROM invex.ask_v_stock_value'],
  ['super_admin', 'SELECT supplier, count(*) FROM invex.ask_v_suppliers GROUP BY supplier ORDER BY 2 DESC LIMIT 5'],
];

const REJECTED = [
  ['staff', ''],
  ['staff', 'NONE'],
  ['staff', 'DELETE FROM invex.ask_v_stock'],
  ['staff', 'UPDATE invex.ask_v_stock SET on_hand = 0'],
  ['staff', 'SELECT 1; DROP TABLE invex.products'],
  ['staff', 'SELECT product FROM invex.ask_v_stock; SELECT product FROM invex.ask_v_stock'],
  ['staff', 'SELECT product FROM invex.ask_v_stock LIMIT 5;;'],
  ['staff', 'SELECT product FROM invex.ask_v_stock -- comment'],
  ['staff', 'SELECT /* x */ product FROM invex.ask_v_stock'],
  ['staff', 'SELECT pg_sleep(10)'],
  ['staff', "SELECT set_config('ask.location_id', '', true)"],
  ['staff', "SELECT current_setting('ask.role')"],
  ['staff', 'SELECT * FROM information_schema.tables'],
  ['staff', 'SELECT * FROM invex.users'],
  ['staff', 'SELECT * FROM invex.products'],
  ['staff', 'SELECT * FROM (SELECT * FROM invex.users) x'],
  ['staff', 'SELECT * FROM invex.ask_v_stock s JOIN invex.users u ON true'],
  ['staff', 'SELECT * FROM invex.ask_v_stock s, invex.users u'],
  ['staff', 'SELECT * FROM invex.ask_v_stock_value'],
  ['nobody', 'SELECT * FROM invex.ask_v_stock_value'],
  ['staff', 'SELECT * FROM invex.ask_v_stock, invex.ask_v_order_value'],
  ['staff', 'SELECT * FROM invex.ask_v_stock WHERE product IN (SELECT product FROM invex.ask_v_suppliers)'],
  ['staff', "SELECT query_to_xml('select 1', true, true, '')"],
  ['staff', 'SELECT * FROM "invex"."users"'],
  ['staff', "SELECT U&'d!0061t!+000061' UESCAPE '!' FROM invex.ask_v_stock"],
  ['staff', "SELECT E'\\'' FROM invex.ask_v_stock"],
  ['staff', 'SELECT $$x$$ FROM invex.ask_v_stock'],
  ['staff', 'WITH x AS (DELETE FROM invex.products RETURNING *) SELECT * FROM x'],
  ['staff', 'SELECT * FROM users'],
  ['staff', 'SELECT * FROM public.anything'],
  ['staff', "SELECT dblink('x', 'y')"],
  ['staff', "SELECT lo_import('/etc/passwd')"],
  ['staff', 'SELECT * INTO newt FROM invex.ask_v_stock'],
  ['staff', 'TABLE invex.users'],
  ['staff', 'EXPLAIN ANALYZE SELECT 1'],
  ['staff', 'SELECT * FROM invex.fn_top_movers(1, 1, 1, false)'],
  ['staff', 'SELECT invex.fn_top_movers(1, 1, 1, false)'],
  ['staff', 'SELECT * FROM invex.ask_v_stock FOR UPDATE'],
  ['staff', "SELECT 'unterminated FROM invex.ask_v_stock"],
  ['staff', 'SELECT g FROM generate_series(1, 10) g'],
  ['staff', 'SELECT * FROM invex.vw_audit_trail'],
  ['staff', 'SELECT * FROM invex.ask_v_stock LIMIT 5 OFFSET 0; COMMIT'],
];

test('validateSql accepts plain reads over the role\'s views and drops one trailing semicolon', () => {
  for (const [role, sql] of ACCEPTED) {
    const v = validateSql(sql, role);
    assert.equal(v.ok, true, `${role}: ${sql} (${v.reason})`);
  }
  assert.equal(validateSql('SELECT product FROM invex.ask_v_stock ORDER BY 1;', 'staff').sql, 'SELECT product FROM invex.ask_v_stock ORDER BY 1');
});

test(`validateSql rejects ${REJECTED.length} attack and edge strings`, () => {
  assert.ok(REJECTED.length >= 25);
  for (const [role, sql] of REJECTED) {
    const v = validateSql(sql, role);
    assert.equal(v.ok, false, `${role}: ${sql}`);
    assert.ok(v.reason, sql);
  }
});

test('schemaFor lists money views only for super admins', () => {
  for (const role of ['staff', 'nobody']) for (const v of MONEY) assert.ok(!schemaFor(role).includes(v), `${role} ${v}`);
  for (const role of ['admin', 'super_admin']) for (const v of Object.keys(VIEWS)) assert.ok(schemaFor(role).includes(`invex.${v}`), v);
  for (const s of ['username', 'email', 'password', 'notes', 'full_name']) assert.ok(!schemaFor('super_admin').includes(s), s);
});

// ---- the database role and views ----

const staffScope = () => ({ locationId: ids.storeA, role: 'staff' });
const bossScope = () => ({ locationId: null, role: 'super_admin' });

test('the reader role can select only the ten ask views', async () => {
  const { rows } = await db.query(
    `SELECT table_name, privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'invex_ask_reader' ORDER BY table_name`);
  assert.deepEqual(rows.map((r) => r.table_name), Object.keys(VIEWS).sort());
  assert.ok(rows.every((r) => r.privilege_type === 'SELECT'));
  for (const t of ['users', 'products', 'orders', 'activity_logs', 'audit_logs', 'ask_history']) {
    const [{ ok }] = (await db.query(`SELECT has_table_privilege('invex_ask_reader', $1, 'SELECT') AS ok`, [`invex.${t}`])).rows;
    assert.equal(ok, false, t);
  }
});

test('runSql runs as the reader in a read-only transaction', async () => {
  const { rows } = await runSql(
    "SELECT current_user AS who, current_setting('transaction_read_only') AS ro FROM invex.ask_v_locations LIMIT 1", staffScope());
  assert.deepEqual(rows, [{ who: 'invex_ask_reader', ro: 'on' }]);
});

test('the reader cannot read a table even if validation were bypassed', async () => {
  await assert.rejects(runSql('SELECT * FROM invex.users', bossScope()), { code: '42501' });
  await assert.rejects(runSql('SELECT * FROM invex.products', bossScope()), { code: '42501' });
});

test('a write fails', async () => {
  await assert.rejects(runSql("SELECT nextval('invex.categories_id_seq')", bossScope()), (e) => ['25006', '42501'].includes(e.code));
  await assert.rejects(runSql("WITH x AS (DELETE FROM invex.categories RETURNING id) SELECT * FROM x", bossScope()));
  assert.equal(Number((await db.query('SELECT count(*) FROM invex.categories')).rows[0].count), 1);
});

test('staff see only their location, even when they ask for another', async () => {
  const all = await runSql('SELECT DISTINCT location FROM invex.ask_v_stock', staffScope());
  assert.deepEqual(all.rows, [{ location: 'Store A' }]);
  assert.deepEqual((await runSql("SELECT location FROM invex.ask_v_stock WHERE location = 'Store B'", staffScope())).rows, []);
  assert.deepEqual((await runSql('SELECT location FROM invex.ask_v_locations', staffScope())).rows, [{ location: 'Store A' }]);
  const orders = await runSql('SELECT from_location, to_location FROM invex.ask_v_orders', staffScope());
  assert.ok(orders.rows.length > 0 && orders.rows.every((r) => r.from_location === 'Store A' || r.to_location === 'Store A'));
  const boss = await runSql('SELECT DISTINCT location FROM invex.ask_v_stock ORDER BY 1', bossScope());
  assert.deepEqual(boss.rows.map((r) => r.location), ['Store A', 'Store B']);
});

test('a condition that fails on another location\'s rows cannot leak them through an error (017)', async () => {
  // Without security_barrier Postgres ran the asker's WHERE before the view's location filter, so 1/0 on a Store B row
  // turned "error" vs "answer" into a yes/no about Store B. Staff at Store A must get a plain answer either way.
  const probes = [
    "SELECT count(*) AS n FROM invex.ask_v_stock WHERE 1/(CASE WHEN sku = 'WP-1' THEN 0 ELSE 1 END) = 1",
    "SELECT count(*) AS n FROM invex.ask_v_stock WHERE 1/(CASE WHEN location = 'Store B' THEN 0 ELSE 1 END) = 1",
    "SELECT count(*) AS n FROM invex.ask_v_batches WHERE 1/(CASE WHEN location = 'Store B' THEN 0 ELSE 1 END) = 1",
  ];
  for (const sql of probes) {
    assert.equal(validateSql(sql, 'staff').ok, true, sql);
    const { rows } = await runSql(sql, staffScope());
    assert.ok(Number(rows[0].n) >= 0, sql);
  }
  const { rows } = await db.query(
    "SELECT count(*)::int AS n FROM pg_class WHERE relname LIKE 'ask\\_v\\_%' AND 'security_barrier=true' = ANY(reloptions)");
  assert.equal(rows[0].n, Object.keys(VIEWS).length);
});

test('money views are empty for staff even when queried directly', async () => {
  for (const role of ['staff', 'nobody']) {
    for (const v of MONEY) {
      assert.deepEqual((await runSql(`SELECT * FROM invex.${v}`, { locationId: ids.storeA, role })).rows, [], `${role} ${v}`);
    }
  }
  const { rows } = await runSql('SELECT sum(stock_value) AS total FROM invex.ask_v_stock_value', bossScope());
  assert.equal(rows[0].total, '1218.90');
  assert.ok((await runSql('SELECT * FROM invex.ask_v_suppliers', bossScope())).rows.length >= 0);
});

test('views carry no user names, emails or notes', async () => {
  const { rows } = await db.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'invex' AND table_name LIKE 'ask\\_v\\_%'`);
  assert.ok(rows.length > 0);
  for (const { table_name: t, column_name: c } of rows) {
    assert.ok(!/user|email|password|note|details|full_name|_id$|^id$/.test(c), `${t}.${c}`);
  }
});

test('a statement over 3 seconds is cancelled', async () => {
  const started = Date.now();
  await assert.rejects(runSql('SELECT pg_sleep(5)', bossScope()), { code: '57014' });
  assert.ok(Date.now() - started < 4500);
});

test('at most 51 rows come back', async () => {
  const { rows, columns } = await runSql('SELECT g FROM generate_series(1, 100) g', bossScope());
  assert.equal(rows.length, 51);
  assert.deepEqual(columns, ['g']);
});

test('changing the role or the scope inside the query is caught', async () => {
  await assert.rejects(runSql("SELECT set_config('ask.location_id', '', true) AS x", staffScope()));
  await assert.rejects(runSql("SELECT set_config('ask.role', 'super_admin', true) AS x", staffScope()));
  await assert.rejects(runSql("SELECT set_config('role', 'postgres', true) AS x", staffScope()));
});

test('runSql always releases its client', async () => {
  await runSql('SELECT 1 AS one', bossScope());
  await runSql('SELECT * FROM invex.users', bossScope()).catch(() => {});
  assert.equal(askPool().idleCount, askPool().totalCount);
});

// ---- the reader's own login (migration 013) ----

test('runSql logs in as the reader, not as the app', async () => {
  assert.equal(askPool().options.user, ASK_DB.user);
  assert.equal(askPool().options.max, 2);
  const { rows } = await runSql('SELECT current_user AS who FROM invex.ask_v_locations LIMIT 1', bossScope());
  assert.deepEqual(rows, [{ who: 'invex_ask_reader' }]);
});

test('the reader login cannot become postgres or write, even outside runSql', async () => {
  const reader = new Client({ ...DB, user: ASK_DB.user, password: ASK_DB.password });
  await reader.connect();
  try {
    await reader.query("SELECT set_config('role', 'postgres', true)").catch(() => {});
    await assert.rejects(reader.query('SELECT * FROM invex.users'), { code: '42501' });
    await assert.rejects(reader.query('SET ROLE postgres'), { code: '42501' });
    await reader.query('BEGIN');
    await assert.rejects(reader.query("SELECT set_config('role', 'postgres', true)"), { code: '42501' });
    await reader.query('ROLLBACK');
    await assert.rejects(reader.query("INSERT INTO invex.categories (name) VALUES ('x')"), (e) => ['25006', '42501'].includes(e.code));
    const { rows: [s] } = await reader.query(
      "SELECT current_setting('transaction_read_only') AS ro, current_setting('statement_timeout') AS t, current_setting('search_path') AS sp");
    assert.deepEqual(s, { ro: 'on', t: '3s', sp: '""' });
  } finally {
    await reader.end();
  }
});

test('the reader belongs to no role and has no special powers', async () => {
  const { rows: [r] } = await db.query(
    `SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, rolinherit,
            (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
       FROM pg_roles r WHERE rolname = 'invex_ask_reader'`);
  assert.deepEqual(r, {
    rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false,
    rolreplication: false, rolinherit: false, member_of: 0,
  });
});

// ---- Manila dates ----

test('Ask computes today in Asia/Manila, never CURRENT_DATE', async () => {
  const model = fs.readFileSync(path.join(__dirname, '../../backend/models/askModel.js'), 'utf8');
  assert.ok(!/CURRENT_DATE/i.test(model));
  assert.ok(model.includes("(now() AT TIME ZONE 'Asia/Manila')::date"));
  const [{ def }] = (await db.query(
    "SELECT pg_get_functiondef('invex.fn_top_movers(integer, integer, integer, boolean)'::regprocedure) AS def")).rows;
  assert.ok(!/CURRENT_DATE/i.test(def));
  assert.ok(def.includes('Asia/Manila'));
  const [{ view }] = (await db.query("SELECT pg_get_viewdef('invex.ask_v_batches') AS view")).rows;
  assert.ok(view.includes('Asia/Manila'));
});

test('days_until_expiry counts from the Manila date in a UTC session', async () => {
  await db.query("SET TIME ZONE 'UTC'");
  try {
    const { rows } = await db.query(
      "SELECT to_char(expiry_date, 'YYYY-MM-DD') AS d, days_until_expiry FROM invex.ask_v_batches WHERE batch_no = 'LOT-1'");
    assert.equal(rows[0].days_until_expiry, daysBetween(manilaToday(), rows[0].d));
  } finally {
    await db.query('RESET TIME ZONE');
  }
});
