// Ask Invex: answers one question, in layers. The model picks one of the fixed queries in askTools (checked by a
// review), or query_data (layer 3: an AI-written SELECT over the ask views, askSql), or general_help (layer 4: a free
// answer from the help guide that sees no data, askHelp). This file re-checks the role and location on every question
// (remembered and forged ones too) before anything runs. Fixed answers are written by the server from the rows
// (askAnswer.compose). No connection is held while Groq answers.
const groqClient = require('./groqClient');
const askModel = require('../models/askModel');
const countModel = require('../models/countModel');
const { PAGES, getTool, toolsForRole, toGroqTools, validateArgs, pickColumns } = require('./askTools');
const { detectLang, line, noRowsLine, chooseSystem, reviewSystem, choiceLabel } = require('./askText');
const askSql = require('./askSql');
const { answerHelp } = require('./askHelp');
const { matchRule, namedPage, asksAuditHistory, mentionedLocations, auditWords, asksRevenue, asksExpired } = require('./askRules');
const { readTime, manilaToday, daysBetween } = require('./askTime');
const { compose } = require('./askAnswer');
const { resolveLocationScope } = require('../middleware/roleMiddleware');
const { can } = require('../src/utils/capabilities');
const { HttpError } = require('../src/utils/transaction');
const { logActivity } = require('../src/utils/logger');
const { describeError } = require('../src/utils/describeError');

const MAX_ROWS = 50;
const MAX_HISTORY = 3;
const MAX_QUESTION_CHARS = 300;
const MAX_LOCATION_NAME_CHARS = 60;
const MISSING_OBJECT = new Set(['42P01', '42883']); // undefined_table, undefined_function

// Layers 3 and 4: run when the review agrees or also picks one of them; a fixed tool from the review asks which.
const FREE_TOOLS = new Set(['query_data', 'general_help']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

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

/** The pick the overlay showed when the user said "Not this": a known tool and re-validated params, else null. */
const sanitizeRejected = (raw) => {
  const tool = isPlainObject(raw) && typeof raw.tool === 'string' ? getTool(raw.tool) : undefined;
  if (!tool) return null;
  const checked = validateArgs(tool, raw.params);
  return { tool: tool.name, params: checked.ok ? checked.args : {} };
};

// A pick's arguments as one comparable string: keys sorted, text compared without case.
const canon = (args) => JSON.stringify(Object.keys(args).sort().map((k) => [k, typeof args[k] === 'string' ? args[k].toLowerCase() : args[k]]));
const samePick = (a, b) => a.tool.name === b.tool.name && canon(a.args) === canon(b.args);

/**
 * Time words in the question replace the model's days: an exact { from, to } for orders and product_movements,
 * days up to the range end for expiry, days counted back from today for everything else. Returns { args, window }.
 */
const applyTime = (tool, args, question, today) => {
  const days = tool.parameters.days;
  if (!days) return { args, window: null };
  const clampDays = (n) => Math.min(days.maximum, Math.max(days.minimum, n));
  if (tool.name === 'expiring_batches' && args.status === 'expired') {
    // Expired: no lower bound unless a time word reaches back ("karon" / today reaches back none).
    const { days: _, ...rest } = args;
    const past = readTime(question, { today });
    const back = past ? past.days ?? daysBetween(past.from, today) : 0;
    return back > 0 ? { args: { ...rest, days: clampDays(back) }, window: { days: clampDays(back) } } : { args: rest, window: null };
  }
  const t = readTime(question, { today, ahead: tool.name === 'expiring_batches' });
  const clamp = (n) => Math.min(days.maximum, Math.max(days.minimum, n));
  if (!t) return { args, window: { days: args.days } };
  if (t.days) return { args: { ...args, days: clamp(t.days) }, window: { days: clamp(t.days) } };
  if (tool.name === 'orders' || tool.name === 'product_movements') {
    const { days: _, ...rest } = args;
    return { args: { ...rest, from: t.from, to: t.to }, window: t };
  }
  if (tool.name === 'expiring_batches') {
    if (t.to < today) return { args, window: { days: args.days } };
    // 0 = expires today; the schema's minimum of 1 is for the model, this window is exact.
    const ahead = Math.min(days.maximum, daysBetween(today, t.to));
    return { args: { ...args, days: ahead }, window: { ...t, from: today } };
  }
  const back = clamp(daysBetween(t.from, today) + 1);
  return { args: { ...args, days: back }, window: { days: back, counted: true } };
};

/**
 * ask({ user: { id, role, location_id }, question, history, choice, retry, rejected }) → Result (see the accuracy report).
 * choice: { tool, params } from a clarify reply (no Groq call). retry: forget the remembered pick and ask again.
 * rejected: { tool, params } the overlay showed on retry, logged only when memory has no pick for the question.
 */
async function ask({ user, question, history, choice, retry, rejected }) {
  const lang = detectLang(question);
  const scope = resolveLocationScope({ user }, null);
  if (!scope.ok) {
    throw new HttpError(403, 'Your account has no site yet. Ask an admin to assign one.', { code: 'NO_LOCATION_ASSIGNMENT' });
  }

  const norm = askModel.normalizeQuestion(question);
  const past = sanitizeHistory(history);
  const allowed = toolsForRole(user.role);
  const mayOpen = (page) => can(user.role, page.needs);
  // A link under the answer only when the person may open that page.
  const openable = (route) => (mayOpen(PAGES.find((p) => p.route === route.split(/[?#]/)[0])) ? route : null);
  const today = manilaToday();
  const closed = await countModel.hidden(user);
  // Retry: the remembered pick was wrong. It comes from the server's memory, never from the browser.
  const wrong = retry ? await askModel.forget(user.id, norm) : null;
  // "Dili mao" / "Not this" is its own log event, with the pick being rejected (memory's, else what the overlay showed).
  if (retry) {
    const shown = wrong ?? sanitizeRejected(rejected);
    await logActivity(user.id, 'ASK_WRONG', 'ask', null, {
      question, tool: shown?.tool ?? null, params: shown?.params ?? null, lang,
    }, user.location_id ?? null);
  }
  // Follow-ups are never looked up or saved: their meaning depends on the earlier exchanges.
  const hit = past.length === 0 && !retry && !choice ? await askModel.getRemembered(user.id, norm) : null;

  let via = null;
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
    via,
    aiWritten: ran.aiWritten ?? false,
    ...(ran.sql ? { sql: ran.sql } : {}),
    ...(ran.choices ? { choices: ran.choices } : {}),
  });
  const refusalKey = can(user.role, 'logs.view') ? 'cant_answer_admin' : 'cant_answer';
  // Invex has no sale prices: a sales, revenue, income or profit question gets that said plainly instead.
  const cantAnswer = () => reply('cant_answer', asksRevenue(question)
    ? line('no_revenue', lang)
    : `${line(refusalKey, lang)} ${line('read_only', lang)}`);
  // Only answers whose pick was checked (rule, agreeing review, the user's choice, or a repeat of one) are saved;
  // a failed save never fails the question. A repeat runs the query again and rewrites the sentence.
  const save = async (toolName, args, answer) => {
    if (past.length > 0 || via === 'unchecked') return;
    try {
      await askModel.remember(user.id, { norm, question, tool: toolName, params: args, rowsHash: null, answer });
    } catch (err) {
      console.error('Ask Invex: could not remember a question:', describeError(err));
    }
  };

  let allNames;
  const allLocations = async () => (allNames ??= await askModel.listLocationNames(null));
  // The question's own location wins over the pick's (the AI often leaves it out; call 1 sees only the allowed
  // names): exactly one mentioned replaces args.location. Returns the mentioned names; more than one = ask which.
  // The product's own words are skipped, so a product named like a location is not read as one.
  const placeLocation = async (p) => {
    if (!p.tool.parameters.location) return [];
    const text = p.args.product ? ` ${norm} `.replace(` ${askModel.normalizeQuestion(p.args.product)} `, ' ') : norm;
    const said = mentionedLocations(text, await allLocations());
    if (said.length === 1) p.args = { ...p.args, location: said[0] };
    return said;
  };
  const whichLocation = async (said) => {
    const codes = (await Promise.all(said.map((n) => askModel.findLocations(n)))).flat().map((l) => l.code);
    return reply('which_location', line('which_location', lang, { codes: codes.join(', ') }));
  };

  // The question's audit words win over the pick's, like locations: one table / one action named replaces the AI's.
  // An activity pick that names a table and a change verb is an audit question.
  const { tables, actions } = auditWords(question);
  // Expired or expiring is read from the question, never taken from the AI or memory.
  const expired = asksExpired(question);
  const placeStatus = (p) => {
    if (p.tool.name !== 'expiring_batches') return;
    const { status: _, ...rest } = p.args;
    p.args = expired ? { ...rest, status: 'expired' } : rest;
  };
  const placeAudit = (p) => {
    if (p.tool.name === 'recent_activity' && tables.length > 0 && actions.length > 0) {
      const audit = check({ name: 'audit_changes', args: { days: p.args.days, limit: p.args.limit } });
      if (audit) Object.assign(p, audit);
    }
    if (p.tool.name !== 'audit_changes') return;
    if (tables.length === 1) p.args = { ...p.args, table: tables[0] };
    if (actions.length === 1) p.args = { ...p.args, action: actions[0] };
  };

  const scopeNames = async () => (await askModel.listLocationNames(scope.locationId))
    .map((n) => n.replace(/[\r\n]+/g, ' ').slice(0, MAX_LOCATION_NAME_CHARS));

  // Layer 4: a free answer from the help guide, no data. Layer 3: write SQL, validate, review, validate the fix,
  // run it as the reader role, then a sentence whose numbers must come from the rows. A query_data pick is remembered
  // as the tool only; a repeat writes the SQL again. SQL errors never reach the user and are logged without data.
  const free = async (tool) => {
    const source = { tool: tool.name, label: tool.label, private: false, params: {}, link: null };
    if (tool.name === 'general_help') {
      via = 'help';
      const answer = await answerHelp({ question, role: user.role });
      return answer ? reply('answered', answer, { source, aiWritten: true }) : cantAnswer();
    }
    via = 'sql';
    if (asksRevenue(question) || !askSql.sqlEnabled()) return cantAnswer();
    const written = await askSql.writeSql({ question, lang, role: user.role, locationNames: await scopeNames(), today });
    const first = written ? askSql.validateSql(written, user.role) : { ok: false, reason: 'no SQL' };
    if (!first.ok) {
      console.warn(`Ask Invex: SQL refused (${first.reason}).`);
      return cantAnswer();
    }
    const fix = await askSql.reviewSql({ question, sql: first.sql, role: user.role, today });
    const second = fix && fix !== first.sql ? askSql.validateSql(fix, user.role) : null;
    const sql = second?.ok ? second.sql : first.sql;
    let result;
    try {
      result = await askSql.runSql(sql, { locationId: scope.locationId, role: user.role });
    } catch (err) {
      console.error(`Ask Invex: SQL failed (${err.code ?? 'no code'}).`);
      return cantAnswer();
    }
    const rows = result.rows.slice(0, MAX_ROWS);
    const ran = {
      source,
      columns: result.columns.map((key) => ({ key, label: key })),
      rows,
      truncated: result.rows.length > MAX_ROWS,
      locationId: scope.locationId,
      aiWritten: true,
      sql,
    };
    const answer = rows.length === 0
      ? line('sql_no_rows', lang)
      : (await askSql.answerRows({ question, rows, columns: result.columns }))
        ?? line('found', lang, { n: rows.length, label: 'Invex data' });
    await save(tool.name, {}, answer);
    return reply(rows.length === 0 ? 'no_rows' : 'answered', answer, ran);
  };

  // Step 4 for every pick: the role may use the tool, the arguments pass the schema, a page is one the role may open.
  const check = (call) => {
    const tool = call && allowed.find((t) => t.name === call.name);
    const checked = tool ? validateArgs(tool, call.args) : { ok: false };
    if (!checked.ok) return null;
    if (tool.name === 'open_page' && !mayOpen(PAGES.find((p) => p.key === checked.args.page))) return null;
    return { tool, args: checked.args };
  };

  // Steps 2-3: choose a query: the user's choice, memory, a phrase rule, or the AI (call 1) checked by a review (call 2).
  // Two details of the question outrank every pick, remembered or AI: audit history needs `logs.view`, and a page
  // the question names that the role may not open is refused (an allowed one is picked by matchRule, before the AI).
  const named = namedPage(question);
  if (!choice && (asksAuditHistory(question, user.role) || (named && !mayOpen(named)))) {
    return cantAnswer();
  }

  let pick;
  if (choice) {
    via = 'choice';
    pick = check({ name: choice.tool, args: choice.params });
  } else if (hit) {
    via = 'memory';
    pick = check({ name: hit.tool, args: hit.params });
  } else {
    const rule = matchRule(question, { role: user.role, locations: await allLocations() });
    const rulePick = rule && check({ name: rule.tool, args: rule.args });
    const isWrong = (p) => wrong && p.tool.name === wrong.tool && canon(p.args) === canon(wrong.params ?? {});
    if (rulePick && !isWrong(rulePick)) {
      via = 'rule';
      pick = rulePick;
    } else {
      const context = {
        role: user.role,
        today,
        locationNames: await scopeNames(),
        lang,
        hint: wrong ? `Not ${wrong.tool} ${JSON.stringify(wrong.params ?? {})}; the user said that was wrong.` : undefined,
      };
      const conversation = [
        ...past.flatMap((h) => [
          { role: 'user', content: h.question },
          {
            role: 'assistant',
            content: allowed.some((t) => t.name === h.tool) ? `Ran ${h.tool} with ${JSON.stringify(h.params)}.` : 'No query was run.',
          },
        ]),
        { role: 'user', content: question },
      ];
      const tools = toGroqTools(allowed, user.role);
      const chosen = await groqClient.chat({
        messages: [{ role: 'system', content: chooseSystem(context) }, ...conversation],
        tools,
        tool_choice: 'auto',
        max_tokens: 300,
        temperature: 0,
      });
      // The model's own text is never shown: the fixed refusal is safer than free text.
      if (chosen.failed || chosen.toolCalls.length === 0) return cantAnswer();
      pick = check(chosen.toolCalls[0]);
      if (!pick) return cantAnswer();

      // Call 2 doubts call 1. A failed review never blocks the user: the first pick runs, unchecked.
      let second = null;
      try {
        const reviewed = await groqClient.chat({
          messages: [{
            role: 'system',
            content: reviewSystem({ ...context, tool: pick.tool.name, args: pick.args, label: pick.tool.label }),
          }, ...conversation],
          tools,
          tool_choice: 'required',
          max_tokens: 300,
          temperature: 0,
        });
        if (!reviewed.failed) second = check(reviewed.toolCalls[0]);
      } catch {
        second = null;
      }
      // query_data / general_help run unless the review reads the question as a fixed tool.
      if (FREE_TOOLS.has(pick.tool.name) && (!second || FREE_TOOLS.has(second.tool.name))) return free(pick.tool);
      if (!second) {
        via = 'unchecked';
      } else {
        for (const p of [pick, second]) {
          placeAudit(p);
          placeStatus(p);
          const said = await placeLocation(p);
          if (said.length > 1) return whichLocation(said);
        }
        const a = { tool: pick.tool, ...applyTime(pick.tool, pick.args, question, today) };
        const b = { tool: second.tool, ...applyTime(second.tool, second.args, question, today) };
        if (!samePick(a, b)) {
          // They disagree: run nothing, remember nothing, ask the user.
          const choices = [a, b].map((p) => ({
            label: choiceLabel(lang, p.tool.name, p.args, p.window), tool: p.tool.name, params: p.args,
          }));
          return reply('clarify', line('clarify', lang), { choices });
        }
        via = 'checked';
      }
    }
  }
  if (!pick) return cantAnswer();
  if (FREE_TOOLS.has(pick.tool.name)) return free(pick.tool);
  placeAudit(pick);
  placeStatus(pick);
  const said = await placeLocation(pick);
  if (said.length > 1) return whichLocation(said);
  const { tool } = pick;
  const { args, window } = applyTime(tool, pick.args, question, today);

  // Step 4a: open_page runs no query.
  if (tool.name === 'open_page') {
    const page = PAGES.find((p) => p.key === args.page);
    const result = reply('navigate', line('navigate', lang, { page: page.label }), {
      source: { tool: tool.name, label: tool.label, private: tool.private, params: args, link: page.route },
    });
    await save(tool.name, args, result.answer);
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

  // Step 6: exactly one product inside that scope, when the tool needs one or the question names one (run_out).
  let product = null;
  if (tool.needsProduct || args.product) {
    let matches = await askModel.findProducts(args.product, locationId);
    if (matches.length === 0) return reply('product_not_found', line('product_not_found', lang, { text: args.product }));
    // Typing a product's exact name or code picks it even when longer names contain it ("Hotdog" and "Hotdog Jumbo").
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
  const ctx = { args, locationId, product, closed, hide: closed.size > 0 };
  let found;
  try {
    found = await tool.run(ctx);
  } catch (err) {
    if (tool.migration && MISSING_OBJECT.has(err.code)) {
      return reply('needs_migration', line('needs_migration', lang, { file: tool.migration }));
    }
    throw err;
  }
  const rows = pickColumns(tool, countModel.blank(found.slice(0, MAX_ROWS), closed, tool.stock));
  const toCount = tool.stock.length ? [...new Set(rows.filter((row) => closed.has(row.sku)).map((row) => row.product_name))] : [];
  const label = args.status === 'expired' ? 'Expired batches' : tool.label;
  const ran = {
    source: { tool: tool.name, label, private: tool.private, params: args, link: openable(tool.link(ctx)) },
    columns: tool.columns,
    rows,
    truncated: found.length > MAX_ROWS,
    locationId,
  };

  // Step 8: the one queried location's name, or null for all locations.
  const loc = locationId == null ? null : (await askModel.listLocationNames(locationId))[0];

  // Step 9: nothing found, the fixed line for the tool; private rows, a count only; otherwise the server writes the sentence.
  let outcome = 'answered';
  let answer;
  if (rows.length === 0) {
    outcome = 'no_rows';
    answer = noRowsLine(lang, { tool: tool.name, args, product, loc, label, window });
  } else if (tool.private) {
    answer = line(tool.name === 'audit_changes' ? 'private_audit' : 'private_activity', lang, { n: rows.length });
  } else if (toCount.length) {
    // The sentences are made of numbers; without some of them there is only the table.
    answer = [...(rows.length > toCount.length ? [line('found', lang, { n: rows.length, label })] : []), ...toCount.map((names) => line('count_first', lang, { names }))].join(' ');
  } else {
    // The low-stock sentence counts every product, also those after the 50 that are shown.
    answer = compose({ tool: tool.name, args, rows: tool.name === 'low_stock' ? found : rows, lang, locationName: loc, window: window ?? undefined });
  }
  // Said whether one of them runs out or not.
  if (tool.name === 'run_out' && !product && closed.size) answer += ` ${line('count_left_out', lang)}`;
  await save(tool.name, args, answer);
  return reply(outcome, answer, ran);
}

module.exports = { ask, sanitizeHistory, MAX_ROWS, MAX_QUESTION_CHARS };
