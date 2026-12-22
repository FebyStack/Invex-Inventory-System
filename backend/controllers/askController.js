const { ask, MAX_QUESTION_CHARS } = require('../services/askService');
const { line, detectLang } = require('../services/askText');
const { isConfigured } = require('../services/groqClient');
const { normalizeQuestion, recentQuestions } = require('../models/askModel');
const { HttpError } = require('../src/utils/transaction');
const { logActivity } = require('../src/utils/logger');
const { can } = require('../src/utils/capabilities');

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 5 * 60 * 1000;

// user id -> timestamps of counted questions / of refunds inside the window (in memory: resets on restart, fine for one server)
const asked = new Map();
const refunded = new Map();
const resetRateLimit = () => { asked.clear(); refunded.clear(); };

const inWindow = (map, userId, now) => (map.get(userId) ?? []).filter((t) => now - t < RATE_WINDOW_MS);

/** Counts one question for the user. Returns { wait } (seconds, when over the limit) or { at } (the timestamp it added). */
const countQuestion = (userId) => {
  const now = Date.now();
  const recent = inWindow(asked, userId, now);
  if (recent.length >= RATE_LIMIT) {
    asked.set(userId, recent);
    return { wait: Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000)) };
  }
  asked.set(userId, [...recent, now]);
  return { at: now };
};

/** Gives back the slot at `at` (the AI was unreachable, not the user's fault), at most RATE_LIMIT refunds per window. */
const refundQuestion = (userId, at) => {
  const now = Date.now();
  const refunds = inWindow(refunded, userId, now);
  const slots = inWindow(asked, userId, now);
  const i = slots.indexOf(at);
  if (refunds.length >= RATE_LIMIT || i === -1) return;
  slots.splice(i, 1);
  asked.set(userId, slots);
  refunded.set(userId, [...refunds, now]);
};

const AI_LINES = { AI_BUSY: 'ai_busy', AI_UNAVAILABLE: 'ai_unavailable', AI_NOT_CONFIGURED: 'ai_off' };

/** The question's language for fixed lines; English when there is no usable question. */
const langOf = (question) => (typeof question === 'string' ? detectLang(question) : 'en');

// GET /api/ask
const getAsk = async (req, res) => {
  res.json({ success: true, data: { ai_configured: isConfigured(), recent: await recentQuestions(req.user.id) } });
};

const logAsk = (user, question, lang, result) => logActivity(user.id, 'ASK', 'ask', null, {
  question,
  tool: result.source?.tool ?? null,
  params: result.source?.params ?? null,
  rows: result.rows.length,
  outcome: result.outcome,
  lang: result.lang ?? lang,
  remembered: result.remembered ?? false,
  via: result.via ?? null,
  sql: result.sql ?? null,
}, result.locationId ?? user.location_id ?? null);

// A question that failed before an answer still gets one log row, with no rows.
const logFailed = (user, question, lang, outcome) => logAsk(user, question, lang, { rows: [], outcome });

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const MAX_TOOL_NAME = 50;

/** choice: { tool: string, params: object } from a clarify reply; retry: boolean; not both. The service re-checks the pick. */
const validChoiceAndRetry = (body) => {
  const hasChoice = body.choice !== undefined;
  const { choice, retry } = body;
  if (retry !== undefined && typeof retry !== 'boolean') return false;
  if (!hasChoice) return true;
  return !retry && isPlainObject(choice) && typeof choice.tool === 'string' && choice.tool.length <= MAX_TOOL_NAME
    && isPlainObject(choice.params);
};

// POST /api/ask  { question, history?, choice?, retry?, rejected? }  (rejected: { tool, params } shown before retry)
const postAsk = async (req, res) => {
  const { user } = req;
  const { history, choice, retry, rejected } = req.body ?? {};
  const raw = req.body?.question;
  const lang = langOf(raw);
  const question = typeof raw === 'string' ? raw.trim() : '';

  if (!question || question.length > MAX_QUESTION_CHARS || normalizeQuestion(question) === '') {
    throw new HttpError(400, line('invalid_question', lang), { code: 'ASK_INVALID_QUESTION' });
  }
  if (!validChoiceAndRetry(req.body)) {
    throw new HttpError(400, line('invalid_choice', lang), { code: 'ASK_INVALID_CHOICE' });
  }
  const { wait, at } = countQuestion(user.id);
  if (wait) {
    throw new HttpError(429, line('rate_limited', lang, { s: wait }), { code: 'ASK_RATE_LIMITED', retry_after_seconds: wait });
  }
  if (!isConfigured()) {
    logFailed(user, question, lang, 'ai_off');
    throw new HttpError(503, line('ai_off', lang), { code: 'AI_NOT_CONFIGURED' });
  }

  let result;
  try {
    result = await ask({
      user, question, history, choice: choice && { tool: choice.tool, params: choice.params }, retry: retry === true, rejected,
    });
  } catch (err) {
    const key = AI_LINES[err.extra?.code];
    if (err.name === 'HttpError' && key) {
      if (key === 'ai_unavailable') refundQuestion(user.id, at);
      logFailed(user, question, lang, key);
      throw new HttpError(err.statusCode, line(key, lang), err.extra);
    }
    throw err;
  }

  logAsk(user, question, lang, result);

  const { answer, source, columns, rows, truncated, outcome, lang: replyLang, remembered, via, aiWritten, sql, choices } = result;
  // The AI-written SQL is shown only to people who may see the logs (everyone's SQL is in the log above).
  const shownSql = sql && can(user.role, 'logs.view') ? { sql } : {};
  res.json({
    success: true,
    data: {
      answer, source, columns, rows, truncated, outcome, lang: replyLang, remembered, via, aiWritten, ...shownSql, ...(choices ? { choices } : {}),
    },
  });
};

module.exports = { getAsk, postAsk, resetRateLimit, RATE_LIMIT, RATE_WINDOW_MS };
