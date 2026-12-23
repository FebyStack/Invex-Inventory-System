const { sameStrength, deniedBy, normaliseStrength, normaliseName } = require('../src/utils/strength');

// Which saved product a photo of a box shows. A person confirms every answer, but people tap Yes: so a match needs the
// same name, certainly the same strength, and no other product that could be meant. Everything else is a choice between
// photos, or "not recognised" (scan the barcode).

const NOT_RECOGNISED = { result: 'none', reason: 'not_recognised' };

const words = (...texts) => new Set(texts.flatMap((text) => String(text ?? '').split(/[\s\-/(),;:|]+/)).map(normaliseName).filter((w) => /[\p{L}\p{N}]/u.test(w)));
const printed = (read) => words(read.name, read.front_text, read.back_text);
const sameName = (product, read) => Boolean(read.name) && normaliseName(read.name) === normaliseName(product.name);
/** Every word of the product's name is on the box, whatever else is. */
const namedOnBox = (product, onBox) => { const name = words(product.name); return name.size > 0 && [...name].every((word) => onBox.has(word)); };

/** Most words in common first: with the name read, then with the saved photos, maker and form. */
function closestFirst(products, read) {
  const onBox = words(read.name, read.front_text, read.back_text, read.maker, read.form);
  const score = (p) => (sameName(p, read) ? 1000 : 0) + [...words(p.name, p.front_text, p.back_text, p.maker, p.form)].filter((w) => onBox.has(w)).length;
  return products.map((p) => [score(p), p]).sort(([a, p], [b, q]) => b - a || p.id - q.id).map(([, p]) => p);
}

function answer(result, products, read) {
  if (products.some((p) => p.is_controlled)) return { result: 'none', reason: 'needs_barcode' };
  if (result === 'match') return { result, product_id: products[0].id };
  return { result, product_ids: closestFirst(products, read).slice(0, 3).map((p) => p.id) };
}

/**
 * `read` is what readBox returned, `products` every product with its `barcodes` (codes). Returns
 * { result: 'match', product_id } | { result: 'choose', product_ids } | { result: 'none', reason }.
 */
function match(read, products) {
  if (read.strength && deniedBy(read.strength, `${read.front_text ?? ''}\n${read.back_text ?? ''}`)) return NOT_RECOGNISED;
  // '' when nothing readable: never "the same" as a product without one.
  const strength = normaliseStrength(read.strength);
  const agrees = (p) => (strength ? Boolean(normaliseStrength(p.strength)) && sameStrength(p.strength, read.strength) : !normaliseStrength(p.strength));

  const onBox = printed(read);
  const named = products.filter((p) => sameName(p, read) || namedOnBox(p, onBox));
  const unclear = !strength && new Set(named.map((p) => normaliseStrength(p.strength))).size > 1; // which strength?

  // The digits may be misread, or used again by the maker, so they never overrule what is printed.
  const owners = products.filter((p) => read.barcode && p.barcodes.includes(read.barcode));
  if (owners.length) {
    const same = owners.filter((p) => sameName(p, read) && agrees(p));
    if (same.length === 1 && !unclear) return answer('match', same, read);
    const possible = owners.filter((p) => !strength || !normaliseStrength(p.strength) || agrees(p));
    return possible.length ? answer('choose', possible, read) : NOT_RECOGNISED;
  }

  if (unclear) return NOT_RECOGNISED;
  const agreeing = named.filter(agrees);
  if (agreeing.length === 1 && sameName(agreeing[0], read)) return answer('match', agreeing, read);
  if (agreeing.length) return answer('choose', agreeing, read);
  return strength || !named.length ? NOT_RECOGNISED : answer('choose', named, read);
}

module.exports = { match };
