// The reader is loaded with the first picture, from our own files: the service worker keeps them for use offline. By
// itself zxing-wasm would get its wasm file from a public server, and never ask again after a failure.
let loading: Promise<typeof import('zxing-wasm/reader')> | null = null;
const wasmFile = async () => (await fetch((await import('zxing-wasm/reader/zxing_reader.wasm?url')).default)).arrayBuffer();
const reader = () => (loading ||= Promise.all([import('zxing-wasm/reader'), wasmFile()])
  .then(async ([zxing, wasmBinary]) => {
    await zxing.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
    return zxing;
  }).catch((e) => { loading = null; throw e; }));

/** Every barcode in the picture, as printed. A GS1 code starts with its kind ("]d2"), so its fields are never guessed. */
export async function readCodes(image: ImageData): Promise<string[]> {
  const { readBarcodes } = await reader();
  const found = await readBarcodes(image, {
    formats: ['EANUPC', 'Code128', 'Code39', 'ITF', 'DataMatrix', 'QRCode'], textMode: 'Plain', maxNumberOfSymbols: 8,
  });
  // ITF has no check of its own: stripes on a box can look like a short one. Its real use is the number of a case.
  return [...new Set(found.filter((code) => code.symbology !== 'ITF' || productNumber(code.text)).map((code) => (code.contentType === 'GS1' ? code.symbologyIdentifier : '') + code.text).filter(Boolean))];
}

// ---- What a code says: the rules of backend/src/utils/barcode.js, so the device finds the same product without a
// connection. database/tests/deviceScan.test.js reads the same codes with both.

const MAX_CODE = 100;
const GS = '\x1d'; // ends a GS1 field of no fixed length

/** 14 digits for a product number with the right check digit, else null. */
function toGtin(text: string) {
  if (!/^(\d{8}|\d{12,14})$/.test(text) || !Number(text)) return null;
  const digits = text.padStart(14, '0');
  const sum = [...digits].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 1 : 3), 0);
  return sum % 10 ? null : digits;
}

/** YYMMDD as YYYY-MM-DD, day 00 as the last day of the month; null when there is no such date. */
function toDate(text: string) {
  const [, yy, mm, dd] = /^(\d\d)(\d\d)(\d\d)$/.exec(text) ?? [];
  if (!yy) return null;
  const last = new Date(Date.UTC(2000 + Number(yy), Number(mm), 0)).getUTCDate();
  if (mm < '01' || mm > '12' || Number(dd) > last) return null;
  return `20${yy}-${mm}-${dd === '00' ? last : dd}`;
}

const toText = (text: string) => (/^[!-~]{1,20}$/.test(text) ? text : null);
const toCount = (text: string) => (/^\d{1,8}$/.test(text) ? Number(text) : null);

/** `code` is what Invex keeps; null when there is nothing to keep. `count`: how many the code says it stands for. */
export type Parsed = { code: string | null; lot: string | null; expiry: string | null; serial: string | null; count: number | null };

// The GS1 fields Invex uses. 02 is the product inside a case, with 37 how many of it.
const FIELDS = new Map<string, [keyof Parsed, (text: string) => string | number | null]>([
  ['01', ['code', toGtin]], ['02', ['code', toGtin]], ['10', ['lot', toText]], ['17', ['expiry', toDate]], ['21', ['serial', toText]],
  ['30', ['count', toCount]], ['37', ['count', toCount]],
]);
// How many characters a field of fixed length has, its number included, by its first two digits (GS1 General Specifications 7.8).
const LENGTHS: Record<string, number> = { '00': 20, '01': 16, '02': 16, '03': 16, '04': 18, 20: 4, 41: 16 };
for (let ai = 11; ai <= 19; ai += 1) LENGTHS[ai] = 8;
for (let ai = 31; ai <= 36; ai += 1) LENGTHS[ai] = 10;

/** The used fields among [number, value] pairs; null when one is not valid, comes twice, or no product number is there. */
function readFields(pairs: string[][]): Partial<Parsed> | null {
  const found: Record<string, string | number> = {};
  for (const [ai, value] of pairs) {
    const field = FIELDS.get(ai);
    if (!field) continue;
    const [name, read] = field;
    const result = read(value);
    if (result === null || name in found) return null;
    found[name] = result;
  }
  return found.code ? found : null;
}

/** Fields one after the other, as a scanner sends them: 0104800000000033 17280331 10LOT<GS>21… */
function readElements(text: string) {
  const pairs: string[][] = [];
  let rest = text;
  while (rest) {
    const ai = rest.slice(0, 2);
    if (!/^\d\d$/.test(ai)) return null;
    const end = rest.indexOf(GS);
    const length = LENGTHS[ai] ?? (end < 0 ? rest.length : end);
    const field = rest.slice(0, length);
    if (field.length < (LENGTHS[ai] ?? 3) || field.includes(GS)) return null;
    pairs.push([ai, field.slice(2)]);
    rest = rest.slice(length);
    if (rest.startsWith(GS)) rest = rest.slice(1);
  }
  return readFields(pairs);
}

/** The same with the numbers in brackets, as printed under the code: (01)04800000000033(17)280331(10)LOT */
const readBrackets = (text: string) => readFields(
  [...text.matchAll(/\((\d{2,4})\) ?(.*?) ?(?=\(\d{2,4}\)|$)/g)].map(([, ai, value]) => [ai, value]));

/** GS1 Digital Link: https://id.gs1.org/01/04800000000033/10/LOT?17=280331 */
function readLink(text: string) {
  try {
    const url = new URL(text);
    const path = url.pathname.split('/').map(decodeURIComponent);
    const at = path.indexOf('01');
    if (at < 0) return null;
    const pairs: string[][] = [...url.searchParams];
    for (let i = at; i < path.length; i += 2) pairs.push([path[i], path[i + 1] ?? '']);
    return readFields(pairs);
  } catch {
    return null; // not an address, or a broken % in it
  }
}

/** A GS1 code that is not right in every used field is taken as plain text, so it matches no product instead of a wrong one. */
export function parseCode(raw: string): Parsed {
  const answer = (found?: Partial<Parsed>): Parsed => ({ code: null, lot: null, expiry: null, serial: null, count: null, ...found });
  if (raw.length > 500) return answer();
  const [, symbol, body] = /^\s*(\][A-Za-z]\d)?([^]*)$/.exec(raw)!; // some scanners say first what kind of code it was
  const sent = body.trim();
  const text = sent.startsWith(GS) ? sent.slice(1) : sent;
  const gs1 = ([']d2', ']C1', ']Q3', ']e0'].includes(symbol) || sent !== text || toGtin(text.slice(2, 16))) && readElements(text);
  const found = gs1 || (text.startsWith('(') && readBrackets(text)) || (/^https?:/i.test(text) && readLink(text));
  if (found) return answer(found);
  const plain = [...text].filter((c) => c >= ' ' && c !== '\x7f').join('').trim();
  const code = toGtin(plain.replaceAll(' ', '')) || plain;
  return answer({ code: code.length <= MAX_CODE ? code || null : null });
}

/** The product number in a code, in the 14 digits the server keeps. Null for a code that holds none. */
export function productNumber(raw: string) {
  const { code } = parseCode(raw);
  return code && toGtin(code);
}
/** Two codes with the same key are the same barcode. */
export const codeKey = (raw: string) => parseCode(raw).code ?? raw.trim();
/** As printed under the bars: 13 digits where the server keeps 14. */
export const codeText = (raw: string) => codeKey(raw).replace(/^0(?=\d{13}$)/, '');
