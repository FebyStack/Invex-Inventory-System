// Ask Invex phrase rules: common questions pick their query without any AI call. Pure, no I/O.
// matchRule(question, { role, locations }) -> { tool, args } | null. Never guesses: two tools, two locations,
// or a trailing "sa/at/in ..." that is neither a location nor a time word all give null (the checked AI path).
const { normalizeQuestion, isShorthand } = require('../models/askModel');
const { PAGES, getTool } = require('./askTools');
const { readTime } = require('./askTime');

const FAST = ['pinakakusog mahalin', 'pinakakusog', 'pinakamabenta', 'kusog mahalin', 'best seller', 'best sellers', 'bestseller', 'fast moving', 'fast movers', 'top selling'];
const SLOW = ['pinakahinay mahalin', 'hinay mahalin', 'slow moving', 'slow movers', 'dili mahalin'];
const PHRASES = {
  low_stock: ['hapit na mahurot', 'ubos na', 'kulang og stock', 'kulang ug stock', 'low stock', 'malapit nang maubos', 'running low',
    'what is low', 'what s low', 'kinahanglan i order', 'need to order'],
  expiring_batches: ['ma expire', 'mo expire', 'mag e expire', 'expire', 'expired', 'expiring', 'expiry', 'naexpire'],
  orders: ['order', 'orders', 'transfer', 'transfers', 'gibalhin', 'ibinalhin', 'inilipat', 'nisulod', 'nigawas', 'lumabas', 'nilabas',
    'pumasok', 'received', 'incoming', 'outgoing'],
  top_movers: [...FAST, ...SLOW],
};
const ORDER_TYPES = {
  TRANSFER: ['transfer', 'transfers', 'gibalhin', 'ibinalhin', 'inilipat'],
  IN: ['nisulod', 'pumasok', 'received', 'incoming', 'in orders', 'stock in'],
  OUT: ['nigawas', 'lumabas', 'nilabas', 'outgoing', 'out', 'out orders', 'stock out'],
};
// A request to change data is never a question: the AI path refuses it.
const WRITE = ['usba', 'ilisi', 'i delete', 'delete', 'papasa', 'burahin', 'tanggalin', 'palitan', 'baguhin', 'idagdag', 'i add', 'add',
  'i transfer', 'ibalhin', 'remove', 'change', 'update', 'set', 'create', 'edit'];
const WRITE_TRANSFER = /(?:^| )transfer (?:ang )?\d/;
// Unit words of a time phrase that readTime does not know ("next 2 months", "this year"): the time would be dropped.
const TIME_UNIT = /(?:^| )(?:week|weeks|month|months|year|years|linggo|semana|semanaha|buwan|bulan|bulana|tuig|taon|adlaw|araw|day|days|tomorrow|bukas|ugma|kagabi)(?: |$)/;
const TOP_N = /(?:^| )(?:top (\d+)|(\d+) ka pinakakusog)(?: |$)/;

// "Who did what": the activity log (admins only; sub admins see their own location). No location filter exists.
const ACTIVITY = ['unsay gibuhat sa', 'unsay gibuhat ni', 'ano ginawa ng', 'ano ang ginawa ng', 'anong ginawa ng', 'kinsay nag login',
  'kinsa ang nag login', 'sino ang gumawa', 'sino ang nag login', 'activity sa'];
const WHAT_DID = /(?:^| )what did (?!we |i |you )\S+(?: \S+)? do(?: |$)/;

// Audit trail words (table_name values the triggers in 005_audit_logs.sql write) and change verbs, on normalised text.
const AUDIT_TABLES = {
  products: ['products', 'produkto'], users: ['users', 'user', 'account', 'accounts'], orders: ['orders', 'order'],
  product_batches: ['batches', 'batch'], product_stock: ['stock', 'product stock'], stock_adjustments: ['adjustments', 'adjustment'],
};
const AUDIT_ACTIONS = {
  DELETE: ['delete', 'deleted', 'gitangtang', 'binura', 'tinanggal', 'removed'],
  UPDATE: ['binago', 'gibag o', 'gi usab', 'gi edit', 'changed', 'updated', 'edited'],
  INSERT: ['gi insert', 'gidugang', 'nagdagdag', 'idinagdag', 'added', 'inserted', 'created'],
};
const named = (q, map) => Object.keys(map).filter((k) => has(q, map[k]));
/** auditWords(question) -> { tables, actions }: every audited table and change action the question names. */
const auditWords = (question) => {
  const q = ` ${normalizeQuestion(question)} `;
  return { tables: named(q, AUDIT_TABLES), actions: named(q, AUDIT_ACTIONS) };
};

// Sales, revenue, income or profit: Invex records stock values and order quantities, never sale prices.
const REVENUE = ['revenue', 'sales', 'income', 'profit', 'profits', 'earnings', 'earned', 'kinita', 'kumita', 'ginansya', 'benta',
  'money did we make', 'money do we make', 'made money', 'make money'];
const asksRevenue = (question) => {
  const q = ` ${normalizeQuestion(question)} `;
  return has(q, REVENUE) || (has(q, ['kita']) && has(q, ['pila', 'magkano', 'how much']));
};

const OPEN = ['adto ta sa', 'adto sa', 'adto', 'ablihi ang', 'ablihi', 'buksan ang', 'buksan', 'open the', 'open', 'go to', 'pumunta sa', 'punta sa'];
const OPEN_FILLER = /^(?:(?:ang|sa|ta|ng|the|to) )+/;
// Longest first, so "pila pay nabilin nga" wins over a shorter phrase inside it.
const MOVEMENT = ['lihok sa stock sa', 'lihok sa stock ng', 'lihok sa', 'movements of', 'movement of', 'movements sa', 'movement sa', 'movements ng',
  'history of', 'history sa', 'history ng', 'kasaysayan sa', 'kasaysayan ng', 'nahitabo sa'];
const PRODUCT = ['pila pay nabilin nga', 'pila pa ang nabilin nga', 'naa pa bay', 'naa pay', 'how many', 'stock sa', 'stock of', 'ilan pa ang'];
const GENERIC = new Set(['product', 'products', 'produkto', 'item', 'items', 'stock']);
const TRAILING = /[\s?!.,]+$|\s+(?:karon|today|ngayon|now|left|remaining|nabilin|do we have|in stock|pa|diri|here|po|ba|bay|na|please|pls|lang|natin)$/i;
const CONNECTOR = /\s+(?:sa|sulod|ng|nga|ang|in|at|for|of|within|last|the)$/i;
const PREPS = new Set(['sa', 'at', 'in', 'for']);

const has = (q, phrases) => phrases.some((p) => q.includes(` ${p} `));

// Run-out questions (the Forecast page's numbers): "when will X run out", "kanus-a mahurot ang X", "what should I reorder".
const RUN_OUT = ['run out', 'runs out', 'running out', 'mauubos', 'kailan maubos', 'kanus a mahurot', 'kanusa mahurot',
  'mahurot kanus a', 'mahurot kanusa', 'should i reorder', 'should we reorder', 'what to reorder', 'how much to reorder',
  'unsay i reorder', 'tatagal'];
const HOW_LONG = /(?:^| )how long (?:will|does|do|would|can) (?:\S+ )*last(?: |$)/;
const asksRunOut = (q) => has(q, RUN_OUT) || HOW_LONG.test(q);
// Where the product sits in a run-out question: [words before it, words after it or null for "to the end"]. First match wins.
const RUN_OUT_AT = [
  ['run out of', null], ['running out of', null], ['runs out of', null],
  ...['when will', 'when does', 'when do', 'when would'].map((w) => [w, 'run out']),
  ...['when will', 'when does', 'when do', 'when would'].map((w) => [w, 'runs out']),
  ...['how long will', 'how long does', 'how long do', 'how long would', 'how long can'].map((w) => [w, 'last']),
  ...['kanus a mahurot', 'kanusa mahurot', 'mahurot kanus a', 'mahurot kanusa', 'kailan mauubos', 'kailan maubos'].map((w) => [w, null]),
];
// Words that name no product: "how long will our stock last" asks about everything.
const NO_PRODUCT = new Set(['we', 'i', 'our', 'my', 'the', 'it', 'they', 'us', 'all', 'stock', 'stocks', 'inventory', 'supplies',
  'products', 'items', 'everything', 'things', 'ang', 'mga', 'atong', 'among', 'ato', 'amo', 'natin', 'namin', 'ating', 'aming',
  'yung', 'nato', 'ta']);
const LEADING = new Set([...NO_PRODUCT, 'of', 'sa', 'ng', 'nga', 'mahurot', 'mauubos', 'maubos']);
const STOCK_WORDS = new Set(['stock', 'stocks', 'inventory', 'supplies']);

// Already expired (past tense), unless a negation sits right before it ("not expired", "wala pa na-expire").
const EXPIRED = /(?<=^| )(?:expired|naexpire|na expire|nag expire|lapas na|past (?:the |its )?expiry)(?= |$)/g;
const NEGATED = /(?:^| )(?:not|dili|wala|hindi|di|isn t|aren t)(?: pa| pay| yet)? $/;
/** asksExpired(question) -> true when it asks about batches already expired, not ones about to expire. */
const asksExpired = (question) => {
  const q = normalizeQuestion(question);
  return [...q.matchAll(EXPIRED)].some((m) => !NEGATED.test(q.slice(0, m.index)));
};

/** namedPage(question) -> the PAGES entry an "open X" command names (by key or label, anywhere in the question), or null. */
const namedPage = (question) => {
  const q = ` ${normalizeQuestion(question)} `;
  for (const verb of OPEN) {
    const at = q.indexOf(` ${verb} `);
    if (at === -1) continue;
    const name = q.slice(at + verb.length + 2).trim().replace(OPEN_FILLER, '').replace(/ page$/, '');
    const page = PAGES.find((p) => normalizeQuestion(p.key) === name || normalizeQuestion(p.label) === name);
    if (page) return page;
  }
  return null;
};

// Audit history is super_admin only. Everyone below it is refused these; a sub_admin's plain activity words stay allowed.
const AUDIT_WORD = /(?:^| )audits?(?: |$)/;
const AUDIT_WHO = /(?:^| )(?:kinsay? nag (?:usab|delete|edit)|who (?:changed|deleted|edited)|what changed in the (?:database|db))(?: |$)/;
const asksAuditHistory = (question, role) => {
  if (role === 'super_admin') return false;
  const q = normalizeQuestion(question);
  return AUDIT_WORD.test(q) || (role === 'staff' && AUDIT_WHO.test(q));
};

// Location names whose words the text is exactly, else whose shorthand it is ("Store B" never also means "Store A").
const locationsIn = (text, locations) => {
  const exact = locations.filter((name) => normalizeQuestion(name) === text);
  return exact.length > 0 ? exact : locations.filter((name) => isShorthand(text, name));
};

/**
 * Locations the question names: whole names anywhere, plus a shorthand right after the last "sa/at/in/for".
 * tail: 'none' (no such word), 'ok' (a location and/or time words follow it), 'other' (anything else follows).
 */
const findLocations = (q, locations) => {
  const names = new Set(locations.filter((name) => q.includes(` ${normalizeQuestion(name)} `)));
  const words = q.trim().split(' ');
  const at = words.findLastIndex((w) => PREPS.has(w));
  if (at === -1) return { names, tail: 'none' };
  const tail = words.slice(at + 1);
  let tailOk = tail.length > 0 && readTime(`${words[at]} ${tail.join(' ')}`) !== null;
  // The longest run of words that names a location wins ("laboratory 1 karon": "laboratory 1", not "laboratory").
  for (let k = Math.min(3, tail.length); k >= 1; k--) {
    const rest = tail.slice(k).join(' ');
    const found = rest && readTime(rest) === null ? [] : locationsIn(tail.slice(0, k).join(' '), locations);
    if (found.length > 0) {
      found.forEach((n) => names.add(n));
      tailOk = true;
      break;
    }
  }
  return { names, tail: tailOk ? 'ok' : 'other' };
};

/**
 * Every location the question mentions, with the rules' matcher: whole names anywhere, plus the longest run of
 * words (up to 3) right after any "sa/at/in/for" that is a name or a shorthand ("lab 2", "cafe"). askService uses it
 * to correct the location of a pick, which the AI often leaves out.
 */
const mentionedLocations = (question, locations) => {
  const q = ` ${normalizeQuestion(question)} `;
  const names = new Set(locations.filter((name) => q.includes(` ${normalizeQuestion(name)} `)));
  const words = q.trim().split(' ');
  words.forEach((w, at) => {
    if (!PREPS.has(w)) return;
    for (let k = 3; k >= 1; k--) {
      const found = locationsIn(words.slice(at + 1, at + 1 + k).join(' '), locations);
      if (found.length > 0) {
        found.forEach((n) => names.add(n));
        return;
      }
    }
  });
  return [...names];
};

const SEP = '[^\\p{L}\\p{N}]+';
const words = (phrase) => phrase.split(' ').join(SEP);

// The product after a stock phrase, from the question as typed, without "?", time words or a trailing location.
const productOf = (question, q, locations, phrases) => {
  const phrase = phrases.find((p) => q.includes(` ${p} `));
  if (!phrase) return null;
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${words(phrase)}${SEP}(.+)$`, 'iu');
  return cleanProduct(question.match(pattern)?.[1] ?? '', locations);
};

/** The product a run-out question names, or null when it asks about all stock. */
const runOutProduct = (question, locations) => {
  for (const [before, after] of RUN_OUT_AT) {
    const tail = after ? `${SEP}${words(after)}(?:[^\\p{L}\\p{N}]|$)` : '$';
    const text = question.match(new RegExp(`(?:^|[^\\p{L}\\p{N}])${words(before)}${SEP}(.+?)${tail}`, 'iu'))?.[1];
    if (!text) continue;
    // Leading filler goes ("our stock of"), and stock words anywhere ("hotdog stock"); "sa Cafeteria" stays for cleanProduct.
    const all = text.trim().split(/\s+/);
    const start = all.findIndex((w) => !LEADING.has(normalizeQuestion(w)));
    const kept = (start === -1 ? [] : all.slice(start)).filter((w) => !STOCK_WORDS.has(normalizeQuestion(w))).join(' ');
    const product = cleanProduct(kept, locations);
    if (product) return product;
  }
  return null;
};

function cleanProduct(raw, locations) {
  let text = raw;
  for (let before = null; before !== text;) {
    before = text;
    text = text.replace(TRAILING, '').replace(CONNECTOR, '');
    const words = text.trim().split(/\s+/);
    // The shortest trailing run of words that readTime reads is a time phrase, not part of the name.
    const at = words.findLastIndex((_, i) => readTime(words.slice(i).join(' ')) !== null);
    if (at >= 0) text = words.slice(0, at).join(' ');
    const loc = text.match(/^(.*\S)\s+(?:sa|at|in|for)\s+(.+)$/i);
    if (loc && locationsIn(normalizeQuestion(loc[2]), locations).length > 0) [, text] = loc;
  }
  const norm = normalizeQuestion(text);
  if (!norm || norm.split(' ').some((w) => GENERIC.has(w)) || locationsIn(norm, locations).length > 0) return null;
  return text.trim();
}

function matchRule(question, { role, locations = [] }) {
  const q = ` ${normalizeQuestion(question)} `;

  // "open X" / "adto sa X": a page the role may open.
  const page = namedPage(question);
  if (page) return page.roles.includes(role) ? { tool: 'open_page', args: { page: page.key } } : null;

  if (has(q, WRITE) || WRITE_TRANSFER.test(q)) return null;

  if (has(q, ACTIVITY) || WHAT_DID.test(q)) {
    const words = auditWords(question);
    const audit = words.tables.length > 0 && words.actions.length > 0;
    if (!getTool('recent_activity').roles.includes(role) || audit || findLocations(q, locations).names.size > 0) return null;
    return { tool: 'recent_activity', args: {} };
  }
  if (TIME_UNIT.test(q) && readTime(question) === null) return null;

  // Movement and transfer phrases win over the generic "stock sa X" pattern.
  const moving = MOVEMENT.some((p) => q.includes(` ${p} `));
  const transferring = has(q, ORDER_TYPES.TRANSFER);
  // A run-out question reads its own product ("kanus-a mahurot ang stock sa hotdog" is not a stock question).
  const runOut = asksRunOut(q);
  const product = runOut ? runOutProduct(question, locations)
    : productOf(question, q, locations, moving ? MOVEMENT : transferring ? PRODUCT.filter((p) => !p.startsWith('stock ')) : PRODUCT);
  const tools = Object.keys(PHRASES).filter((t) => has(q, PHRASES[t]));
  if (runOut) tools.push('run_out');
  else if (product) tools.push(moving ? 'product_movements' : 'stock_of_product');
  if (tools.length !== 1) return null;
  const [tool] = tools;
  const hasProduct = tool === 'stock_of_product' || tool === 'product_movements' || (tool === 'run_out' && product !== null);

  const args = {};
  if (tool === 'orders') {
    const oq = q.replace(/ out of /g, ' ');
    const types = Object.keys(ORDER_TYPES).filter((t) => has(oq, ORDER_TYPES[t]));
    if (types.length > 1) return null;
    if (types.length === 1) [args.type] = types;
  }
  if (tool === 'top_movers') {
    if (has(q, FAST) && has(q, SLOW)) return null;
    args.direction = has(q, FAST) ? 'fast' : 'slow';
    const top = q.match(TOP_N);
    if (top) {
      const n = Number(top[1] ?? top[2]);
      if (n < 1 || n > 20) return null;
      args.limit = n;
    }
  }
  if (hasProduct) args.product = product;
  if (tool === 'expiring_batches' && asksExpired(question)) args.status = 'expired';
  if (tool === 'run_out') {
    // "next 2 weeks" sets the horizon (askTools snaps it to 7/14/30/60/90); a named range like "this month" goes to the AI.
    const t = readTime(question, { ahead: true });
    if (t && !t.days) return null;
    if (t) args.horizon = t.days;
  }

  const { names, tail } = findLocations(q, locations);
  if (names.size > 1 || (tail === 'other' && !hasProduct)) return null;
  if (names.size === 1) [args.location] = names;
  return { tool, args };
}

module.exports = { matchRule, asksRunOut, namedPage, asksAuditHistory, mentionedLocations, auditWords, asksRevenue, asksExpired };
