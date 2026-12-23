require('./env');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../../backend/src/config/env');
const { chat, isConfigured, TIMEOUT_MS } = require('../../backend/services/groqClient');

const KEY = 'test-key-k';
let savedKey;
let fetchMock;

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const stub = (impl) => {
  fetchMock = mock.method(globalThis, 'fetch', impl);
  return fetchMock;
};
const ok = (message) => reply(200, { choices: [{ message }] });
const call = (name, args) => ({ function: { name, arguments: args } });
const args = { messages: [{ role: 'user', content: 'hi' }], max_tokens: 50, temperature: 0.1 };
const sentBody = () => JSON.parse(fetchMock.mock.calls[0].arguments[1].body);

beforeEach(() => {
  savedKey = config.groq.apiKey;
  config.groq.apiKey = KEY;
});
afterEach(() => {
  config.groq.apiKey = savedKey;
  mock.restoreAll();
  mock.timers.reset();
});

const rejectsWith = (promise, statusCode, code) =>
  assert.rejects(promise, (e) => {
    assert.equal(e.name, 'HttpError');
    assert.equal(e.statusCode, statusCode);
    assert.equal(e.extra.code, code);
    assert.ok(!e.message.includes(KEY) && !JSON.stringify(e.extra).includes(KEY));
    return true;
  });

test('no key throws AI_NOT_CONFIGURED without a request', async () => {
  config.groq.apiKey = '';
  stub(async () => ok({}));
  assert.equal(isConfigured(), false);
  await rejectsWith(chat(args), 503, 'AI_NOT_CONFIGURED');
  assert.equal(fetchMock.mock.calls.length, 0);
});

test('sends model, messages, temperature and max_tokens', async () => {
  stub(async () => ok({ content: 'x' }));
  await chat(args);
  const [url, init] = fetchMock.mock.calls[0].arguments;
  const body = sentBody();
  assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(body.model, config.groq.model);
  assert.deepEqual(body.messages, args.messages);
  assert.equal(body.temperature, 0.1);
  assert.equal(body.max_tokens, 50);
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.ok(init.signal);
});

test('asks gpt-oss models for low reasoning effort, other models not', async () => {
  const savedModel = config.groq.model;
  try {
    config.groq.model = 'openai/gpt-oss-120b';
    stub(async () => ok({ content: 'x' }));
    await chat(args);
    assert.equal(sentBody().reasoning_effort, 'low');
    mock.restoreAll();
    config.groq.model = 'other/model';
    stub(async () => ok({ content: 'x' }));
    await chat(args);
    assert.equal('reasoning_effort' in sentBody(), false);
  } finally {
    config.groq.model = savedModel;
  }
});

test('a reply with a reasoning field returns only content', async () => {
  stub(async () => ok({ content: 'answer', reasoning: 'secret thoughts' }));
  const r = await chat(args);
  assert.equal(r.content, 'answer');
  assert.ok(!JSON.stringify(r).includes('secret thoughts'));
});

test('omits tools and tool_choice when none are given', async () => {
  stub(async () => ok({ content: 'x' }));
  await chat(args);
  assert.equal('tools' in sentBody(), false);
  assert.equal('tool_choice' in sentBody(), false);
});

test('passes tools and tool_choice through', async () => {
  const tools = [{ type: 'function', function: { name: 'low_stock', parameters: { type: 'object' } } }];
  stub(async () => ok({ content: 'x' }));
  await chat({ ...args, tools, tool_choice: 'auto' });
  assert.deepEqual(sentBody().tools, tools);
  assert.equal(sentBody().tool_choice, 'auto');
});

test('returns text content', async () => {
  stub(async () => ok({ content: ' hi ' }));
  const r = await chat(args);
  assert.equal(r.content, ' hi ');
  assert.deepEqual(r.toolCalls, []);
  assert.equal(r.failed, false);
});

test('parses tool calls', async () => {
  stub(async () => ok({ content: null, tool_calls: [call('low_stock', '{"location":"Store A"}')] }));
  const r = await chat(args);
  assert.deepEqual(r.toolCalls, [{ name: 'low_stock', args: { location: 'Store A' } }]);
});

test('keeps every tool call in order', async () => {
  stub(async () => ok({ tool_calls: [call('a', '{}'), call('b', '{"x":1}')] }));
  const r = await chat(args);
  assert.equal(r.toolCalls.length, 2);
  assert.deepEqual(r.toolCalls.map((c) => c.name), ['a', 'b']);
});

test('arguments that are not an object mark the reply failed', async () => {
  for (const bad of ['null', '[1]', '"x"', '{bad']) {
    stub(async () => ok({ tool_calls: [call('a', bad)] }));
    const r = await chat(args);
    assert.equal(r.failed, true, bad);
    assert.deepEqual(r.toolCalls, []);
    mock.restoreAll();
  }
});

test('a 400 with failed_generation is a failed reply, not an error', async () => {
  stub(async () => reply(400, { error: { failed_generation: 'x' } }));
  const r = await chat(args);
  assert.equal(r.failed, true);
  assert.deepEqual(r.toolCalls, []);
  assert.equal(r.content, null);
});

test('a plain 400 is AI_UNAVAILABLE', async () => {
  stub(async () => reply(400, { error: { message: 'bad' } }));
  await rejectsWith(chat(args), 502, 'AI_UNAVAILABLE');
});

test('429 is AI_BUSY', async () => {
  stub(async () => reply(429, {}));
  await rejectsWith(chat(args), 503, 'AI_BUSY');
});

test('500 and a thrown fetch are AI_UNAVAILABLE', async () => {
  stub(async () => reply(500, {}));
  await rejectsWith(chat(args), 502, 'AI_UNAVAILABLE');
  mock.restoreAll();
  stub(async () => {
    throw new Error(`socket hang up Bearer ${KEY}`);
  });
  await rejectsWith(chat(args), 502, 'AI_UNAVAILABLE');
});

test('aborts after the timeout as AI_UNAVAILABLE', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  stub((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const pending = chat(args);
  mock.timers.tick(TIMEOUT_MS);
  await rejectsWith(pending, 502, 'AI_UNAVAILABLE');
});

test('a call can have its own timeout, answer format and reasoning effort, and says when it timed out', async () => {
  stub(async () => ok({ content: '{}' }));
  await chat({ ...args, response_format: { type: 'json_object' }, reasoning_effort: 'none' });
  assert.deepEqual([sentBody().response_format, sentBody().reasoning_effort], [{ type: 'json_object' }, 'none']);
  mock.restoreAll();
  mock.timers.enable({ apis: ['setTimeout'] });
  stub((url, init) => new Promise((_, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); }));
  const pending = chat({ ...args, timeoutMs: 100 });
  mock.timers.tick(100);
  await assert.rejects(pending, (e) => e.timedOut === true);
  mock.restoreAll();
  stub(async () => { throw new Error('refused'); });
  await assert.rejects(chat(args), (e) => e.timedOut === false);
});

test('the key never appears in an error', async () => {
  stub(async () => {
    throw new Error(`failed with Bearer ${KEY}`);
  });
  await assert.rejects(chat(args), (e) => !e.message.includes(KEY) && !JSON.stringify(e).includes(KEY));
});
