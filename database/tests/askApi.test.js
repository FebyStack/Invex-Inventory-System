// GET and POST /api/ask over HTTP (the real Express app on a local port) against the throwaway test database,
// with Groq stubbed at fetch. Run: pnpm test
const { test, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { DB, ASK_DB, rebuild, seed, connect } = require('./setup');
const { arrange } = require('./askFixture');

// Point the backend's pool at invex_test and use the backend's own JWTs. Values already in process.env win over backend/.env.
Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', ASK_DB_USER: ASK_DB.user, ASK_DB_PASSWORD: ASK_DB.password, SUPABASE_URL: '', SUPABASE_SECRET_KEY: '',
});
const jwt = require('jsonwebtoken');
const { pool } = require('../../backend/src/config/db');
const config = require('../../backend/src/config/env');
const app = require('../../backend/src/app');
const model = require('../../backend/models/askModel');
const { line } = require('../../backend/services/askText');
const { resetRateLimit, RATE_LIMIT } = require('../../backend/controllers/askController');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

const realFetch = globalThis.fetch;
let db;
let ids;
let server;
let base;
let savedKey;

before(async () => {
  rebuild();
  db = await connect();
  ids = await arrange(db, await seed(db));
  savedKey = config.groq.apiKey;
  config.groq.apiKey = 'test-key';
  config.supabase.url = '';
  config.supabase.secretKey = '';
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  config.groq.apiKey = savedKey;
  await new Promise((resolve) => server.close(resolve));
  await db?.end();
  await pool.end();
});

// Groq stub: queued replies answer successive calls; anything not aimed at Groq goes to the real fetch.
let queue;
let bodies;
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const groq = (...replies) => queue.push(...replies);
const text = (s) => reply(200, { choices: [{ message: { content: s } }] });
const tool = (name, args) => reply(200, { choices: [{ message: { content: null,
  tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] });

beforeEach(async () => {
  queue = [];
  bodies = [];
  resetRateLimit();
  mock.method(globalThis, 'fetch', async (url, init) => {
    if (!String(url).includes('groq')) return realFetch(url, init);
    bodies.push(JSON.parse(init.body));
    return queue.shift() ?? reply(500, {});
  });
  await db.query('DELETE FROM invex.ask_history');
  await db.query(`DELETE FROM invex.activity_logs WHERE action = 'ASK'`);
});
afterEach(() => mock.restoreAll());

const people = () => ({
  staff: { id: ids.staffa, username: 'staffa', role: 'staff', location_id: ids.storeA },
  sub: { id: ids.suba, username: 'suba', role: 'sub_admin', location_id: ids.storeA },
  boss: { id: ids.user, username: 'tester', role: 'super_admin', location_id: null },
  none: { id: ids.nolocation, username: 'nolocation', role: 'staff', location_id: null },
});
const tokenOf = (who) => jwt.sign(people()[who], config.jwt.secret);
const api = async (method, who, body) => {
  const res = await realFetch(`${base}/api/ask`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tokenOf(who)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const post = (who, body) => api('POST', who, body);
const noRoute = () => groq(text('no'));

test('needs a token', async () => {
  assert.equal((await api('GET')).status, 401);
  assert.equal((await post(null, { question: 'what is low?' })).status, 401);
});

test('staff with no location get 403 NO_LOCATION_ASSIGNMENT', async () => {
  for (const r of [await api('GET', 'none'), await post('none', { question: 'what is low?' })]) {
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'NO_LOCATION_ASSIGNMENT');
  }
  assert.equal(bodies.length, 0);
});

test('GET /api/ask returns my five newest questions and nobody else\'s', async () => {
  const save = (userId, question) => model.remember(userId, {
    norm: model.normalizeQuestion(question), question, tool: 'low_stock', params: {}, rowsHash: 'h', answer: null });
  for (let i = 1; i <= 6; i += 1) await save(ids.staffa, `staff question ${i}`);
  await save(ids.suba, 'someone else asked this');
  const { status, body } = await api('GET', 'staff');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body.data).sort(), ['ai_configured', 'recent']);
  assert.equal(body.data.ai_configured, true);
  assert.deepEqual(body.data.recent, [6, 5, 4, 3, 2].map((i) => `staff question ${i}`));
  assert.equal(bodies.length, 0);
  config.groq.apiKey = '';
  try {
    assert.equal((await api('GET', 'staff')).body.data.ai_configured, false);
  } finally {
    config.groq.apiKey = 'test-key';
  }
});

test('the question must be 1 to 300 characters of text', async () => {
  for (const question of ['', '   ', 'x'.repeat(301), 123, {}, undefined]) {
    const r = await post('staff', question === undefined ? {} : { question });
    assert.equal(r.status, 400, JSON.stringify(question));
    assert.equal(r.body.success, false);
    assert.equal(r.body.message, 'Ask a question of up to 300 characters.');
    assert.equal(r.body.code, 'ASK_INVALID_QUESTION');
  }
  assert.equal((await post('staff', undefined)).status, 400);
  assert.equal(bodies.length, 0);
  noRoute();
  assert.equal((await post('staff', { question: 'x'.repeat(300) })).status, 200);
});

test('a question of only punctuation is 400 and saves nothing', async () => {
  const r = await post('staff', { question: '?!... --' });
  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'Ask a question of up to 300 characters.');
  assert.equal(bodies.length, 0);
  assert.equal((await db.query('SELECT count(*) FROM invex.ask_history')).rows[0].count, '0');
});

test('with no key, 10 questions get 503, the 11th gets 429, and a 429 writes no log row', async () => {
  config.groq.apiKey = '';
  try {
    for (let i = 0; i < RATE_LIMIT; i += 1) {
      const r = await post('staff', { question: 'what is low?' });
      assert.equal(r.status, 503);
      assert.equal(r.body.code, 'AI_NOT_CONFIGURED');
      assert.equal(r.body.message, line('ai_off', 'en'));
    }
    assert.equal((await askRows(RATE_LIMIT)).length, RATE_LIMIT);
    const limited = await post('staff', { question: 'unsa ang low stock?' });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, 'ASK_RATE_LIMITED');
    assert.equal(limited.body.message, line('rate_limited', 'ceb', { s: limited.body.retry_after_seconds }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await askRows(RATE_LIMIT)).length, RATE_LIMIT);
  } finally {
    config.groq.apiKey = 'test-key';
  }
});

test('no key is 503 even for a remembered question', async () => {
  groq(tool('low_stock', {}));
  assert.equal((await post('staff', { question: 'what is low?' })).status, 200);
  config.groq.apiKey = '';
  try {
    const r = await post('staff', { question: 'what is low?' });
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'AI_NOT_CONFIGURED');
  } finally {
    config.groq.apiKey = 'test-key';
  }
});

test('answers over HTTP with the outcome, language and memory flag', async () => {
  groq(tool('low_stock', {}));
  const r = await post('staff', { question: 'what is low?' });
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.deepEqual(Object.keys(r.body.data).sort(),
    ['aiWritten', 'answer', 'columns', 'lang', 'outcome', 'remembered', 'rows', 'source', 'truncated', 'via']);
  assert.equal(r.body.data.answer, '1 product is below reorder level at Store A. Lowest: GADGET, with 5 left. Order na bay.');
  assert.equal(r.body.data.via, 'rule');
  assert.equal(bodies.length, 0);
  assert.equal(r.body.data.outcome, 'answered');
  assert.equal(r.body.data.lang, 'en');
  assert.equal(r.body.data.remembered, false);
  assert.equal(r.body.data.source.tool, 'low_stock');
  assert.ok(r.body.data.rows.some((row) => row.product_name === 'GADGET'));
  const again = await post('staff', { question: 'What is low??' });
  assert.equal(again.body.data.remembered, true);
  assert.equal(again.body.data.answer, r.body.data.answer);
});

test('the eleventh question in 5 minutes is 429, with a Bisaya message for a Bisaya question', async () => {
  for (let i = 0; i < RATE_LIMIT; i += 1) {
    noRoute();
    assert.equal((await post('staff', { question: `unsa ang low stock ${i}?` })).status, 200);
  }
  const before = bodies.length;
  const r = await post('staff', { question: 'unsa ang low stock?' });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'ASK_RATE_LIMITED');
  assert.equal(r.body.success, false);
  assert.ok(r.body.retry_after_seconds >= 1 && r.body.retry_after_seconds <= 300);
  assert.equal(r.body.message, line('rate_limited', 'ceb', { s: r.body.retry_after_seconds }));
  assert.equal(bodies.length, before);
  const english = await post('staff', { question: 'what is low?' });
  assert.equal(english.status, 429);
  assert.equal(english.body.message, line('rate_limited', 'en', { s: english.body.retry_after_seconds }));
  noRoute();
  assert.equal((await post('sub', { question: 'what is low?' })).status, 200);
});

test('bad questions are not counted against the limit', async () => {
  for (let i = 0; i < RATE_LIMIT + 2; i += 1) assert.equal((await post('staff', { question: '  ' })).status, 400);
  noRoute();
  assert.equal((await post('staff', { question: 'what is low?' })).status, 200);
});

test('one ASK row is logged per question', async () => {
  groq(tool('low_stock', {}));
  const r = await post('staff', { question: 'what is low?' });
  assert.equal(r.status, 200);
  let rows = [];
  for (let i = 0; i < 20 && rows.length === 0; i += 1) {
    rows = (await db.query(`SELECT * FROM invex.activity_logs WHERE action = 'ASK'`)).rows;
    if (rows.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.user_id, ids.staffa);
  assert.equal(row.entity_type, 'ask');
  assert.equal(row.location_id, ids.storeA);
  const details = JSON.parse(row.details);
  assert.equal(details.question, 'what is low?');
  assert.equal(details.tool, 'low_stock');
  assert.equal(details.outcome, 'answered');
  assert.equal(details.lang, 'en');
  assert.equal(details.remembered, false);
  assert.equal(details.rows, r.body.data.rows.length);
  assert.ok(!row.details.includes('Order na bay'));
});

test('the log carries the location the query ran with', async () => {
  groq(tool('low_stock', { location: 'Store B' }));
  const r = await post('boss', { question: 'what is low at Store B?' });
  assert.equal(r.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const [row] = (await db.query(`SELECT * FROM invex.activity_logs WHERE action = 'ASK'`)).rows;
  assert.equal(row.location_id, ids.storeB);
});

test('history from the browser is accepted and bounded', async () => {
  const huge = 'x'.repeat(2000); // ten of them stay under the JSON body limit
  const history = Array.from({ length: 10 }, () => ({ question: huge, tool: 'low_stock', params: { product: huge }, answer: huge }));
  noRoute();
  const r = await post('staff', { question: 'and now?', history });
  assert.equal(r.status, 200);
  assert.ok(JSON.stringify(bodies[0]).length < 20000);
});

test('Groq being busy is 503 AI_BUSY in the question\'s language', async () => {
  groq(reply(429, {}));
  const r = await post('staff', { question: 'unsa may kulang diri?' });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'AI_BUSY');
  assert.equal(r.body.message, line('ai_busy', 'ceb'));
});

test('Groq being down is 502 AI_UNAVAILABLE', async () => {
  groq(reply(500, {}));
  const r = await post('staff', { question: 'anything to reorder?' });
  assert.equal(r.status, 502);
  assert.equal(r.body.code, 'AI_UNAVAILABLE');
  assert.equal(r.body.message, line('ai_unavailable', 'en'));
});

test('a bad question answers in the language of the question, with a code', async () => {
  const long = await post('staff', { question: 'unsa ang low stock '.repeat(20) });
  assert.equal(long.status, 400);
  assert.equal(long.body.code, 'ASK_INVALID_QUESTION');
  assert.equal(long.body.message, 'Pangutana og hangtod 300 ka letra.');
  const english = await post('staff', { question: '?!' });
  assert.equal(english.body.message, 'Ask a question of up to 300 characters.');
});

test('a question padded with spaces past 300 is trimmed once and remembered', async () => {
  const core = 'q'.repeat(290);
  groq(tool('low_stock', {}), tool('low_stock', {}));
  const r = await post('staff', { question: `${' '.repeat(15)}${core}${' '.repeat(15)}` });
  assert.equal(r.status, 200);
  assert.ok(bodies[0].messages.some((m) => m.role === 'user' && m.content === core));
  const rows = (await db.query('SELECT question FROM invex.ask_history')).rows;
  assert.deepEqual(rows.map((x) => x.question), [core]);
  const [row] = await askRows(1);
  assert.equal(JSON.parse(row.details).question, core);
});

const askRows = async (count) => {
  let rows = [];
  for (let i = 0; i < 20 && rows.length < count; i += 1) {
    rows = (await db.query(`SELECT * FROM invex.activity_logs WHERE action = 'ASK' ORDER BY id`)).rows;
    if (rows.length < count) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return rows;
};

test('failed questions are logged with their outcome and no rows', async () => {
  groq(reply(429, {}), reply(500, {}));
  assert.equal((await post('staff', { question: 'anything to reorder?' })).status, 503);
  assert.equal((await post('staff', { question: 'anything to reorder here?' })).status, 502);
  config.groq.apiKey = '';
  try {
    assert.equal((await post('staff', { question: 'what is low there?' })).status, 503);
  } finally {
    config.groq.apiKey = 'test-key';
  }
  const rows = await askRows(3);
  const failed = rows.map((r) => JSON.parse(r.details));
  assert.deepEqual(failed.map((d) => d.outcome), ['ai_busy', 'ai_unavailable', 'ai_off']);
  assert.ok(failed.every((d) => d.rows === 0 && d.tool === null && d.remembered === false));
});

test('failed AI questions give the rate-limit slot back', async () => {
  for (let i = 0; i < RATE_LIMIT; i += 1) {
    groq(reply(500, {}));
    assert.equal((await post('staff', { question: `reorder check ${i}?` })).status, 502);
  }
  noRoute();
  assert.equal((await post('staff', { question: 'what is low?' })).status, 200);
});

test('a refund removes the failed question\'s own slot, not the newest one', async () => {
  const realNow = Date.now.bind(Date);
  let offset = 0;
  mock.method(Date, 'now', () => realNow() + offset);
  let fail;
  groq(new Promise((resolve) => { fail = () => resolve(reply(500, {})); }));
  const first = post('staff', { question: 'first?' });
  while (bodies.length < 1) await new Promise((resolve) => setTimeout(resolve, 10));
  offset = 4 * 60 * 1000;
  for (let i = 0; i < RATE_LIMIT - 1; i += 1) {
    noRoute();
    assert.equal((await post('staff', { question: `later ${i}?` })).status, 200);
  }
  fail();
  assert.equal((await first).status, 502);
  offset = 5 * 60 * 1000 + 1000;
  noRoute();
  assert.equal((await post('staff', { question: 'after?' })).status, 200);
  assert.equal((await post('staff', { question: 'one more?' })).status, 429);
});

test('Groq being busy keeps the slot: 10 busy failures, then 429', async () => {
  for (let i = 0; i < RATE_LIMIT; i += 1) {
    groq(reply(429, {}));
    assert.equal((await post('staff', { question: `busy ${i}?` })).status, 503);
  }
  assert.equal((await post('staff', { question: 'busy again?' })).status, 429);
});

test('refunds are capped: 10 refunded failures, 10 more kept, then 429', async () => {
  for (let i = 0; i < RATE_LIMIT * 2; i += 1) {
    groq(reply(500, {}));
    assert.equal((await post('staff', { question: `down ${i}?` })).status, 502);
  }
  assert.equal((await post('staff', { question: 'down again?' })).status, 429);
});

// ---- accuracy: clarify, choice, retry ----

test('choice and retry must be well formed', async () => {
  const bad = [
    { choice: 'low_stock' }, { choice: [] }, { choice: null }, { choice: { tool: 5, params: {} } },
    { choice: { tool: 'low_stock' } }, { choice: { tool: 'low_stock', params: 'x' } }, { choice: { tool: 'low_stock', params: [] } },
    { choice: { tool: 'x'.repeat(51), params: {} } }, { retry: 'yes' }, { retry: 1 },
    { retry: true, choice: { tool: 'low_stock', params: {} } },
  ];
  for (const extra of bad) {
    const r = await post('staff', { question: 'anything to reorder?', ...extra });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(r.body.code, 'ASK_INVALID_CHOICE');
  }
  assert.equal(bodies.length, 0);
  noRoute();
  assert.equal((await post('staff', { question: 'hello there', retry: false })).status, 200);
});

test('a clarify reply carries the choices, and posting one answers with no Groq call', async () => {
  groq(tool('low_stock', {}), tool('stock_of_product', { product: 'gadget' }));
  const r = await post('staff', { question: 'gadget situation?' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.outcome, 'clarify');
  assert.equal(r.body.data.via, null);
  assert.deepEqual(r.body.data.choices, [
    { label: 'Low stock', tool: 'low_stock', params: {} },
    { label: 'Stock of gadget', tool: 'stock_of_product', params: { product: 'gadget' } },
  ]);
  const [, picked] = r.body.data.choices;
  const before = bodies.length;
  const answered = await post('staff', { question: 'gadget situation?', choice: { tool: picked.tool, params: picked.params } });
  assert.equal(bodies.length, before);
  assert.equal(answered.body.data.outcome, 'answered');
  assert.equal(answered.body.data.via, 'choice');
  assert.equal(answered.body.data.source.tool, 'stock_of_product');
  assert.ok(!('choices' in answered.body.data));
  const forged = await post('staff', { question: 'gadget situation?', choice: { tool: 'audit_changes', params: {} } });
  assert.equal(forged.status, 200);
  assert.equal(forged.body.data.outcome, 'cant_answer');
});

test('retry over HTTP asks again without the remembered pick, and the log carries via', async () => {
  assert.equal((await post('staff', { question: 'what is low?' })).body.data.via, 'rule');
  groq(tool('expiring_batches', {}), tool('expiring_batches', {}));
  const r = await post('staff', { question: 'what is low?', retry: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.via, 'checked');
  assert.equal(r.body.data.source.tool, 'expiring_batches');
  assert.ok(bodies[0].messages[0].content.includes('Not low_stock {}; the user said that was wrong.'));
  const rows = await askRows(2);
  assert.deepEqual(rows.map((row) => JSON.parse(row.details).via), ['rule', 'checked']);
});

test('retry over HTTP logs ASK_WRONG with the pick the overlay sent when memory has none', async () => {
  await db.query(`DELETE FROM invex.activity_logs WHERE action = 'ASK_WRONG'`);
  await db.query('DELETE FROM invex.ask_history');
  groq(tool('low_stock', {}), tool('low_stock', {}));
  const r = await post('staff', { question: 'hello there', retry: true, rejected: { tool: 'general_help', params: { x: 1 } } });
  assert.equal(r.status, 200);
  const rows = (await db.query(`SELECT details FROM invex.activity_logs WHERE action = 'ASK_WRONG'`)).rows;
  assert.deepEqual(rows.map((row) => JSON.parse(row.details)), [{ question: 'hello there', tool: 'general_help', params: {}, lang: 'en' }]);
});

test('an AI-written SQL answer: aiWritten and via over HTTP, sql only for a super admin, sql in every log row', async () => {
  const sql = 'SELECT product, on_hand FROM invex.ask_v_stock WHERE on_hand > 0 ORDER BY product LIMIT 50';
  const run = (who) => {
    groq(tool('query_data', {}), tool('query_data', {}), tool('run_sql', { sql }), tool('run_sql', { sql }), text('Here they are.'));
    return post(who, { question: 'which products have stock?' });
  };
  const s = await run('staff');
  assert.equal(s.status, 200);
  assert.equal(s.body.data.via, 'sql');
  assert.equal(s.body.data.aiWritten, true);
  assert.equal('sql' in s.body.data, false);
  const b = await run('boss');
  assert.equal(b.body.data.sql, sql);
  const rows = await askRows(2);
  assert.deepEqual(rows.map((row) => JSON.parse(row.details).sql), [sql, sql]);
  assert.ok(rows.every((row) => !row.details.includes('GADGET')));
});

test('a fixed answer says aiWritten: false over HTTP', async () => {
  const r = await post('staff', { question: 'what is low?' });
  assert.equal(r.body.data.aiWritten, false);
  assert.equal('sql' in r.body.data, false);
});
