const { groq } = require('../src/config/env');
const { HttpError } = require('../src/utils/transaction');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const TIMEOUT_MS = 20000;

const isConfigured = () => Boolean(groq.apiKey);

const unavailable = () => new HttpError(502, 'The AI service is unavailable right now.', { code: 'AI_UNAVAILABLE' });

const FAILED = (model) => ({ content: null, toolCalls: [], failed: true, model });

/** Parse one tool call; null when its arguments are not a JSON object. */
const parseToolCall = (call) => {
  try {
    const args = JSON.parse(call.function.arguments);
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return null;
    return { name: call.function.name, args };
  } catch {
    return null;
  }
};

/**
 * One chat completion. Throws HttpError 503 AI_NOT_CONFIGURED / 503 AI_BUSY / 502 AI_UNAVAILABLE.
 * A bad tool call from the model (400 failed_generation, or unparsable arguments) resolves with failed: true.
 */
const chat = async ({ messages, tools, tool_choice, max_tokens, temperature }) => {
  if (!isConfigured()) {
    throw new HttpError(503, 'The AI service is not configured.', { code: 'AI_NOT_CONFIGURED' });
  }
  const model = groq.model;
  const body = { model, messages, max_tokens, temperature };
  // gpt-oss is a reasoning model: low effort keeps it fast and leaves max_tokens for the answer.
  if (model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
  if (tools) body.tools = tools;
  if (tool_choice) body.tool_choice = tool_choice;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  let data;
  try {
    res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groq.apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    data = await res.json().catch(() => null);
  } catch {
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 429) {
    throw new HttpError(503, 'The AI service is busy. Try again in a moment.', { code: 'AI_BUSY' });
  }
  if (res.status === 400 && data?.error?.failed_generation) return FAILED(model);
  if (!res.ok) throw unavailable();

  const message = data?.choices?.[0]?.message || {};
  const toolCalls = [];
  for (const call of message.tool_calls || []) {
    const parsed = parseToolCall(call);
    if (!parsed) return FAILED(model);
    toolCalls.push(parsed);
  }
  return { content: message.content ?? null, toolCalls, failed: false, model };
};

module.exports = { GROQ_URL, TIMEOUT_MS, isConfigured, chat };
