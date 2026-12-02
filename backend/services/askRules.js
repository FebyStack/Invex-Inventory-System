// Ask Invex phrase rules: common questions pick their query without any AI call. Pure, no I/O.
// matchRule(question, { role, locations }) -> { tool, args } | null. Never guesses: two tools, two locations,
// or a trailing "sa/at/in ..." that is neither a location nor a time word all give null (the checked AI path).
const { normalizeQuestion, isShorthand } = require('../models/askModel');
const { PAGES } = require('./askTools');
const { readTime } = require('./askTime');

const FAST = ['pinakakusog mahalin', 'pinakakusog', 'pinakamabenta', 'kusog mahalin', 'best seller', 'best sellers', 'bestseller', 'fast moving', 'fast movers', 'top selling'];
const SLOW = ['pinakahinay mahalin', 'hinay mahalin', 'slow moving', 'slow movers', 'dili mahalin'];
const PHRASES = {
  low_stock: ['hapit na mahurot', 'ubos na', 'kulang og stock', 'kulang ug stock', 'low stock', 'malapit nang maubos', 'running low',
    'what is low', 'what s low', 'kinahanglan i order', 'need to order'],
  expiring_batches: ['ma expire', 'mo expire', 'mag e expire', 'expire', 'expired', 'expiring', 'expiry'],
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

const OPEN = ['adto ta sa', 'adto sa', 'ablihi ang', 'ablihi', 'open the', 'open', 'go to'];
// Longest first, so "pila pay nabilin nga" wins over a shorter phrase inside it.
const MOVEMENT = ['lihok sa stock sa', 'lihok sa stock ng', 'lihok sa', 'movements of', 'movement of', 'movements sa', 'movement sa', 'movements ng',
  'history of', 'history sa', 'history ng', 'kasaysayan sa', 'kasaysayan ng', 'nahitabo sa'];
const PRODUCT = ['pila pay nabilin nga', 'pila pa ang nabilin nga', 'naa pa bay', 'naa pay', 'how many', 'stock sa', 'stock of', 'ilan pa ang'];
const GENERIC = new Set(['product', 'products', 'produkto', 'item', 'items', 'stock']);
const TRAILING = /[\s?!.,]+$|\s+(?:karon|today|ngayon|now|left|remaining|nabilin|do we have|in stock|pa|diri|here|po|ba|bay|na|please|pls|lang|natin)$/i;
const CONNECTOR = /\s+(?:sa|sulod|ng|nga|ang|in|at|for|of|within|last|the)$/i;
const PREPS = new Set(['sa', 'at', 'in', 'for']);

const has = (q, phrases) => phrases.some((p) => q.includes(` ${p} `));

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

// The product after a stock phrase, from the question as typed, without "?", time words or a trailing location.
const productOf = (question, q, locations, phrases) => {
  const phrase = phrases.find((p) => q.includes(` ${p} `));
  if (!phrase) return null;
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${phrase.split(' ').join('[^\\p{L}\\p{N}]+')}[^\\p{L}\\p{N}]+(.+)$`, 'iu');
  let text = question.match(pattern)?.[1] ?? '';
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
};

function matchRule(question, { role, locations = [] }) {
  const q = ` ${normalizeQuestion(question)} `;

  // "open X" / "adto sa X": the whole question is the command and a page the role may open.
  const verb = OPEN.find((v) => q.startsWith(` ${v} `));
  if (verb) {
    const name = q.slice(verb.length + 2).trim().replace(/ page$/, '');
    const page = PAGES.find((p) => normalizeQuestion(p.key) === name || normalizeQuestion(p.label) === name);
    if (page) return page.roles.includes(role) ? { tool: 'open_page', args: { page: page.key } } : null;
  }

  if (has(q, WRITE) || WRITE_TRANSFER.test(q)) return null;
  if (TIME_UNIT.test(q) && readTime(question) === null) return null;

  // Movement and transfer phrases win over the generic "stock sa X" pattern.
  const moving = MOVEMENT.some((p) => q.includes(` ${p} `));
  const transferring = has(q, ORDER_TYPES.TRANSFER);
  const product = productOf(question, q, locations, moving ? MOVEMENT : transferring ? PRODUCT.filter((p) => !p.startsWith('stock ')) : PRODUCT);
  const tools = Object.keys(PHRASES).filter((t) => has(q, PHRASES[t]));
  if (product) tools.push(moving ? 'product_movements' : 'stock_of_product');
  if (tools.length !== 1) return null;
  const [tool] = tools;
  const hasProduct = tool === 'stock_of_product' || tool === 'product_movements';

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

  const { names, tail } = findLocations(q, locations);
  if (names.size > 1 || (tail === 'other' && !hasProduct)) return null;
  if (names.size === 1) [args.location] = names;
  return { tool, args };
}

module.exports = { matchRule, mentionedLocations };
