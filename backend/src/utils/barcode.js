// Scanned codes. A product number (GTIN) is printed as 8, 12, 13 or 14 digits, alone or inside a GS1 code that also holds
// the lot and the expiry date; all of them become the same 14 digits. Any other code is kept as the text it is.
const MAX_CODE = 100;
const GS = '\x1d'; // ends a GS1 field of no fixed length

/** 14 digits for a product number with the right check digit, else null. */
function toGtin(text) {
  if (!/^(\d{8}|\d{12,14})$/.test(text) || !Number(text)) return null;
  const digits = text.padStart(14, '0');
  const sum = [...digits].reduce((total, digit, i) => total + digit * (i % 2 ? 1 : 3), 0);
  return sum % 10 ? null : digits;
}

/** YYMMDD as YYYY-MM-DD, day 00 as the last day of the month; null when there is no such date. */
function toDate(text) {
  const [, yy, mm, dd] = /^(\d\d)(\d\d)(\d\d)$/.exec(text) || [];
  if (!yy) return null;
  const last = new Date(Date.UTC(2000 + Number(yy), Number(mm), 0)).getUTCDate();
  if (mm < '01' || mm > '12' || Number(dd) > last) return null;
  return `20${yy}-${mm}-${dd === '00' ? last : dd}`;
}

const toText = (text) => (/^[!-~]{1,20}$/.test(text) ? text : null);
const toCount = (text) => (/^\d{1,8}$/.test(text) ? Number(text) : null);

// The GS1 fields Invex uses. 02 is the product inside a case, with 37 how many of it.
const FIELDS = {
  __proto__: null, // looked up with names from a link
  '01': ['code', toGtin], '02': ['code', toGtin], 10: ['lot', toText], 17: ['expiry', toDate], 21: ['serial', toText],
  30: ['count', toCount], 37: ['count', toCount],
};
// How many characters a field of fixed length has, its number included, by its first two digits (GS1 General Specifications 7.8).
const LENGTHS = { '00': 20, '01': 16, '02': 16, '03': 16, '04': 18, 20: 4, 41: 16 };
for (let ai = 11; ai <= 19; ai += 1) LENGTHS[ai] = 8;
for (let ai = 31; ai <= 36; ai += 1) LENGTHS[ai] = 10;

/** The used fields among [number, value] pairs; null when one is not valid, comes twice, or no product number is there. */
function readFields(pairs) {
  const found = {};
  for (const [ai, value] of pairs) {
    if (!FIELDS[ai]) continue;
    const [name, read] = FIELDS[ai];
    const result = read(value);
    if (result === null || name in found) return null;
    found[name] = result;
  }
  return found.code ? found : null;
}

/** Fields one after the other, as a scanner sends them: 0104800000000033 17280331 10LOT<GS>21… */
function readElements(text) {
  const pairs = [];
  let rest = text;
  while (rest) {
    const ai = rest.slice(0, 2);
    if (!/^\d\d$/.test(ai)) return null;
    const end = rest.indexOf(GS);
    const length = LENGTHS[ai] ?? (end < 0 ? rest.length : end);
    const field = rest.slice(0, length);
    if (field.length < (LENGTHS[ai] ?? 3) || field.includes(GS)) return null;
    pairs.push([ai, field.slice(2)]);
    rest = rest.slice(length).replace(/^\x1d/, '');
  }
  return readFields(pairs);
}

/** The same with the numbers in brackets, as printed under the code: (01)04800000000033(17)280331(10)LOT */
const readBrackets = (text) => readFields(
  [...text.matchAll(/\((\d{2,4})\) ?(.*?) ?(?=\(\d{2,4}\)|$)/g)].map(([, ai, value]) => [ai, value]));

/** GS1 Digital Link: https://id.gs1.org/01/04800000000033/10/LOT?17=280331 */
function readLink(text) {
  try {
    const url = new URL(text);
    const path = url.pathname.split('/').map(decodeURIComponent);
    const at = path.indexOf('01');
    if (at < 0) return null;
    const pairs = [...url.searchParams];
    for (let i = at; i < path.length; i += 2) pairs.push([path[i], path[i + 1] ?? '']);
    return readFields(pairs);
  } catch {
    return null; // not an address, or a broken % in it
  }
}

/**
 * What a scanned (or typed) code says: { code, lot, expiry, serial, count }, null for what it does not hold. `code` is what
 * invex.product_barcodes stores; null when there is nothing to store. A GS1 code that is not right in every used field is
 * taken as plain text, so it matches no product instead of a wrong one.
 */
function parseCode(raw) {
  const answer = (found) => ({ code: null, lot: null, expiry: null, serial: null, count: null, ...found });
  if (typeof raw !== 'string' || raw.length > 500) return answer();
  const [, symbol, body] = /^\s*(\][A-Za-z]\d)?([^]*)$/.exec(raw); // some scanners say first what kind of code it was
  const sent = body.trim();
  const text = sent.replace(/^\x1d/, '');
  const gs1 = ([']d2', ']C1', ']Q3', ']e0'].includes(symbol) || sent !== text || toGtin(text.slice(2, 16))) && readElements(text);
  const found = gs1 || (text.startsWith('(') && readBrackets(text)) || (/^https?:/i.test(text) && readLink(text));
  if (found) return answer(found);
  const plain = text.replace(/[\x00-\x1f\x7f]/g, '').trim();
  const code = toGtin(plain.replaceAll(' ', '')) || plain;
  return answer({ code: code.length <= MAX_CODE ? code || null : null });
}

module.exports = { parseCode, toGtin, toDate };
