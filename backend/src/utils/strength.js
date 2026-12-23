// When two strengths, or two product names, mean the same thing. A 250 mg box taken for a 500 mg one can hurt someone, so
// whatever is not certain counts as different: the cost is one more product, or a barcode to scan.

// Spelling → [what it measures, its power of ten there]. Only units with one meaning whatever the capitals: MU (millions
// of units) and mU (thousandths of one) are left out on purpose.
const UNITS = new Map([
  ['g', 3, 'kg kgs kilogram kilograms'], ['g', 0, 'g gm gms gram grams'], ['g', -3, 'mg mgs milligram milligrams'],
  ['g', -6, 'mcg mcgs ug μg microgram micrograms'], ['g', -9, 'ng nanogram nanograms'],
  ['l', 0, 'l liter liters litre litres'], ['l', -3, 'ml mls cc milliliter milliliters millilitre millilitres'],
  ['iu', 0, 'iu'], ['u', 0, 'u unit units'], ['%', 0, '%'],
].flatMap(([kind, power, spellings]) => spellings.split(' ').map((spelling) => [spelling, [kind, power]])));

/** One amount ("0.25 g") as a text that is the same for all its spellings ("25e-2g"), or null when it is not clear. */
function amount(text) {
  const [, number, unit = ''] = /^([\d.,]+) ?([A-Za-zμ%]*)$/.exec(text) || [];
  const [kind, power] = unit ? UNITS.get(unit.toLowerCase()) || [] : ['', 0];
  if (!number || kind === undefined) return null;
  const plain = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(number) ? number.replaceAll(',', '') : number;
  const [, whole, part = ''] = /^(\d*)(?:\.(\d+))?$/.exec(plain) || [];
  if (!whole && !part) return null;
  // 5.000 IU is five to one maker and five thousand to another: it equals only itself, in the same unit.
  if (Number(whole) > 0 && part.length === 3) return `${plain} e${power}${kind}`;
  const [, digits, zeros] = /^0*(\d*?)(0*)$/.exec(whole + part);
  return `${digits || 0}e${digits ? power - part.length + zeros.length : 0}${kind}`;
}

/**
 * A strength in one spelling; '' when there is none. Amounts stay joined as they were printed, by "/" (in each) or "+" (and),
 * and are never worked out: 5 mg/5 mL and 10 mg/10 mL are two ampoules. What cannot be read is kept as it was written.
 */
function normaliseStrength(text) {
  const written = String(text ?? '').normalize('NFC').replaceAll('µ', 'μ').replace(/\s+/g, ' ').trim()
    .replace(/(\p{L})\.(?!\d)/gu, '$1').replace(/ per /gi, '/');
  const parts = written.split(/ ?([/+]) ?/).map((part, i, all) => {
    if (i % 2) return part;
    return amount(all[i - 1] === '/' && UNITS.has(part.toLowerCase()) ? `1 ${part}` : part); // "mg/mL" is in each 1 mL
  });
  if (!parts.includes(null)) return parts.join('');
  // Without a number capitals mean nothing ("FORTE"). With one they can: see MU and mU above.
  const kept = written.replace(/(?<!\d) | (?!\d)/g, '');
  return /\d/.test(kept) ? kept : kept.toLowerCase();
}

/** The amounts with a unit in a longer text, each in one spelling. */
const amountsIn = (text) => [...String(text ?? '').normalize('NFC').replaceAll('µ', 'μ').matchAll(/(?<![\d.,])(\d[\d.,]*) ?([A-Za-zμ]+|%)/g)]
  .map(([, number, unit]) => UNITS.has(unit.toLowerCase()) && amount(`${number} ${unit}`)).filter(Boolean);
const kindOf = (one) => one.replace(/^.*?e-?\d+/, '');

/** Does the printed text say other amounts than `strength`, and that one nowhere? Then one of the two was misread. */
function deniedBy(strength, text) {
  const printed = amountsIn(text);
  return amountsIn(strength).some((one) => !printed.includes(one) && printed.some((other) => kindOf(other) === kindOf(one)));
}

/** True only when both are certainly the same strength, or neither product has one. */
const sameStrength = (a, b) => normaliseStrength(a) === normaliseStrength(b);

/**
 * A name (or form, or maker) without capitals, accents, spaces and punctuation. What stands between two digits stays, and
 * so do + and %: 2.5 is not 25, and Rh+ is not Rh-.
 */
function normaliseName(text) {
  const written = String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase().trim();
  const name = written.replace(/[^\p{L}\p{M}\p{N}+%]+/gu, (gap, at) => (
    /\d/.test(written[at - 1] ?? '') && /\d/.test(written[at + gap.length] ?? '') ? gap.replace(/\s+/g, '') || ' ' : ''));
  return name || written;
}

/** The same text for two products means: the same name and certainly the same strength. */
const nameKey = ({ name, strength }) => JSON.stringify([normaliseName(name), normaliseStrength(strength)]);

module.exports = { sameStrength, deniedBy, normaliseStrength, normaliseName, nameKey };
