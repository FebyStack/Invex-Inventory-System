const { ask, MAX_QUESTION_CHARS } = require('../services/askService');
const { line, detectLang } = require('../services/askText');
const { isConfigured } = require('../services/groqClient');
const { normalizeQuestion, recentQuestions } = require('../models/askModel');
const { HttpError } = require('../src/utils/transaction');
const { logActivity } = require('../src/utils/logger');

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 5 * 60 * 1000;

// user id -> timestamps of counted questions inside the window (in memory: resets on restart, fine for one server)
const asked = new Map();
const resetRateLimit = () => asked.clear();

/** Counts one question for the user; returns the seconds to wait when they are over the limit, else 0. */
const countQuestion = (userId) => {
  const now = Date.now();
  const recent = (asked.get(userId) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    asked.set(userId, recent);
    return Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000));
  }
  asked.set(userId, [...recent, now]);
  return 0;
};

/** Gives back the slot countQuestion just took (the question failed on the AI's side, not the user's). */
const uncountQuestion = (userId) => asked.get(userId)?.pop();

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
}, result.locationId ?? user.location_id ?? null);

// A question that failed before an answer still gets one log row, with no rows.
const logFailed = (user, question, lang, outcome) => logAsk(user, question, lang, { rows: [], outcome });

// POST /api/ask  { question, history? }
const postAsk = async (req, res) => {
  const { user } = req;
  const { history } = req.body ?? {};
  const raw = req.body?.question;
  const lang = langOf(raw);
  const question = typeof raw === 'string' ? raw.trim() : '';

  if (!question || question.length > MAX_QUESTION_CHARS || normalizeQuestion(question) === '') {
    throw new HttpError(400, line('invalid_question', lang), { code: 'ASK_INVALID_QUESTION' });
  }
  if (!isConfigured()) {
    logFailed(user, question, lang, 'ai_off');
    throw new HttpError(503, line('ai_off', lang), { code: 'AI_NOT_CONFIGURED' });
  }
  const wait = countQuestion(user.id);
  if (wait > 0) {
    logFailed(user, question, lang, 'rate_limited');
    throw new HttpError(429, line('rate_limited', lang, { s: wait }), { code: 'ASK_RATE_LIMITED', retry_after_seconds: wait });
  }

  let result;
  try {
    result = await ask({ user, question, history });
  } catch (err) {
    const key = AI_LINES[err.extra?.code];
    if (err.name === 'HttpError' && key) {
      uncountQuestion(user.id);
      logFailed(user, question, lang, key);
      throw new HttpError(err.statusCode, line(key, lang), err.extra);
    }
    throw err;
  }

  logAsk(user, question, lang, result);

  const { answer, source, columns, rows, truncated, outcome, lang: replyLang, remembered } = result;
  res.json({ success: true, data: { answer, source, columns, rows, truncated, outcome, lang: replyLang, remembered } });
};

module.exports = { getAsk, postAsk, resetRateLimit, RATE_LIMIT, RATE_WINDOW_MS };
