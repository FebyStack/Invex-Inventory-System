// Ask Invex phrase rules: common questions pick their query without any AI call. Pure, no I/O.
// matchRule(question, { role, locations }) -> { tool, args } | null. Never guesses: two tools, two locations,
// or a trailing "sa/at/in ..." that is neither a location nor a time word all give null (the checked AI path).
const { normalizeQuestion, isShorthand } = require('../models/askModel');
const { PAGES } = require('./askTools');
const { readTime } = require('./askTime');

const FAST = ['pinakakusog mahalin', 'kusog mahalin', 'best seller', 'best sellers', 'bestseller', 'fast moving', 'fast movers', 'top selling'];
const SLOW = ['pinakahinay mahalin', 'hinay mahalin', 'slow moving', 'slow movers', 'dili mahalin'];
const PHRASES = {
  low_stock: ['hapit na mahurot', 'ubos na', 'kulang og stock', 'kulang ug stock', 'low stock', 'malapit nang maubos', 'running low',
    'what is low', 'what s low', 'kinahanglan i order', 'need to order'],
  expiring_batches: ['ma expire', 'mo expire', 'mag e expire', 'expire', 'expired', 'expiring', 'expiry'],
  orders: ['order', 'orders', 'transfer', 'transfers', 'nisulod', 'nigawas', 'received', 'incoming', 'outgoing'],
  top_movers: [...FAST, ...SLOW],
};
const ORDER_TYPES = {
  TRANSFER: ['transfer', 'transfers', 'gibalhin'],
  IN: ['nisulod', 'received', 'incoming', 'in orders', 'stock in'],
  OUT: ['nigawas', 'outgoing', 'out orders', 'stock out'],
};
const OPEN = ['adto ta sa', 'adto sa', 'ablihi ang', 'ablihi', 'open the', 'open', 'go to'];
// Longest first, so "pila pay nabilin nga" wins over a shorter phrase inside it.
const PRODUCT = ['pila pay nabilin nga', 'pila pa ang nabilin nga', 'naa pa bay', 'naa pay', 'how many', 'stock sa', 'stock of', 'ilan pa ang'];
const GENERIC = new Set(['product', 'products', 'produkto', 'item', 'items', 'stock']);
const TRAILING = /[\s?!.,]+$|\s+(?:karon|today|ngayon|now|left|remaining|nabilin|do we have|in stock|pa|diri|here)$/i;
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

// The product after a stock phrase, from the question as typed, without "?", time words or a trailing location.
const productOf = (question, q, locations) => {
  const phrase = PRODUCT.find((p) => q.includes(` ${p} `));
  if (!phrase) return null;
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${phrase.split(' ').join('[^\\p{L}\\p{N}]+')}[^\\p{L}\\p{N}]+(.+)$`, 'iu');
  let text = question.match(pattern)?.[1] ?? '';
  for (let before = null; before !== text;) {
    before = text;
    text = text.replace(TRAILING, '');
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

  const product = productOf(question, q, locations);
  const tools = Object.keys(PHRASES).filter((t) => has(q, PHRASES[t]));
  if (product) tools.push('stock_of_product');
  if (tools.length !== 1) return null;
  const [tool] = tools;

  const args = {};
  if (tool === 'orders') {
    const types = Object.keys(ORDER_TYPES).filter((t) => has(q, ORDER_TYPES[t]));
    if (types.length > 1) return null;
    if (types.length === 1) [args.type] = types;
  }
  if (tool === 'top_movers') {
    if (has(q, FAST) && has(q, SLOW)) return null;
    args.direction = has(q, FAST) ? 'fast' : 'slow';
  }
  if (tool === 'stock_of_product') args.product = product;

  const { names, tail } = findLocations(q, locations);
  if (names.size > 1 || (tail === 'other' && tool !== 'stock_of_product')) return null;
  if (names.size === 1) [args.location] = names;
  return { tool, args };
}

module.exports = { matchRule };
