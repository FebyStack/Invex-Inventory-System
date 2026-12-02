const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { DB, rebuild, seed, connect } = require('./setup');

Object.assign(process.env, {
  NODE_ENV: 'test', JWT_SECRET: 'local-forecast-test-secret-at-least-32-characters',
  DATABASE_URL: '', SUPABASE_DB_URL: '', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '',
  SUPABASE_SERVICE_ROLE_KEY: '', DB_HOST: DB.host, DB_PORT: String(DB.port),
  DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', DB_SSL_CA: '', GROQ_API_KEY: '',
});

const app = require('../../backend/src/app');
const config = require('../../backend/src/config/env');
const { pool } = require('../../backend/src/config/db');
const { GROQ_URL } = require('../../backend/services/forecastAiService');
const { assertLocal, seedDemo, clearDemo } = require('../../scripts/seed-demo-history');

let db, ids, server, base;
const auth = (role = 'super_admin', location_id = null) => jwt.sign(
  { id: ids.user, username: 'tester', role, location_id }, config.jwt.secret,
);

function request(path, { token = auth(), body } = {}) {
  return fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function addOrder(location, product, quantity, daysAgo, type = 'OUT') {
  const { rows: [order] } = await db.query(`
    INSERT INTO invex.orders (order_type, user_id, source_location_id, destination_location_id, order_date)
    VALUES ($4::varchar, $1,  CASE WHEN $4::varchar = 'OUT' THEN $2::int END,
                     CASE WHEN $4::varchar = 'IN' THEN $2::int END, CURRENT_DATE - $3::int)
    RETURNING id
  `, [ids.user, location, daysAgo, type]);
  await db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 10)',
    [order.id, product, quantity]);
}

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  await db.query(`
    UPDATE invex.product_stock SET location_sku = CASE
      WHEN product_id = $3 AND location_id = $1 THEN 'W-A'
      WHEN product_id = $3 AND location_id = $2 THEN 'W-B'
      WHEN product_id = $4 AND location_id = $1 THEN 'G-A'
      WHEN product_id = $5 AND location_id = $1 THEN 'E-A'
    END
  `, [ids.storeA, ids.storeB, ids.widget, ids.gadget, ids.empty]);
  await addOrder(ids.storeA, ids.widget, 28, 13);
  await addOrder(ids.storeA, ids.widget, 99, 3, 'IN');
  await addOrder(ids.storeB, ids.widget, 14, 13);
  await addOrder(ids.storeA, ids.empty, 28, 13);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await pool.end();
  if (db) await db.end();
});

test('forecast calculates by location and handles zero stock and missing history', async () => {
  const response = await request('/forecast');
  assert.equal(response.status, 200);
  const { data, count, horizon, ai_configured } = await response.json();
  assert.equal(count, 4);
  assert.equal(horizon, 30);
  assert.equal(ai_configured, false);
  assert.equal(data[0].sku, 'E-A');
  assert.equal(data[0].days_left, 0);
  assert.equal(data[0].suggested_reorder, 60);
  assert.equal(data.at(-1).avg_daily_usage, null);
  const widget = data.find(row => row.sku === 'W-A');
  assert.equal(widget.avg_daily_usage, 2);
  assert.equal(widget.days_left, 5);
  assert.equal(widget.suggested_reorder, 50);
  assert.match(widget.runs_out_on, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(data.find(row => row.sku === 'W-B').avg_daily_usage, 1);
});

test('API and exports enforce location scope and validate the horizon', async () => {
  const staff = auth('staff', ids.storeA);
  assert.equal((await request('/forecast', { token: null })).status, 401);
  assert.equal((await request('/forecast', { token: auth('staff') })).status, 403);
  assert.equal((await request(`/forecast?location_id=${ids.storeB}`, { token: staff })).status, 403);
  for (const horizon of ['31', '30abc', '7&horizon=30']) {
    assert.equal((await request(`/forecast?horizon=${horizon}`)).status, 400);
  }
  const csv = await request('/export/forecast?format=csv', { token: staff });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /forecast-Store-A\.csv/);
  const body = await csv.text();
  assert.match(body, /W-A/);
  assert.doesNotMatch(body, /W-B/);
  const xlsx = await request('/export/forecast?format=xlsx');
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  await xlsx.arrayBuffer();
});

test('AI summary is optional, validates responses, saves once and enforces cooldown', async () => {
  assert.equal((await request('/forecast/summary', { body: {} })).status, 503);
  assert.equal((await (await request('/forecast/summary')).json()).data, null);
  const original = global.fetch;
  let content = ' ';
  let calls = 0;
  config.groq.apiKey = 'stub';
  global.fetch = (url, init) => {
    if (url !== GROQ_URL) return original(url, init);
    calls++;
    const { messages } = JSON.parse(init.body);
    const { products } = JSON.parse(messages[1].content);
    assert.equal(products[0].sku, 'E-A');
    assert.equal(products.some(row => row.sku === 'G-A'), false);
    assert.equal('unit_price' in products[0], false);
    return Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
  };

  try {
    const body = { location_id: ids.storeA, horizon: 30 };
    const denied = await request('/forecast/summary', { token: auth('staff', ids.storeA), body: { location_id: ids.storeB } });
    assert.equal(denied.status, 403);
    assert.equal(calls, 0);
    const blank = await request('/forecast/summary', { body });
    assert.equal(blank.status, 502);
    assert.equal((await blank.json()).code, 'AI_UNAVAILABLE');
    content = 'Reorder EMPTY.';
    const results = await Promise.all([request('/forecast/summary', { body }), request('/forecast/summary', { body })]);
    assert.deepEqual(results.map(response => response.status).sort(), [200, 429]);
    for (const response of results) assert.equal((await response.json()).data.summary, content);
    const cached = await request(`/forecast/summary?location_id=${ids.storeA}`);
    assert.equal((await cached.json()).data.summary, content);
    const repeat = await request('/forecast/summary', { body });
    assert.equal(repeat.status, 429);
    assert.equal((await repeat.json()).data.summary, content);
    assert.equal((await (await request('/forecast/summary')).json()).data, null);
    const { rows: [audit] } = await db.query("SELECT count(*)::int AS count FROM invex.activity_logs WHERE action = 'FORECAST_SUMMARY'");
    assert.equal(audit.count, 1);
  } finally {
    global.fetch = original;
    config.groq.apiKey = '';
  }
});

test('demo history is confined to local copies and leaves stock quantities unchanged', async () => {
  assert.throws(() => assertLocal({ host: 'example.com', database: 'invex_demo' }));
  assert.throws(() => assertLocal({ host: '127.0.0.1', database: 'inventory_db' }));
  const total = async () => (await db.query('SELECT sum(quantity) FROM invex.product_stock')).rows[0].sum;
  const initial = await total();
  await db.query('BEGIN');
  try {
    const demo = await seedDemo(db, { days: 15 });
    assert.ok(demo.orders > 0);
    assert.equal((await seedDemo(db, { days: 15 })).orders, 0);
    assert.equal(await total(), initial);
    assert.equal(await clearDemo(db), demo.orders);
    assert.equal(await clearDemo(db), 0);
    assert.equal(await total(), initial);
  } finally {
    await db.query('ROLLBACK');
  }
});
