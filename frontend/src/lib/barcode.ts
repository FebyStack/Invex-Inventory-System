import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

// The reader is loaded with the first picture, from our own files: the service worker keeps them for use offline. By
// itself zxing-wasm would get its wasm file from a public server, and never ask again after a failure.
let loading: Promise<typeof import('zxing-wasm/reader')> | null = null;
const reader = () => (loading ||= Promise.all([import('zxing-wasm/reader'), fetch(wasmUrl).then((res) => res.arrayBuffer())])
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

const validGtin = (digits: string) => Number(digits) > 0
  && [...digits.padStart(14, '0')].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 1 : 3), 0) % 10 === 0;

/** The product number in a code, in the 14 digits the server keeps. Null for a code that holds none. */
export function productNumber(code: string): string | null {
  const sent = code.trim().replace(/^\][A-Za-z]\d/, '');
  const text = sent.startsWith('\x1d') ? sent.slice(1) : sent; // some scanners say with it that this is a GS1 code
  const digits = /^(?:\d ?){8,14}$/.test(text) ? text.replaceAll(' ', '')
    : /^(?:01|\(01\) ?)(\d{14})/.exec(text)?.[1] ?? /^https?:.*\/01\/(\d{8,14})(?![^/?])/i.exec(text)?.[1];
  return digits && [8, 12, 13, 14].includes(digits.length) && validGtin(digits) ? digits.padStart(14, '0') : null;
}
/** Two codes with the same key are the same barcode. */
export const codeKey = (code: string) => productNumber(code) ?? code.trim();
/** As printed under the bars: 13 digits where the server keeps 14. */
export const codeText = (code: string) => codeKey(code).replace(/^0(?=\d{13}$)/, '').replace(/^\][A-Za-z]\d/, '');
