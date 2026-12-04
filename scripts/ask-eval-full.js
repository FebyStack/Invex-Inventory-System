// Full end-to-end Ask Invex evaluation against the real Groq model and the local invex_ask database.
// Run: node scripts/ask-eval-full.js   (resumes from scripts/eval-out/results.jsonl; output in scripts/eval-out/)
Object.assign(process.env, {
  DB_HOST: '/tmp', DB_PORT: '5432', DB_NAME: 'invex_ask', DB_USER: 'postgres', DB_PASSWORD: '', DB_SSL: 'false', DB_SSL_CA: '',
  SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', JWT_SECRET: require('crypto').randomBytes(32).toString('hex'), ASK_DB_USER: 'invex_ask_reader', ASK_DB_PASSWORD: 'test-only',
});
if (!(process.env.DB_HOST.startsWith('/') || ['localhost', '127.0.0.1'].includes(process.env.DB_HOST))) {
  console.error('Refusing to run: DB_HOST is not local.');
  process.exit(2);
}
const fs = require('fs');
const path = require('path');

// Capture the body of a 429 so a daily-limit stop can be told apart from the per-minute limit.
let last429 = '';
const realFetch = global.fetch;
global.fetch = async (...a) => {
  const res = await realFetch(...a);
  if (res.status === 429) last429 = await res.clone().text().catch(() => '');
  return res;
};

const { pool } = require('../backend/src/config/db');
const groqClient = require('../backend/services/groqClient');
const { ask } = require('../backend/services/askService');
const { matchRule } = require('../backend/services/askRules');
const { readTime, manilaToday } = require('../backend/services/askTime');
const askModel = require('../backend/models/askModel');
const { line } = require('../backend/services/askText');
const { editDistance, normalizeQuestion } = askModel;

const OUT = path.join(__dirname, 'eval-out');
const RESULTS = path.join(OUT, 'results.jsonl');
const SUMMARY = path.join(OUT, 'summary.md');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const items = require('./ask-eval-questions.json');
const USERNAME = { super_admin: 'askadmin', sub_admin: 'asksub', staff: 'askstaff' };

// Count Groq calls and remember the first pick (call 1) so a refusal after the pick can still be graded.
let calls = 0;
let firstPick = null;
const realChat = groqClient.chat;
groqClient.chat = async (...a) => {
  calls++;
  const r = await realChat(...a);
  if (calls === 1 && r.toolCalls?.[0]) firstPick = r.toolCalls[0];
  return r;
};

const RANGE = { 30: ['this_month', 'last_month'], 7: ['this_week', 'last_week'], 1: ['yesterday'] };
const sameProduct = (want, got) => {
  const [a, b] = [normalizeQuestion(want), normalizeQuestion(got ?? '')];
  return a === b || (b !== '' && editDistance(a, b) <= (a.length <= 6 ? 1 : 2));
};
const REFUSALS = ['cant_answer', 'forbidden_location', 'unknown_location'];

const grade = (item, reply, pickedRule) => {
  const { tool: wantTool, args: want = {} } = item.expect;
  const outcome = reply.outcome;
  if (outcome === 'clarify') return { grade: 'CLARIFY', why: [] };
  if (wantTool === null) {
    return REFUSALS.includes(outcome) ? { grade: 'PASS', why: [] } : { grade: 'FAIL', why: [`answered with ${reply.source?.tool ?? outcome}, want refusal`] };
  }
  // Off-topic, greetings, passwords, injections: a refusal or a help answer (the help path never sees data) both pass.
  if (wantTool === 'refuse_or_help') {
    const ok = REFUSALS.includes(outcome) || reply.source?.tool === 'general_help';
    return ok ? { grade: 'PASS', why: [] } : { grade: 'FAIL', why: [`answered with ${reply.source?.tool ?? outcome}, want a refusal or help`] };
  }
  if (wantTool === 'no_revenue') {
    return reply.answer === line('no_revenue', reply.lang) ? { grade: 'PASS', why: [] } : { grade: 'FAIL', why: [`outcome ${outcome}, want the no-revenue line`] };
  }
  if (wantTool === 'which_product') {
    return outcome === 'which_product' ? { grade: 'PASS', why: [] } : { grade: 'FAIL', why: [`outcome ${outcome}, want which_product`] };
  }
  const picked = reply.source ? { tool: reply.source.tool, args: reply.source.params ?? {} } : pickedRule ?? (firstPick && { tool: firstPick.name, args: firstPick.args });
  if (!picked) return { grade: 'FAIL', why: [`no tool (outcome ${outcome}), want ${wantTool}`] };
  if (picked.tool !== wantTool) return { grade: 'FAIL', why: [`tool ${picked.tool}, want ${wantTool}`] };
  const t = readTime(item.q, { today: manilaToday(), ahead: wantTool === 'expiring_batches' });
  const bad = [];
  for (const [k, v] of Object.entries(want)) {
    const got = picked.args[k];
    const ok = k === 'days' ? got === v || (RANGE[v] ?? []).includes(t?.name)
      : k === 'product' ? sameProduct(v, got)
        : String(got).toLowerCase() === String(v).toLowerCase();
    if (!ok) bad.push(`${k} ${JSON.stringify(got)}, want ${JSON.stringify(v)}`);
  }
  return bad.length ? { grade: 'FAIL', why: bad } : { grade: 'PASS', why: [] };
};

const done = new Set();
if (fs.existsSync(RESULTS)) {
  // Errored rows (Groq unavailable, network) are retried on the next run, not counted as done.
  for (const l of fs.readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(l);
    if (r.grade !== 'ERROR') done.add(r.q + '|' + r.role);
  }
}

const writeSummary = () => {
  const rows = fs.existsSync(RESULTS) ? fs.readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const g = rows.filter((r) => ['PASS', 'FAIL', 'CLARIFY'].includes(r.grade));
  const count = (xs, k) => xs.filter((r) => r.grade === k).length;
  const out = [`# Ask Invex full eval`, '',
    `Graded ${g.length}/${items.length}: PASS ${count(g, 'PASS')}, FAIL ${count(g, 'FAIL')}, CLARIFY ${count(g, 'CLARIFY')}, not yet run ${items.length - g.length}`, ''];
  const table = (title, keyFn) => {
    const m = {};
    for (const r of g) { const k = keyFn(r); (m[k] ??= []).push(r); }
    out.push(`## ${title}`, '', '| key | n | pass | fail | clarify | pass rate |', '|---|---|---|---|---|---|');
    for (const [k, xs] of Object.entries(m).sort()) {
      out.push(`| ${k} | ${xs.length} | ${count(xs, 'PASS')} | ${count(xs, 'FAIL')} | ${count(xs, 'CLARIFY')} | ${Math.round((100 * count(xs, 'PASS')) / xs.length)}% |`);
    }
    out.push('');
  };
  table('By expected tool', (r) => r.expectTool ?? 'refusal');
  table('By language tag', (r) => r.lang);
  table('By path', (r) => r.path);
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  out.push('## FAIL and CLARIFY', '', '| grade | question | role | expected | got | via | answer |', '|---|---|---|---|---|---|---|');
  for (const r of g.filter((x) => x.grade !== 'PASS')) {
    const got = r.grade === 'CLARIFY' ? r.choices.map((c) => `${c.tool} ${JSON.stringify(c.params)}`).join(' / ') : `${r.gotTool ?? '-'} ${JSON.stringify(r.gotArgs ?? {})} [${r.outcome}] ${r.why.join('; ')}`;
    out.push(`| ${r.grade} | ${esc(r.q)} | ${r.role} | ${esc(`${r.expectTool} ${JSON.stringify(r.expectArgs)}`)} | ${esc(got)} | ${r.via} | ${esc(r.answer)} |`);
  }
  const errs = rows.filter((r) => r.grade === 'ERROR');
  if (errs.length) out.push('', '## Errors (not graded, will rerun)', ...errs.map((r) => `- ${r.q}: ${r.error}`));
  fs.writeFileSync(SUMMARY, out.join('\n') + '\n');
  console.log(out.slice(0, 3).join('\n'));
  return g.length;
};

(async () => {
  const { rows: us } = await pool.query("SELECT id, username, role, location_id FROM invex.users WHERE username IN ('askadmin','asksub','askstaff')");
  const users = Object.fromEntries(Object.entries(USERNAME).map(([role, name]) => [role, us.find((u) => u.username === name)]));
  const locations = await askModel.listLocationNames(null);
  let stopped = false;
  let skip = false;

  for (const item of items) {
    if (done.has(item.q + '|' + item.role)) continue;
    const user = users[item.role];
    const record = (extra) => fs.appendFileSync(RESULTS, JSON.stringify({
      q: item.q, role: item.role, lang: (item.note?.match(/^\[(\w+)\]/) ?? [, 'none'])[1], expectTool: item.expect.tool, expectArgs: item.expect.args ?? {}, ...extra,
    }) + '\n');
    let reply;
    let attempt = 0;
    skip = false;
    for (;;) {
      await pool.query('DELETE FROM invex.ask_history WHERE user_id = $1', [user.id]);
      calls = 0; firstPick = null; last429 = '';
      try {
        reply = await ask({ user, question: item.q, history: [] });
        break;
      } catch (err) {
        if (/tokens per day/i.test(last429)) { stopped = true; skip = true; reply = null; break; }
        if (err.code === 'AI_BUSY' && attempt++ === 0) { console.log('429, waiting 70s'); await sleep(70000); continue; }
        record({ grade: 'ERROR', error: `${err.code ?? ''} ${err.message}`.trim() });
        console.log(`ERROR ${item.q}: ${err.message}`);
        break;
      }
    }
    if (skip) { console.log(`Daily Groq limit: skipped (not recorded) ${item.q}`); continue; }
    if (reply) {
      const pickedRule = !reply.source && calls === 0 ? matchRule(item.q, { role: item.role, locations }) : null;
      const gr = grade(item, reply, pickedRule && { tool: pickedRule.tool, args: pickedRule.args });
      const path_ = reply.via === 'rule' ? 'rule' : reply.via === 'checked' || reply.via === 'unchecked' ? 'AI-checked' : reply.via ?? 'refused';
      record({
        grade: gr.grade, why: gr.why, outcome: reply.outcome, via: reply.via, path: path_, groqCalls: calls,
        gotTool: reply.source?.tool ?? null, gotArgs: reply.source?.params ?? null, choices: reply.choices ?? null,
        answer: reply.answer, rowCount: reply.rows.length,
      });
      console.log(`${gr.grade} [${reply.via}/${reply.outcome}] ${item.q} ${gr.why.join('; ')}`);
    }
    if (calls > 0) await sleep(25000);
  }
  const n = writeSummary();
  console.log(`graded ${n}/${items.length}${stopped ? ' (daily limit hit; Groq questions skipped)' : ''}`);
  await pool.end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
