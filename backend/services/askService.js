// Ask Invex: answers one question. The model only picks one of the fixed queries in askTools; this file
// re-checks the role and location on every question (remembered and forged ones too) before anything runs.
// Database reads go through the pool one statement at a time, so no connection is held while Groq answers.
const crypto = require('node:crypto');
const groqClient = require('./groqClient');
const askModel = require('../models/askModel');
const { PAGES, getTool, toolsForRole, toGroqTools, validateArgs, pickColumns } = require('./askTools');
const { detectLang, line, noRowsLine, chooseSystem, wordSystem, numbersGrounded } = require('./askText');
const { resolveLocationScope, ROLES } = require('../middleware/roleMiddleware');
const { HttpError } = require('../src/utils/transaction');

const MAX_ROWS = 50;
const MAX_ANSWER_CHARS = 1000;
const MAX_HISTORY = 3;
const MAX_QUESTION_CHARS = 300;
const MAX_LOCATION_NAME_CHARS = 60;
const MISSING_OBJECT = new Set(['42P01', '42883']); // undefined_table, undefined_function

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hashRows = (rows) => crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');

/**
 * History comes from the browser, so it is untrusted: the last 3 entries with a question, the question cut to 300,
 * `tool` kept only when it is a known tool, `params` re-validated against it ({} when they fail). Answers and any
 * other fields are dropped. Whether the user's role may use the tool is checked again in ask().
 */
const sanitizeHistory = (raw) => (Array.isArray(raw) ? raw : [])
  .filter((h) => isPlainObject(h) && typeof h.question === 'string' && h.question.trim())
  .slice(-MAX_HISTORY)
  .map((h) => {
    const tool = typeof h.tool === 'string' ? getTool(h.tool) : undefined;
    const checked = tool ? validateArgs(tool, h.params) : { ok: false };
    return {
      question: h.question.trim().slice(0, MAX_QUESTION_CHARS),
      tool: tool ? tool.name : null,
      params: checked.ok ? checked.args : {},
    };
  });

/** Counts a sentence may state besides the row count: different products, when the rows name products. */
const countsOf = (rows) => {
  const products = new Set(rows.map((r) => r.product_name).filter(Boolean)).size;
  return products ? [products] : [];
};

/** Call 2: one short sentence from the rows. null when Groq fails, says nothing, or names a number not in the data. */
const word = async ({ question, lang, tool, args, rows }) => {
  // Column labels ("On hand"), not keys ("current_stock"), so the model does not echo raw keys back.
  const labelled = rows.map((row) => Object.fromEntries(tool.columns.map((c) => [c.label, row[c.key]])));
  const counts = countsOf(rows);
  const products = counts[0];
  let text;
  try {
    const reply = await groqClient.chat({
      messages: [
        { role: 'system', content: wordSystem(lang) },
        { role: 'user', content: `${question}\n\n${JSON.stringify({ source: tool.label, params: args, count: rows.length, ...(products && { products }), rows: labelled })}` },
      ],
      max_tokens: 250,
      temperature: 0.2,
    });
    text = String(reply.content ?? '').replace(/[\u2010-\u2012]/g, '-').replace(/[\u2018\u2019]/g, '\'').trim().slice(0, MAX_ANSWER_CHARS);
  } catch {
    return null;
  }
  return text && numbersGrounded(text, { rows, params: args, rowCount: rows.length, counts }) ? text : null;
};

/** ask({ user: { id, role, location_id }, question, history }) → Result (see the task 6 report). */
async function ask({ user, question, history }) {
  const lang = detectLang(question);
  const scope = resolveLocationScope({ user }, null);
  if (!scope.ok) {
    throw new HttpError(403, 'Your account has no location assigned yet.', { code: 'NO_LOCATION_ASSIGNMENT' });
  }

  const norm = askModel.normalizeQuestion(question);
  const past = sanitizeHistory(history);
  const allowed = toolsForRole(user.role);
  // Follow-ups are never looked up or saved: their meaning depends on the earlier exchanges.
  const hit = past.length === 0 ? await askModel.getRemembered(user.id, norm) : null;

  const reply = (outcome, answer, ran = {}) => ({
    answer,
    source: ran.source ?? null,
    columns: ran.columns ?? [],
    rows: ran.rows ?? [],
    truncated: ran.truncated ?? false,
    locationId: ran.locationId ?? null,
    outcome,
    lang,
    remembered: Boolean(hit),
  });
  const refusalKey = { [ROLES.SUPER_ADMIN]: 'cant_answer_admin', [ROLES.SUB_ADMIN]: 'cant_answer_sub' }[user.role] ?? 'cant_answer';
  const cantAnswer = () => reply('cant_answer', `${line(refusalKey, lang)} ${line('read_only', lang)}`);
  // Only successful answers are saved; a failed save never fails the question.
  const save = async (toolName, args, rowsHash, answer) => {
    if (past.length > 0) return;
    try {
      await askModel.remember(user.id, { norm, question, tool: toolName, params: args, rowsHash, answer });
    } catch (err) {
      console.error('Ask Invex: could not remember a question:', err.message);
    }
  };

  // Steps 2-3: choose a query (call 1), unless this exact question was answered before.
  let call;
  if (hit) {
    call = { name: hit.tool, args: hit.params };
  } else {
    const chosen = await groqClient.chat({
      messages: [
        {
          role: 'system',
          content: chooseSystem({
            role: user.role,
            today: new Date().toLocaleDateString('en-CA'),
            locationNames: (await askModel.listLocationNames(scope.locationId))
              .map((n) => n.replace(/[\r\n]+/g, ' ').slice(0, MAX_LOCATION_NAME_CHARS)),
            lang,
          }),
        },
        ...past.flatMap((h) => [
          { role: 'user', content: h.question },
          {
            role: 'assistant',
            content: allowed.some((t) => t.name === h.tool) ? `Ran ${h.tool} with ${JSON.stringify(h.params)}.` : 'No query was run.',
          },
        ]),
        { role: 'user', content: question },
      ],
      tools: toGroqTools(allowed, user.role),
      tool_choice: 'auto',
      max_tokens: 300,
      temperature: 0,
    });
    // The model's own text is never shown: the fixed refusal is safer than free text.
    if (chosen.failed || chosen.toolCalls.length === 0) return cantAnswer();
    [call] = chosen.toolCalls;
  }

  // Step 4: the role may use the tool, and the arguments pass the schema.
  const tool = allowed.find((t) => t.name === call.name);
  if (!tool) return cantAnswer();
  const checked = validateArgs(tool, call.args);
  if (!checked.ok) return cantAnswer();
  const { args } = checked;

  // Step 4a: open_page runs no query; the page must be one the role can open.
  if (tool.name === 'open_page') {
    const page = PAGES.find((p) => p.key === args.page);
    if (!page || !page.roles.includes(user.role)) return cantAnswer();
    const result = reply('navigate', line('navigate', lang, { page: page.label }), {
      source: { tool: tool.name, label: tool.label, private: tool.private, params: args, link: page.route },
    });
    await save(tool.name, args, hashRows([]), result.answer);
    return result;
  }

  // Step 5: a named location must exist and be inside the user's scope; no name means the user's default scope.
  let { locationId } = scope;
  if (args.location) {
    const found = await askModel.findLocations(args.location);
    if (found.length === 0) return reply('unknown_location', line('unknown_location', lang, { text: args.location }));
    if (found.length > 1) {
      return reply('which_location', line('which_location', lang, { codes: found.map((l) => l.code).join(', ') }));
    }
    const asked = resolveLocationScope({ user }, found[0].id);
    if (!asked.ok) {
      const [own] = await askModel.listLocationNames(user.location_id);
      return reply('forbidden_location', line('forbidden_location', lang, { loc: own }));
    }
    ({ locationId } = asked);
  }

  // Step 6: exactly one product inside that scope.
  let product = null;
  if (tool.needsProduct) {
    let matches = await askModel.findProducts(args.product, locationId);
    if (matches.length === 0) return reply('product_not_found', line('product_not_found', lang, { text: args.product }));
    // Typing a product's exact name or SKU picks it even when longer names contain it ("Hotdog" and "Hotdog Jumbo").
    const typed = String(args.product).trim().toLowerCase();
    const exact = matches.filter((p) => p.name.toLowerCase() === typed || p.sku.toLowerCase() === typed);
    if (exact.length === 1) matches = exact;
    if (matches.length > 1) {
      const list = matches.slice(0, 5).map((p) => `${p.name} (${p.sku})`).join(', ');
      return reply('which_product', line('which_product', lang, { list }));
    }
    [product] = matches;
  }

  // Step 7: run the query; at most 50 rows, listed columns only.
  const ctx = { args, locationId, product };
  let found;
  try {
    found = await tool.run(ctx);
  } catch (err) {
    if (tool.migration && MISSING_OBJECT.has(err.code)) {
      return reply('needs_migration', line('needs_migration', lang, { file: tool.migration }));
    }
    throw err;
  }
  const rows = pickColumns(tool, found.slice(0, MAX_ROWS));
  const rowsHash = hashRows(rows);
  const ran = {
    source: { tool: tool.name, label: tool.label, private: tool.private, params: args, link: tool.link(ctx) },
    columns: tool.columns,
    rows,
    truncated: found.length > MAX_ROWS,
    locationId,
  };

  // Step 8: nothing found, no call 2.
  if (rows.length === 0) {
    const loc = locationId == null ? null : (await askModel.listLocationNames(locationId))[0];
    const result = reply('no_rows', noRowsLine(lang, { tool: tool.name, args, product, loc, label: tool.label }), ran);
    await save(tool.name, args, rowsHash, result.answer);
    return result;
  }

  // Steps 9-10: private rows never go to Groq; unchanged rows reuse the saved sentence; otherwise call 2.
  let answer;
  if (tool.private) {
    answer = line(tool.name === 'audit_changes' ? 'private_audit' : 'private_activity', lang, { n: rows.length });
  } else if (hit && hit.rows_hash === rowsHash && hit.answer
    && numbersGrounded(hit.answer, { rows, params: args, rowCount: rows.length, counts: countsOf(rows) })) {
    answer = hit.answer; // saved sentences pass the same number check (ones saved before it was strict may not)
  } else {
    answer = await word({ question, lang, tool, args, rows });
  }
  // Step 11: the server's plain sentence is saved as null, so a later repeat tries call 2 again.
  await save(tool.name, args, rowsHash, answer);
  return reply('answered', answer ?? line('found', lang, { n: rows.length, label: tool.label }), ran);
}

module.exports = { ask, sanitizeHistory, MAX_ROWS, MAX_ANSWER_CHARS, MAX_QUESTION_CHARS };
