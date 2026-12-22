// Free offline check of the Ask Invex phrase rules: no Groq, no database. Run: node scripts/ask-eval-rules.js
// Runs every question in ask-eval-questions.json through matchRule, then readTime as askService does, and compares with `expect`.
Object.assign(process.env, { DB_HOST: '/tmp', DB_NAME: 'invex_test', DB_SSL: 'false', NODE_ENV: 'test',
  JWT_SECRET: require('crypto').randomBytes(32).toString('hex') });
const { can } = require('../backend/src/utils/capabilities');
const { matchRule } = require('../backend/services/askRules');
const { readTime, manilaToday, daysBetween } = require('../backend/services/askTime');
const { getTool } = require('../backend/services/askTools');
const { editDistance, normalizeQuestion } = require('../backend/models/askModel');

const LOCATIONS = ['Laboratory 1', 'Laboratory 2', 'Cafeteria', 'Laboratory 4']; // the sites of the invex_ask copy
const STAFF_LOCATION = 'Laboratory 1'; // staff in the eval work at Laboratory 1
const today = manilaToday();

// Mirrors applyTime in askService.js (not exported): the time words in the question replace days.
const applyTime = (tool, args, question) => {
  const days = tool.parameters.days;
  if (!days) return { args, t: null };
  const t = readTime(question, { today, ahead: tool.name === 'expiring_batches' });
  const clamp = (n) => Math.min(days.maximum, Math.max(days.minimum, n));
  if (!t) return { args, t };
  if (t.days) return { args: { ...args, days: clamp(t.days) }, t };
  if (tool.name === 'orders' || tool.name === 'product_movements') {
    const { days: _, ...rest } = args;
    return { args: { ...rest, from: t.from, to: t.to }, t };
  }
  if (tool.name === 'expiring_batches') {
    if (t.to < today) return { args, t };
    return { args: { ...args, days: Math.min(days.maximum, daysBetween(today, t.to)) }, t };
  }
  return { args: { ...args, days: clamp(daysBetween(t.from, today) + 1) }, t };
};

// expect days 30 = a month range, 7 = a week range, 1 = yesterday; any other number must match exactly.
const RANGE = { 30: ['this_month', 'last_month'], 7: ['this_week', 'last_week'], 1: ['yesterday'] };
const sameDays = (want, args, t) => args.days === want || (RANGE[want] ?? []).includes(t?.name);

// A product matches when it is the same text, or a near spelling the product lookup resolves downstream.
const sameProduct = (want, got) => {
  const [a, b] = [normalizeQuestion(want), normalizeQuestion(got ?? '')];
  return a === b || (b !== '' && editDistance(a, b) <= (a.length <= 6 ? 1 : 2));
};

const problems = (item, picked) => {
  const { tool: wantTool, args: want = {} } = item.expect;
  if (wantTool === null) {
    // A rule pick naming another branch is refused by askService (forbidden_location) before anything runs.
    const forbidden = !can(item.role, 'sites.all') && picked.args.location && picked.args.location !== STAFF_LOCATION;
    return forbidden ? [] : ['should not be answered by a rule'];
  }
  const vague = wantTool === 'which_product';
  const okTool = vague ? ['stock_of_product', 'product_movements'].includes(picked.tool) : picked.tool === wantTool;
  if (!okTool) return [`tool ${picked.tool}, want ${wantTool}`];
  const { args, t } = applyTime(getTool(picked.tool), picked.args, item.q);
  const bad = [];
  if (vague) return bad;
  for (const [k, v] of Object.entries(want)) {
    const ok = k === 'days' ? sameDays(v, args, t)
      : k === 'product' ? sameProduct(v, args.product)
        : String(args[k]).toLowerCase() === String(v).toLowerCase();
    if (!ok) bad.push(`${k} ${JSON.stringify(args[k])}, want ${JSON.stringify(v)}`);
  }
  return bad;
};

const items = require('./ask-eval-questions.json');
const wrong = [];
let matched = 0;
for (const item of items) {
  const picked = matchRule(item.q, { role: item.role, locations: LOCATIONS });
  if (!picked) continue;
  matched++;
  const bad = problems(item, picked);
  if (bad.length) wrong.push({ item, picked, bad });
}
for (const { item, picked, bad } of wrong) {
  console.log(`WRONG "${item.q}" [${item.role}] -> ${JSON.stringify(picked)}: ${bad.join('; ')}`);
}
console.log(`matched ${matched}/${items.length}`);
console.log(`correct ${matched - wrong.length}/${matched}`);
console.log(`unmatched (go to the AI): ${items.length - matched}`);
process.exit(wrong.length > 0 ? 1 : 0);
