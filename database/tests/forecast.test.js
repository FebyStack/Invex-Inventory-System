const { before, after, test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { DB, rebuild, seed, setStock, signIn, addUser, connect } = require('./setup');

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: '', SUPABASE_DB_URL: '', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '',
  SUPABASE_SERVICE_ROLE_KEY: '', DB_HOST: DB.host, DB_PORT: String(DB.port),
  DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', DB_SSL_CA: '', GROQ_API_KEY: '',
});

const app = require('../../backend/src/app');
const config = require('../../backend/src/config/env');
const { pool } = require('../../backend/src/config/db');
const { TIMEOUT_MS } = require('../../backend/services/groqClient');
const ai = require('../../backend/services/forecastAiService');
const { assertLocal, seedDemo, clearDemo } = require('../../scripts/seed-demo-history');

let db, ids, server, base, tokens;

function request(path, { token = tokens.admin, body } = {}) {
  return fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// daysAgo counts back from today's Asia/Manila date, the day the forecast counts from (noon, so no time zone edge).
async function addOrder(location, product, quantity, daysAgo, type = 'OUT') {
  const { rows: [order] } = await db.query(`
    INSERT INTO invex.orders (order_type, user_id, source_location_id, destination_location_id, order_date)
    VALUES ($4::varchar, $1,  CASE WHEN $4::varchar = 'OUT' THEN $2::int END,
                     CASE WHEN $4::varchar = 'IN' THEN $2::int END,
                     ((now() AT TIME ZONE 'Asia/Manila')::date - $3::int + time '12:00')
                       AT TIME ZONE 'Asia/Manila' AT TIME ZONE current_setting('TimeZone'))
    RETURNING id
  `, [ids.user, location, daysAgo, type]);
  const { rows: [item] } = await db.query(
    'INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 10) RETURNING id',
    [order.id, product, quantity]);
  return { order: order.id, item: item.id };
}

// Runs work inside a transaction that is always rolled back, so the shared fixture rows stay as they are.
async function rolledBack(work) {
  await db.query('BEGIN');
  try {
    await work();
  } finally {
    await db.query('ROLLBACK');
  }
}

const gadgetA = async (historyDays) => (await db.query(`
  SELECT invex.fn_avg_daily_usage($1, $2${historyDays ? ', $3' : ''})::float8 AS usage,
         (SELECT trend FROM invex.vw_stock_forecast WHERE product_id = $1 AND location_id = $2) AS trend
`, [ids.gadget, ids.storeA, ...(historyDays ? [historyDays] : [])])).rows[0];

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
  await db.query("UPDATE invex.products SET sku = CASE id WHEN $1 THEN 'W-1' WHEN $2 THEN 'G-1' WHEN $3 THEN 'E-1' END",
    [ids.widget, ids.gadget, ids.empty]);
  await setStock(db, ids.widget, ids.storeB, 0);
  await setStock(db, ids.empty, ids.storeA, 0);
  tokens = {
    admin: await signIn(db, ids.admin),
    staff: await signIn(db, await addUser(db, 'staff-a', 'staff', ids.storeA)),
  };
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
  assert.equal(data[0].sku, 'E-1');
  assert.equal(data[0].days_left, 0);
  assert.equal(data[0].suggested_reorder, 60);
  assert.equal(data.at(-1).avg_daily_usage, null);
  const widget = data.find(row => row.sku === 'W-1' && row.location_id === ids.storeA);
  assert.equal(widget.avg_daily_usage, 2);
  assert.equal(widget.days_left, 5);
  assert.equal(widget.suggested_reorder, 50);
  assert.match(widget.runs_out_on, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(data.find(row => row.sku === 'W-1' && row.location_id === ids.storeB).avg_daily_usage, 1);
});

test('expired pieces cannot be used: the forecast counts without them and names them apart', async () => {
  const lot = (await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
    VALUES ($1, $2, 'PAST', 6, (now() AT TIME ZONE 'Asia/Manila')::date - 1) RETURNING id`, [ids.widget, ids.storeA])).rows[0].id;
  const row = (await (await request(`/forecast?location_id=${ids.storeA}`)).json()).data.find(r => r.sku === 'W-1');
  assert.deepEqual([row.on_hand, row.expired, row.usable, row.days_left, row.suggested_reorder], [10, 6, 4, 2, 56]);
  const idle = (await (await request('/forecast')).json()).data.filter((r) => !r.avg_daily_usage);
  assert.ok(idle.length > 0);
  for (const r of idle) assert.deepEqual([r.days_left, r.runs_out_on], [null, null], 'nothing is used: it does not run out');
  const csv = await (await request(`/export/forecast?format=csv&location_id=${ids.storeA}`)).text();
  assert.match(csv.split('\r\n')[0], /,on_hand,expired,used_per_day,/);
  assert.match(csv, /W-1,.*,10,6,2,2,/);
  await db.query('DELETE FROM invex.product_batches WHERE id = $1', [lot]);
});

test('very large and very slow stock still has a forecast', async () => {
  await setStock(db, ids.widget, ids.storeA, 2147483647);
  const sold = await addOrder(ids.storeA, ids.widget, 2147483647, 1);
  const again = await addOrder(ids.storeA, ids.widget, 2147483647, 2);
  const row = async (horizon) => {
    const response = await request(`/forecast?horizon=${horizon}`);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).data.find(r => r.sku === 'W-1' && r.location_id === ids.storeA);
  };
  assert.equal((await row(90)).suggested_reorder, Math.ceil((2 * 2147483647 + 28) / 14 * 90) - 2147483647);
  await db.query('UPDATE invex.orders SET is_deleted = TRUE WHERE id = ANY($1)', [[sold.order, again.order]]);
  await db.query('UPDATE invex.order_items SET quantity = 1 WHERE order_id IN (SELECT id FROM invex.orders WHERE source_location_id = $1 AND NOT is_deleted) AND product_id = $2', [ids.storeA, ids.widget]);
  assert.match((await row(30)).runs_out_on, /^\d{4}-/);
  await db.query('UPDATE invex.order_items SET quantity = 28 WHERE order_id IN (SELECT id FROM invex.orders WHERE source_location_id = $1 AND NOT is_deleted) AND product_id = $2', [ids.storeA, ids.widget]);
  await setStock(db, ids.widget, ids.storeA, 10);
});

test('API and exports need analytics.view, keep to the chosen site and validate the horizon', async () => {
  assert.equal((await request('/forecast', { token: null })).status, 401);
  // Staff do not see forecasts, not even their own site's.
  for (const path of ['/forecast', `/forecast?location_id=${ids.storeA}`, '/export/forecast?format=csv']) {
    assert.equal((await request(path, { token: tokens.staff })).status, 403, path);
  }
  for (const horizon of ['31', '30abc', '7&horizon=30']) {
    assert.equal((await request(`/forecast?horizon=${horizon}`)).status, 400);
  }
  const csv = await request(`/export/forecast?format=csv&location_id=${ids.storeA}`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /forecast-Store-A\.csv/);
  const body = await csv.text();
  assert.match(body, /W-1/);
  assert.doesNotMatch(body, /Store B/);
  const xlsx = await request('/export/forecast?format=xlsx');
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  await xlsx.arrayBuffer();
});

test('AI summary is optional, validates responses, saves once and enforces cooldown', async () => {
  assert.equal((await request('/forecast/summary', { body: {} })).status, 503);
  assert.equal((await (await request('/forecast/summary')).json()).data, null);
  const { rows: [{ today }] } = await db.query("SELECT to_char((now() AT TIME ZONE 'Asia/Manila')::date, 'YYYY-MM-DD') AS today");
  const original = global.fetch;
  let content = ' ';
  let calls = 0;
  config.groq.apiKey = 'stub';
  global.fetch = (url, init) => {
    if (url !== config.groq.url) return original(url, init);
    calls++;
    const { messages } = JSON.parse(init.body);
    const { products } = JSON.parse(messages[1].content);
    assert.equal(products[0].sku, 'E-1');
    assert.equal(products.some(row => row.sku === 'G-1'), false);
    assert.equal(JSON.parse(messages[1].content).today, today);
    assert.equal('unit_price' in products[0], false);
    return Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
  };

  try {
    const body = { location_id: ids.storeA, horizon: 30 };
    const denied = await request('/forecast/summary', { token: tokens.staff, body: { location_id: ids.storeA } });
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

test('trend stays null until there are 28 days of history', async () => {
  await rolledBack(async () => {
    for (let day = 0; day < 20; day++) await addOrder(ids.storeA, ids.gadget, 1, day);
    assert.deepEqual(await gadgetA(), { usage: 1, trend: null });
    for (let day = 20; day < 28; day++) await addOrder(ids.storeA, ids.gadget, 1, day);
    assert.deepEqual(await gadgetA(), { usage: 1, trend: 'steady' });
    const { rows } = await db.query('SELECT trend FROM invex.vw_stock_forecast WHERE product_id = $1', [ids.widget]);
    assert.ok(rows.every(row => row.trend === null), 'widget has 14 days of history');
  });
});

test('usage counts at most the last 90 days, or p_history_days', async () => {
  await rolledBack(async () => {
    await addOrder(ids.storeA, ids.gadget, 1000, 200);
    await addOrder(ids.storeA, ids.gadget, 90, 0);
    assert.equal((await gadgetA()).usage, 1);
    assert.equal((await gadgetA(30)).usage, 3);
  });
});

test('soft-deleted orders and order items are not demand', async () => {
  await rolledBack(async () => {
    await addOrder(ids.storeA, ids.gadget, 28, 13);
    const order = await addOrder(ids.storeA, ids.gadget, 500, 5);
    const item = await addOrder(ids.storeA, ids.gadget, 700, 4);
    await db.query('UPDATE invex.orders SET is_deleted = true WHERE id = $1', [order.order]);
    await db.query('UPDATE invex.order_items SET is_deleted = true WHERE id = $1', [item.item]);
    assert.equal((await gadgetA()).usage, 2);
  });
});

test('the Groq request is capped at 30 rows of allowed fields and the reply at 1,500 characters', async () => {
  const rows = Array.from({ length: 35 }, (_, i) => ({
    product_id: i, product_name: `P${i}`, sku: `S${i}`, unit_of_measure: 'pcs', location_id: 1,
    location_name: 'Store A', on_hand: 10, expired: 4, usable: 6, low_level: 5, avg_daily_usage: 1, days_left: 35 - i,
    runs_out_on: '2026-12-31', suggested_reorder: 20, trend: null, unit_price: 99,
  }));
  const original = global.fetch;
  let body;
  config.groq.apiKey = 'stub';
  global.fetch = (url, init) => {
    body = JSON.parse(init.body);
    return Promise.resolve(Response.json({ choices: [{ message: { content: `  ${'x'.repeat(2000)}  ` } }] }));
  };
  try {
    const { summary, model } = await ai.generate(rows, 30, 'Store A', '2026-12-04');
    assert.equal(summary, 'x'.repeat(1500));
    assert.equal(model, config.groq.forecastModel);
    assert.equal(body.model, config.groq.forecastModel);
    assert.equal(body.max_tokens, 400);
    const input = JSON.parse(body.messages[1].content);
    assert.deepEqual(Object.keys(input), ['location', 'horizon_days', 'today', 'products']);
    assert.equal(input.today, '2026-12-04');
    assert.equal(input.products.length, 30);
    assert.equal(input.products[0].sku, 'S34');
    assert.equal(input.products[0].on_hand, 6, 'only what can be used');
    assert.deepEqual(Object.keys(input.products[0]).sort(), ['days_left', 'name', 'on_hand', 'runs_out_on', 'sku',
      'suggested_reorder', 'trend', 'unit', 'used_per_day']);
  } finally {
    global.fetch = original;
    config.groq.apiKey = '';
  }
});

test('Groq 429 is AI_BUSY; a 500 or a timeout is AI_UNAVAILABLE', async () => {
  const rows = [{ product_name: 'P', sku: 'S', avg_daily_usage: 1, days_left: 3, trend: null }];
  const original = global.fetch;
  config.groq.apiKey = 'stub';
  const failsWith = (code) => (error) => error.extra.code === code;
  try {
    global.fetch = () => Promise.resolve(Response.json({ error: { message: 'rate limit' } }, { status: 429 }));
    await assert.rejects(ai.generate(rows, 30, 'Store A', '2026-12-04'), failsWith('AI_BUSY'));
    global.fetch = () => Promise.resolve(Response.json({ error: { message: 'boom' } }, { status: 500 }));
    await assert.rejects(ai.generate(rows, 30, 'Store A', '2026-12-04'), failsWith('AI_UNAVAILABLE'));
    mock.timers.enable({ apis: ['setTimeout'] });
    global.fetch = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
    const pending = ai.generate(rows, 30, 'Store A', '2026-12-04');
    mock.timers.tick(TIMEOUT_MS);
    await assert.rejects(pending, failsWith('AI_UNAVAILABLE'));
  } finally {
    mock.timers.reset();
    global.fetch = original;
    config.groq.apiKey = '';
  }
});

test('the summary uses plain hyphens and quotes, and the default model is a current one', async () => {
  assert.notEqual(config.groq.forecastModel, 'llama-3.3-70b-versatile'); // retired by Groq; every call would fail
  const rows = [{ product_id: 1, product_name: 'Hotdog', sku: 'L1‑01‑005', unit_of_measure: 'pcs', location_id: 1,
    location_name: 'Store A', on_hand: 1, expired: 0, usable: 1, low_level: 10, avg_daily_usage: 0.8, days_left: 1,
    runs_out_on: '2026-12-05', suggested_reorder: 24, trend: null }];
  const original = global.fetch;
  config.groq.apiKey = 'stub';
  global.fetch = () => Promise.resolve(Response.json({ choices: [{ message: { content: 'Hotdog runs out on 2026‑12‑05 (it’s low).' } }] }));
  try {
    const { summary } = await ai.generate(rows, 30, 'Store A', '2026-12-04');
    assert.equal(summary, "Hotdog runs out on 2026-12-05 (it's low).");
  } finally {
    global.fetch = original;
    config.groq.apiKey = '';
  }
});
