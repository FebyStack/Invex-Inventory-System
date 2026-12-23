// Which saved product a photo of a box shows. The wrong product or strength is never a match: when unsure, choose or none.
// Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { match } = require('../../backend/services/matchService');

let id = 0;
const product = (name, strength = null, more = {}) => {
  id += 1;
  return { id, name, strength, form: null, maker: null, is_controlled: false, front_text: null, back_text: null, barcodes: [], ...more };
};
const read = (name, strength = null, more = {}) => ({ name, strength, form: null, maker: null, barcode: null, lot: null, expiry: null, front_text: null, back_text: null, ...more });
const NONE = { result: 'none', reason: 'not_recognised' };
const BARCODE = { result: 'none', reason: 'needs_barcode' };
const is = (p) => ({ result: 'match', product_id: p.id });
const oneOf = (...products) => ({ result: 'choose', product_ids: products.map((p) => p.id) });

const D250 = product('Dermavex', '250 mg');
const D500 = product('Dermavex', '500 mg');
const PER5 = product('Calmora', '5 mg/5 mL');
const PER1 = product('Calmora', '5 mg/mL');
const all = [D250, D500, PER5, PER1];

test('name and strength of exactly one product: a match', () => {
  assert.deepEqual(match(read('Dermavex', '250 mg'), all), is(D250));
  assert.deepEqual(match(read('DERMAVEX®', '0.5 g'), all), is(D500));
  assert.deepEqual(match(read('calmora', '5mg / 5ml'), all), is(PER5));
  assert.deepEqual(match(read('calmora', '5 mg per mL'), all), is(PER1));
});

test('a strength that is not one of the saved ones is not recognised', () => {
  for (const strength of ['25 mg', '2500 mg', '250 mcg', '250 g', '250', '250 mg/mL', '250 mg + 5 mg', '250-500 mg']) {
    assert.deepEqual(match(read('Dermavex', strength), all), NONE, strength);
  }
  assert.deepEqual(match(read('Calmora', '5 mg'), all), NONE);
  assert.deepEqual(match(read('Calmora', '1 mg/mL'), all), NONE, 'worked out it is the same, printed it is not');
});

test('a strength that could not be read is never taken for the same', () => {
  assert.deepEqual(match(read('Dermavex'), all), NONE, 'there are two strengths');
  assert.deepEqual(match(read('Dermavex', '  '), all), NONE);
  assert.deepEqual(match(read('Dermavex'), [D250]), oneOf(D250), 'one product of that name: shown, not matched');
  assert.deepEqual(match(read('Dermavex'), [D250, product('Dermavex')]), NONE, 'with and without a strength are two strengths');
});

test('a strength that the printed text denies is not trusted', () => {
  assert.deepEqual(match(read('Dermavex', '500 mg', { front_text: 'Dermavex 250 mg 30 tablets' }), all), NONE);
  assert.deepEqual(match(read('Dermavex', '500 mg', { front_text: 'DERMAVEX', back_text: 'each tablet: 250mg' }), all), NONE);
  assert.deepEqual(match(read('Dermavex', '0.5 g', { front_text: 'Dermavex 500 mg' }), all), is(D500));
  assert.deepEqual(match(read('Calmora', '5 mg/5 mL', { front_text: 'Calmora 5 mg/5 mL syrup 60 mL' }), all), is(PER5));
  assert.deepEqual(match(read('Dermavex', '250 mg', { front_text: 'Dermavex 60 mL' }), all), is(D250), 'another kind of amount says nothing about it');
  assert.deepEqual(match(read('Dermavex', '250 mg', { front_text: 'Dermavex' }), all), is(D250));
});

test('a product saved without a strength agrees only when none was read', () => {
  const gauze = product('Sterile Gauze');
  assert.deepEqual(match(read('Sterile gauze'), [gauze, ...all]), is(gauze));
  assert.deepEqual(match(read('Sterile gauze', '10 mg'), [gauze, ...all]), NONE);
});

test('names that contain each other are never a match for each other', () => {
  const plus = product('Dermavex Plus', '250 mg');
  // Only the plain one is saved, the box in hand is the Plus.
  assert.deepEqual(match(read('Dermavex Plus', '250 mg'), [D250, D500]), oneOf(D250));
  assert.deepEqual(match(read('Dermavex', '250 mg', { front_text: 'Dermavex Plus 250 mg' }), [plus]), oneOf(plus));
  // Only the Plus is saved, the box in hand is the plain one.
  assert.deepEqual(match(read('Dermavex', '250 mg'), [plus]), NONE);
  // Both are saved: the right one first, and the person chooses.
  assert.deepEqual(match(read('Dermavex Plus', '250 mg'), [D250, D500, plus]), oneOf(plus, D250));
  assert.deepEqual(match(read('Dermavex', '250 mg'), [D250, D500, plus]), is(D250));
  assert.deepEqual(match(read('Dermavexin', '250 mg'), all), NONE, 'part of a word is not the word');
});

test('a name found only in the printed text is a choice, not a match', () => {
  assert.deepEqual(match(read(null, '250 mg', { front_text: 'New! DERMAVEX 250 mg capsules' }), all), oneOf(D250));
  assert.deepEqual(match(read('Harbor Pharma', '250 mg', { back_text: 'dermavex' }), all), oneOf(D250));
});

test('several products with that name and strength: at most three, the closest first', () => {
  const same = ['cream', 'gel', 'capsule', 'syrup'].map((form) => product('Dermavex', '250 mg', { form, maker: 'Harbor Pharma', front_text: `Dermavex 250 mg ${form}` }));
  const r = match(read('Dermavex', '250 mg', { form: 'capsule', maker: 'Harbor Pharma', front_text: 'Dermavex 250 mg capsule' }), same);
  assert.equal(r.result, 'choose');
  assert.equal(r.product_ids.length, 3);
  assert.equal(r.product_ids[0], same[2].id);
});

test('nothing readable, or nothing known: not recognised', () => {
  assert.deepEqual(match(read(null), all), NONE);
  assert.deepEqual(match(read('...', '250 mg'), all), NONE);
  assert.deepEqual(match(read('Zolanta', '250 mg'), all), NONE);
  assert.deepEqual(match(read('Dermavex', '250 mg'), []), NONE);
});

test('a controlled product always needs its barcode', () => {
  const controlled = product('Somnor', '10 mg', { is_controlled: true, barcodes: ['04800000000019'] });
  assert.deepEqual(match(read('Somnor', '10 mg'), [controlled, ...all]), BARCODE);
  assert.deepEqual(match(read('Somnor'), [controlled]), BARCODE);
  assert.deepEqual(match(read('Somnor', '10 mg', { barcode: '04800000000019' }), [controlled]), BARCODE, 'a photo of the barcode is not a scan');
  assert.deepEqual(match(read('Somnor', '10 mg'), [controlled, product('Somnor', '10 mg')]), BARCODE, 'one of two');
});

test('a barcode the AI read is a hint: it never overrules what is printed', () => {
  const known = product('Dermavex', '250 mg', { barcodes: ['04800000000019'] });
  const others = [D500, known];
  assert.deepEqual(match(read('Dermavex', '250 mg', { barcode: '04800000000019' }), others), is(known));
  assert.deepEqual(match(read('Dermavex', '500 mg', { barcode: '04800000000019' }), others), NONE, 'the maker used the code again, or it was misread');
  assert.deepEqual(match(read('Dermavex', null, { barcode: '04800000000019' }), others), oneOf(known));
  assert.deepEqual(match(read(null, null, { barcode: '04800000000019' }), others), oneOf(known));
  assert.deepEqual(match(read('Zolanta', '250 mg', { barcode: '04800000000019' }), others), oneOf(known));
  assert.deepEqual(match(read('Dermavex', '500 mg', { barcode: '04800000009999' }), others), is(D500), 'an unknown code changes nothing');
  const plain = product('Dermavex', null, { barcodes: ['04800000000033'] });
  assert.deepEqual(match(read('Dermavex', null, { barcode: '04800000000033' }), [D250, plain]), oneOf(plain), 'the strength on this box may just be unreadable');
  // Two products with one name and strength: the code tells them apart.
  assert.deepEqual(match(read('Dermavex', '250 mg', { barcode: '04800000000019' }), [D250, known]), is(known));
});

test('a barcode that several products have: what is printed tells them apart, else somebody chooses', () => {
  const code = { barcodes: ['04800000000019'] };
  const [d250, d500, other] = [product('Dermavex', '250 mg', code), product('Dermavex', '500 mg', code), product('Dermavex', '500 mg')];
  const list = [d250, d500, other];
  const seen = (name, strength, more) => match(read(name, strength, { barcode: '04800000000019', ...more }), list);
  assert.deepEqual(seen('Dermavex', '500 mg'), is(d500), 'also when it was saved second');
  assert.deepEqual(seen('Dermavex', '250 mg'), is(d250));
  assert.deepEqual(seen('Dermavex', null), oneOf(d250, d500), 'which strength?');
  assert.deepEqual(seen(null, null), oneOf(d250, d500));
  assert.deepEqual(seen(null, '500 mg'), oneOf(d500));
  assert.deepEqual(seen('Dermavex', '1 g'), NONE);
  assert.deepEqual(match(read(null, null, { barcode: '04800000000019' }), [d250, product('Somnor', '10 mg', { is_controlled: true, ...code })]), BARCODE);
});
