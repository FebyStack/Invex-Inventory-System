// Audit trail (migrations 005 + 009) and GET /api/audit-logs against the throwaway test database. Run: npm test
const { test, before, after } = require('node:test');
const express = require('express');
const assert = require('node:assert/strict');
const { DB, rebuild, seed, connect } = require('./setup');

// Point the backend's pool at invex_test. Values already in process.env win over backend/.env (Supabase).
Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test',
});
const { pool } = require('../../backend/src/config/db');
const { getAuditLogs } = require('../../backend/controllers/auditController');
const auditRoute = require('../../backend/routes/auditRoute');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

let db;
let ids;

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
});
after(async () => {
  await db?.end();
  await pool.end();
});

const rows = async (sql, params) => (await db.query(sql, params)).rows;

// Calls the controller like Express would and returns { status, body }.
const callApi = (query) => new Promise((resolve, reject) => {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { resolve({ status: this.statusCode, body }); },
  };
  getAuditLogs({ query, user: { id: ids.user, role: 'super_admin' } }, res, reject);
});

test('user rows are audited without the password', async () => {
  const [log] = await rows(`SELECT * FROM invex.audit_logs WHERE table_name = 'users' AND record_id = $1`, [ids.user]);
  assert.equal(log.action, 'INSERT');
  assert.equal(log.new_data.username, 'tester');
  assert.ok(!('password' in log.new_data));
});

test('updates record old and new state and the acting user', async () => {
  await db.query('BEGIN');
  try {
    await db.query(`SELECT set_config('app.user_id', $1, true)`, [String(ids.user)]);
    await db.query(`UPDATE invex.products SET unit_price = 12 WHERE id = $1`, [ids.widget]);
    const [log] = await rows(`SELECT * FROM invex.vw_audit_trail
                              WHERE table_name = 'products' AND record_id = $1 AND action = 'UPDATE'`, [ids.widget]);
    assert.equal(Number(log.old_data.unit_price), 10);
    assert.equal(Number(log.new_data.unit_price), 12);
    assert.equal(log.changed_by_name, 'Test User');
  } finally {
    await db.query('ROLLBACK');
  }
});

test('API filters by table and action and paginates', async () => {
  const { status, body } = await callApi({ table_name: 'products', action: 'insert', limit: '2' });
  assert.equal(status, 200);
  assert.equal(body.count, 3); // WIDGET, GADGET, EMPTY
  assert.equal(body.data.length, 2);
  assert.ok(body.data.every((r) => r.table_name === 'products' && r.action === 'INSERT'));
});

test('API end_date includes the whole day', async () => {
  // The database's own date: its time zone decides which day changed_at falls on, not the test machine's.
  const today = (await rows('SELECT CURRENT_DATE::text AS d'))[0].d;
  const { body } = await callApi({ table_name: 'users', start_date: today, end_date: today });
  assert.equal(body.count, 2); // the seed's two accounts
});

test('API answers 503 when the audit view is missing', async () => {
  const client = await pool.connect();
  try {
    await client.query('ALTER VIEW invex.vw_audit_trail RENAME TO vw_audit_trail_off');
    const { status, body } = await callApi({});
    assert.equal(status, 503);
    assert.match(body.message, /005_audit_logs/);
  } finally {
    await client.query('ALTER VIEW invex.vw_audit_trail_off RENAME TO vw_audit_trail');
    client.release();
  }
});

test('paging returns rows that share a timestamp exactly once, newest id first', async () => {
  // One transaction stamps every row with the same changed_at.
  await db.query('BEGIN');
  for (let i = 0; i < 40; i++) await db.query('UPDATE invex.product_stock SET quantity = quantity + 1');
  await db.query('COMMIT');
  const query = { table_name: 'product_stock', action: 'UPDATE', limit: '7' };
  const { body: first } = await callApi(query);
  const seen = [];
  for (let offset = 0; offset < first.count; offset += 7) {
    const { body } = await callApi({ ...query, offset: String(offset) });
    seen.push(...body.data.map((r) => r.id));
  }
  assert.equal(seen.length, first.count);
  assert.equal(new Set(seen).size, first.count);
  assert.deepEqual(seen, [...seen].sort((a, b) => b - a));
});

for (const [name, query, message] of [
  ['a bad start_date', { start_date: 'abc' }, /start_date/],
  ['an impossible end_date', { end_date: '2026-02-31' }, /end_date/],
  ['a bad action', { action: 'TRUNCATE' }, /action/],
  ['a repeated action', { action: ['INSERT', 'UPDATE'] }, /action/],
  ['a non-numeric changed_by', { changed_by: 'abc' }, /changed_by/],
  ['a repeated table_name', { table_name: ['a', 'b'] }, /table_name/],
  ['a non-numeric limit', { limit: 'ten' }, /limit/],
  ['a limit of 0', { limit: '0' }, /limit/],
  ['a limit over 100', { limit: '101' }, /limit/],
  ['a negative offset', { offset: '-1' }, /offset/],
]) {
  test(`API answers 400 for ${name}`, async () => {
    const { status, body } = await callApi(query);
    assert.equal(status, 400);
    assert.equal(body.success, false);
    assert.match(body.message, message);
  });
}

test('GET /api/audit-logs is refused for staff and allowed for admins and the super admin', async () => {
  let role;
  const app = express();
  app.use((req, res, next) => { req.user = { id: ids.user, role, location_id: ids.storeA }; next(); }); // stands in for authenticate
  app.use('/api/audit-logs', auditRoute);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const statusFor = async (r) => { role = r; return (await fetch(`http://127.0.0.1:${server.address().port}/api/audit-logs?limit=1`)).status; };
    assert.equal(await statusFor('staff'), 403);
    assert.equal(await statusFor('admin'), 200);
    assert.equal(await statusFor('super_admin'), 200);
  } finally {
    server.close();
  }
});
