// Reading scanned codes: product numbers, GS1 codes with lot and expiry, GS1 links, and anything else as text. Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCode } = require('../../backend/src/utils/barcode');

const GTIN = '04800000000033';
const read = (raw, more) => assert.deepEqual(parseCode(raw), { code: null, lot: null, expiry: null, serial: null, count: null, ...more }, JSON.stringify(raw));

test('EAN-8, UPC-A, EAN-13 and ITF-14 of one number are one code', () => {
  for (const raw of ['4800000000033', '04800000000033', ' 4800000000033\n', ']E04800000000033', '4 800000 000033']) read(raw, { code: GTIN });
  for (const raw of ['96385074', '000096385074', '0000096385074', '00000096385074', ']E496385074']) read(raw, { code: '00000096385074' });
  for (const raw of ['036000291452', '0036000291452', '00036000291452']) read(raw, { code: '00036000291452' });
  assert.notEqual(parseCode('14800000000030').code, parseCode('4800000000033').code); // a case is not a piece
});

test('digits with a wrong check digit, and every other text, stay as they are', () => {
  for (const raw of ['4800000000034', '12345', 'INV-0001', 'https://example.com/leaflet', '0000000000000', 'Ünïcode 1', '96385075']) read(raw, { code: raw });
  read('  SHELF 4 ', { code: 'SHELF 4' });
  read('A\x00B\x1dC', { code: 'ABC' });
});

test('nothing, too much, or something that is not text gives no code', () => {
  for (const raw of ['', '   ', '\x1d', null, undefined, 4800000000033, {}, ['4800000000033'], 'x'.repeat(101)]) read(raw);
  read('x'.repeat(100), { code: 'x'.repeat(100) });
});

test('GS1 codes give the product number, lot, expiry, serial and count', () => {
  const all = { code: GTIN, lot: 'LX2027A', expiry: '2028-03-31' };
  for (const raw of [
    `]d201${GTIN}1728033110LX2027A`, `]C101${GTIN}1728033110LX2027A`, `]Q301${GTIN}1728033110LX2027A`, `\x1d01${GTIN}1728033110LX2027A`,
    `01${GTIN}1728033110LX2027A`, `(01)${GTIN}(17)280331(10)LX2027A`, `]d201${GTIN}10LX2027A\x1d17280331`, `(01) ${GTIN} (17) 280331 (10) LX2027A`,
    `]d21728033110LX2027A\x1d01${GTIN}`,
  ]) read(raw, all);
  read(`]d201${GTIN}21SER-9\x1d10L1\x1d3024\x1d17270200`, { code: GTIN, lot: 'L1', expiry: '2027-02-28', serial: 'SER-9', count: 24 });
  read(`]C102${GTIN}3712\x1d10L1`, { code: GTIN, lot: 'L1', count: 12 });
  read(`]d201${GTIN}17280200`, { code: GTIN, expiry: '2028-02-29' });
  read(`]d201${GTIN}`, { code: GTIN });
  read(`01${GTIN}`, { code: GTIN });
  // Fields Invex does not use are skipped: production date, weight, a company's own field.
  read(`]d211260101310300150001${GTIN}240ABC\x1d10L2`, { code: GTIN, lot: 'L2' });
  read(`(01)${GTIN}(10)L(1)2`, { code: GTIN, lot: 'L(1)2' });
});

test('a GS1 link gives the same', () => {
  read(`https://id.gs1.org/01/${GTIN}/10/LX2027A/21/S1?17=280331`, { code: GTIN, lot: 'LX2027A', expiry: '2028-03-31', serial: 'S1' });
  read('https://maker.example/th/01/4800000000033?17=280300&30=6', { code: GTIN, expiry: '2028-03-31', count: 6 });
  read(`https://id.gs1.org/01/${GTIN}?constructor=1&__proto__=2&linkType=all`, { code: GTIN });
  read(`HTTPS://ID.GS1.ORG/01/${GTIN}/10/A%2FB`, { code: GTIN, lot: 'A/B' });
  for (const raw of ['https://id.gs1.org/01/04800000000034', `https://id.gs1.org/01/${GTIN}/10/%zz`, 'https://example.com/01/2026']) read(raw, { code: raw });
});

test('a broken GS1 code is plain text, never half of a product', () => {
  for (const raw of [
    '010480000000003417280331', `01${GTIN}17281331`, `01${GTIN}17280230`, `01${GTIN}1728`, `01${GTIN}10`, `01${GTIN}10${'L'.repeat(21)}`, `01${GTIN}XY`,
    `01${GTIN}30ABC`, `(01)${GTIN}(17)281331`, `01${GTIN}01${'14800000000030'}`, `(10)L1`, '0104800',
  ]) read(raw, { code: raw });
  read(`]d201${GTIN}17281331`, { code: `01${GTIN}17281331` });
});
