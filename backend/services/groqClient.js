const { groq } = require('../src/config/env');
const { HttpError } = require('../src/utils/transaction');

const TIMEOUT_MS = 20000;

const isConfigured = () => Boolean(groq.apiKey);

/** `timedOut` is for callers that tell people so; it is not part of the answer. */
const unavailable = (timedOut = false) => Object.assign(
  new HttpError(502, 'The AI service is unavailable right now.', { code: 'AI_UNAVAILABLE' }), { timedOut });

const FAILED = { content: null, toolCalls: [], failed: true };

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
 * One chat completion (model defaults to GROQ_MODEL). Throws HttpError 503 AI_NOT_CONFIGURED / 503 AI_BUSY / 502 AI_UNAVAILABLE.
 * A bad tool call from the model (400 failed_generation, or unparsable arguments) resolves with failed: true.
 */
const chat = async ({
  messages, tools, tool_choice, max_tokens, temperature, model = groq.model, response_format, reasoning_effort, timeoutMs = TIMEOUT_MS,
}) => {
  if (!isConfigured()) {
    throw new HttpError(503, 'The AI service is not configured.', { code: 'AI_NOT_CONFIGURED' });
  }
  const body = { model, messages, max_tokens, temperature, response_format, reasoning_effort };
  // gpt-oss is a reasoning model: low effort keeps it fast and leaves max_tokens for the answer.
  if (!reasoning_effort && model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
  if (tools) body.tools = tools;
  if (tool_choice) body.tool_choice = tool_choice;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let data;
  try {
    res = await fetch(groq.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groq.apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    data = await res.json().catch(() => null);
    controller.signal.throwIfAborted(); // the time can also run out halfway through the answer
  } catch {
    throw unavailable(controller.signal.aborted);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 429) {
    throw new HttpError(503, 'The AI service is busy. Try again in a moment.', { code: 'AI_BUSY' });
  }
  if (res.status === 400 && data?.error?.failed_generation) return FAILED;
  if (!res.ok) throw unavailable();

  const message = data?.choices?.[0]?.message || {};
  const toolCalls = [];
  for (const call of message.tool_calls || []) {
    const parsed = parseToolCall(call);
    if (!parsed) return FAILED;
    toolCalls.push(parsed);
  }
  return { content: message.content ?? null, toolCalls, failed: false };
};

module.exports = { TIMEOUT_MS, isConfigured, chat };
