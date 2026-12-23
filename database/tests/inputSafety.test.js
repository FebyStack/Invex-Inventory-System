// A site number is read one way before any route, a transfer opens only for the sites it touches, and exported text
// never runs in a spreadsheet.
// Drives the real Express app on a local port; no database rows needed. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { DB } = require('./setup');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', NOTIF_SCAN_INTERVAL_MS: '0',
});
const { pool } = require('../../backend/src/config/db');
const app = require('../../backend/src/app');
const { siteIds } = require('../../backend/middleware/siteIds');
const { toCSV } = require('../../backend/src/utils/csvHelper');

let server;
before(() => new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); }));
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

// PostgreSQL reads '1_0' as 10, JavaScript's parseInt reads 1.
const BAD = ['1_0', '1x', '1.5', '0x1', '1e1', ' 1', '-1', '0', 0, -1, 1.5, true, [1], { id: 1 }, '99999999999', 1e21];

test('the app refuses an unusual site number before any route, signed in or not', async () => {
  const call = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return [res.status, (await res.json()).code];
  };
  for (const key of ['location_id', 'from_location_id', 'to_location_id', 'source_location_id', 'destination_location_id']) {
    assert.deepEqual(await call('POST', '/adjustments', { [key]: '1_0' }), [400, 'INVALID_SITE'], key);
    assert.deepEqual(await call('GET', `/transfers?${key}=1_0`), [400, 'INVALID_SITE'], key);
  }
  assert.deepEqual(await call('GET', '/transfers?location_id=1&location_id=10'), [400, 'INVALID_REQUEST']);
  assert.equal((await call('GET', '/transfers?location_id=1'))[0], 401); // a plain number goes on to the sign-in check
});

test('a site number is digits only, in the body and in the query', () => {
  const run = (req) => {
    let answer = 'next';
    const res = { status: (status) => ({ json: ({ code }) => { answer = [status, code]; } }) };
    siteIds(req, res, () => {});
    return answer;
  };
  for (const bad of BAD) {
    for (const part of ['body', 'query']) assert.deepEqual(run({ [part]: { location_id: bad } }), [400, 'INVALID_SITE'], JSON.stringify(bad));
  }
  const req = { body: { location_id: '7', to_location_id: 8, notes: '1_0' }, query: { location_id: '', from_location_id: '09' } };
  assert.equal(run(req), 'next');
  assert.deepEqual(req, { body: { location_id: 7, to_location_id: 8, notes: '1_0' }, query: { location_id: '', from_location_id: 9 } });
  for (const body of [undefined, null, {}, { location_id: null }, []]) assert.equal(run({ body }), 'next');
});

test('a transfer opens by its number only for the sites it touches', async () => {
  const transferModel = require('../../backend/models/transferModel');
  const { getTransferById } = require('../../backend/controllers/transferController');
  const saved = transferModel.getTransferById;
  transferModel.getTransferById = async () => ({ id: 5, from_location_id: 1, to_location_id: 2 });
  const open = async (user) => {
    let status = 200;
    const res = { status(code) { status = code; return this; }, json: () => status };
    await getTransferById({ user, params: { id: '5' }, query: {} }, res, (err) => { throw err; });
    return status;
  };
  try {
    assert.equal(await open({ role: 'staff', location_id: 1 }), 200);
    assert.equal(await open({ role: 'staff', location_id: 2 }), 200);
    assert.equal(await open({ role: 'staff', location_id: 3 }), 404); // the same answer as for a number that does not exist
    assert.equal(await open({ role: 'super_admin', location_id: null }), 200);
  } finally {
    transferModel.getTransferById = saved;
  }
});

test('exported text never runs as a formula in a spreadsheet, and numbers stay numbers', () => {
  for (const name of ['=1+1', '+1', '-1+2', '@SUM(A1)', '\t=1']) assert.equal(toCSV([{ name }]).split('\r\n')[1], `"'${name}"`);
  assert.equal(toCSV([{ name: '=1+\n1' }]), `name\r\n"'=1+\n1"`);
  assert.equal(toCSV([{ name: 'Gauze', change: -5 }]).split('\r\n')[1], 'Gauze,-5');
});
