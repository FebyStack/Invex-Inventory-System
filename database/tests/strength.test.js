// When two strengths, or two product names, are the same one. In doubt they are not. Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sameStrength, normaliseName } = require('../../backend/src/utils/strength');

const all = (pairs, expected, compare) => {
  for (const [a, b] of pairs) {
    assert.equal(compare(a, b), expected, `${a} | ${b}`);
    assert.equal(compare(b, a), expected, `${b} | ${a}`);
  }
};

test('other spellings of one strength are the same', () => {
  all([
    ['250 mg', '250MG'], ['250 mg', '250mg'], ['250 mg', ' 250  Mg. '], ['250 mg', '0.25 g'], ['250 mg', '.25 g'], ['250 mg', '0.250 G'],
    ['250 mg', '250.0 mg'], ['250 mg', '250000 mcg'], ['250 mg', '250 milligrams'], ['1 g', '1000 mg'], ['1 g', '1,000 mg'], ['1 kg', '1000 g'],
    ['50 mcg', '50 µg'], ['50 mcg', '50 μg'], ['50 mcg', '50 ug'], ['50 mcg', '0.05 mg'], ['50 mcg', '50 micrograms'],
    ['5%', '5 %'], ['5%', '5.0%'], ['0.5%', '.5 %'], ['100 IU', '100iu'], ['100 IU', '100 I.U.'], ['1000 IU', '1,000 IU'], ['100 units', '100 U'],
    ['10 mg/5 mL', '10MG/5ML'], ['10 mg/5 mL', '10 mg / 5 ml'], ['10 mg/5 mL', '10 mg per 5 mL'], ['10 mg/mL', '10 mg/1 mL'], ['1 L', '1000 mL'],
    ['500 mg + 125 mg', '500mg+125mg'], ['500 mg/125 mg', '500MG / 125MG'], ['Forte', 'FORTE'], ['1:1000', '1 : 1000'], ['3.375 g', '3.375G'],
  ], true, sameStrength);
});

test('different strengths are never the same', () => {
  all([
    ['250 mg', '500 mg'], ['250', '500'], ['250 mg', '25 mg'], ['250 mg', '2.50 mg'], ['25 mg', '2.5 mg'], ['1 mg', '1 g'], ['5 mg', '5 mcg'], ['5 mcg', '5 ng'],
    ['0.5%', '5%'], ['5%', '5 mg'], ['100 IU', '1000 IU'], ['10 mg/5 mL', '10 mg/mL'], ['10 mg/5 mL', '10 mg'], ['5 mg/5 mL', '10 mg/10 mL'],
    ['500 mg/125 mg', '500 mg'], ['500 mg/125 mg', '250 mg/125 mg'], ['500 mg + 125 mg', '500 mg + 62.5 mg'], ['1:1000', '1:10000'], ['250 mg', '-250 mg'],
    ['250 mg', '1250 mg'], ['10 mg', '1.0 mg'], ['0.1 mg', '0.01 mg'], ['106 IU', '10⁶ IU'], ['21/2 mg', '2½ mg'], ['5 MU', '5 mU'], ['5 MIU', '5 mIU'],
  ], false, sameStrength);
});

test('what is not clear is not the same', () => {
  all([
    ['250', '250 mg'], ['10 mg/5 mL', '2 mg/mL'], ['5.000 IU', '5 IU'], ['5.000 IU', '5000 IU'], ['0,250 g', '250 mg'], ['0,25 g', '25 g'], ['3.375 g', '3375 mg'],
    ['5%', '50 mg/g'], ['5% w/w', '5%'], ['100 U', '100 IU'], ['250 mg', '250 mg tablet'], ['25O mg', '250 mg'], ['500/125 mg', '500 mg/125 mg'],
    ['500 mg + 125 mg', '125 mg + 500 mg'], ['500 mg + 125 mg', '625 mg'], ['250 mg', null], ['250 mg', ''], ['250 mg', undefined], ['1,00 mg', '100 mg'],
    ['1,2345 mg', '12345 mg'], ['250 mg', 250], ['2 50 mg', '250 mg'], ['1 5 mg tab', '15 mg tab'], ['drops.5 mg', 'drops 5 mg'], ['50 \u039cG', '50 mcg'], ['50 \u039cG', '50 mg'], ['250 mg 5 mL', '250 mg/5 mL'],
  ], false, sameStrength);
});

test('two products without a strength agree on it', () => {
  all([[null, undefined], ['', null], ['  ', '']], true, sameStrength);
});

test('names: capitals, spaces, punctuation and accents do not matter', () => {
  all([
    ['Dermavex', 'DERMAVEX '], ['Co-Amoxiclav', 'co amoxiclav'], ['Co-Amoxiclav', 'CoAmoxiclav'], ['Lidoplex Cream', 'Lidoplex  cream.'], ['Café', 'CAFE'],
    ['Vitamin B12', 'Vitamin B-12'], ['Mix 70/30', 'mix 70 / 30'], [null, ''], ['Harbor Pharma, Inc.', 'HARBOR PHARMA INC'],
  ], true, (a, b) => normaliseName(a) === normaliseName(b));
});

test('names: numbers and signs that mean something stay', () => {
  all([
    ['Dermavex 2.5', 'Dermavex 25'], ['Mix 70/30', 'Mix 7030'], ['Set 1 5', 'Set 15'], ['Anti-D Rh+', 'Anti-D Rh-'], ['Lidoplex 5%', 'Lidoplex 5'],
    ['Dermavex', 'Dermavex Plus'], ['Dermavex', 'Dermavax'], ['!!!', '???'], ['Vitamin B12', 'Vitamin B1'], ['กี', 'กา'],
  ], false, (a, b) => normaliseName(a) === normaliseName(b));
});
