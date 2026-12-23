// What the app does with a scanned box and a PIN before the server sees them. Node strips the types of the app's own files.
// Run: pnpm test
require('./env');
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const server = require('../../backend/src/utils/barcode');
const { pinKey, openPin } = require('../../backend/src/utils/pinBox');

let app;
before(async () => {
  app = Object.assign({}, await import('../../frontend/src/lib/barcode.ts'), await import('../../frontend/src/lib/scan.ts'), await import('../../frontend/src/lib/pin.ts'));
});

const GTIN = '04800000000033';
const EAN = '4800000000033';
const GS1 = `]d201${GTIN}1728033110LX2027A`;

test('a code says the same on the device as on the server', () => {
  for (const raw of [
    EAN, ` ${EAN}\n`, `]E0${EAN}`, '4 800000 000033', '96385074', '036000291452', '14800000000030', '4800000000034', '12345', 'INV-0001', '0000000000000',
    'Ünïcode 1', 'A\x00B\x1dC', '', '   ', '\x1d', 'x'.repeat(100), 'x'.repeat(101), 'x'.repeat(501), 'https://example.com/leaflet',
    GS1, `]C101${GTIN}1728033110LX2027A`, `\x1d01${GTIN}1728033110LX2027A`, `01${GTIN}1728033110LX2027A`, `(01)${GTIN}(17)280331(10)LX2027A`,
    `(01) ${GTIN} (17) 280331 (10) LX2027A`, `]d201${GTIN}10LX2027A\x1d17280331`, `]d201${GTIN}21SER-9\x1d10L1\x1d3024\x1d17270200`, `]C102${GTIN}3712\x1d10L1`,
    `]d211260101310300150001${GTIN}240ABC\x1d10L2`, `https://id.gs1.org/01/${GTIN}/10/LX2027A/21/S1?17=280331`, `https://id.gs1.org/01/${GTIN}?constructor=1&__proto__=2`,
    `https://id.gs1.org/01/${GTIN}/10/%zz`, `01${GTIN}17281331`, `01${GTIN}17280230`, `01${GTIN}1728`, `01${GTIN}01${'14800000000030'}`, `01${GTIN}XY`, '(10)L1', '0104800', `]d201${GTIN}17281331`,
  ]) assert.deepEqual(app.parseCode(raw), server.parseCode(raw), JSON.stringify(raw));
});

test('the number is shown as printed', () => {
  assert.equal(app.codeText(GS1), EAN);
  assert.equal(app.productNumber(EAN), GTIN);
  assert.equal(app.productNumber('INV-0001'), null);
  assert.equal(app.codeText(' INV-0001'), 'INV-0001');
});

test('a code in view counts once, and again after it was gone', () => {
  const look = app.makeSightings();
  const codes = (raws, now) => look(raws, now).map((s) => s.code);
  assert.deepEqual(codes([EAN], 0), [GTIN]);
  for (let now = 150; now < 3000; now += 150) assert.deepEqual(codes([EAN], now), []);
  assert.deepEqual(codes([], 3100), []); // one blurred picture is not "gone"
  assert.deepEqual(codes([EAN], 3200), []);
  assert.deepEqual(codes([], 3300), []);
  assert.deepEqual(codes([], 3450), []);
  assert.deepEqual(codes([EAN], 3600), []); // back too soon
  for (const now of [3700, 4100, 4450]) assert.deepEqual(codes([], now), []);
  assert.deepEqual(codes([EAN], 4600), [GTIN]);
  // A slow phone: seconds between two pictures of the same box, and one without it.
  assert.deepEqual(codes([EAN], 9000), []);
  assert.deepEqual(codes([], 12000), []);
  assert.deepEqual(codes([EAN], 15000), []);
});

test('two codes of one box are one sighting; the lot that is readable later comes with it', () => {
  const look = app.makeSightings();
  const [both, ...rest] = look([EAN, GS1], 0);
  assert.deepEqual([both.lot, both.expiry, both.again, rest.length], ['LX2027A', '2028-03-31', false, 0]);
  assert.deepEqual(look([EAN], 100), []);
  const other = app.makeSightings();
  assert.equal(other([EAN], 0)[0].lot, null);
  assert.deepEqual(other([EAN, GS1], 100).map((s) => [s.lot, s.again]), [['LX2027A', true]]);
  assert.deepEqual(other([GS1], 200), []);
});

test('another lot of the same product is another box, also without a pause', () => {
  const NEXT = `]d201${GTIN}1725013110LX2025Z`;
  const look = app.makeSightings();
  const boxes = (raws, now) => look(raws, now).map((s) => [s.lot, s.again]);
  assert.deepEqual(boxes([EAN, GS1], 0), [['LX2027A', false]]);
  assert.deepEqual(boxes([NEXT], 150), [['LX2025Z', false]]);
  assert.deepEqual(boxes([EAN, NEXT], 300), []);
  assert.deepEqual(boxes([GS1, NEXT, EAN], 450), []); // both in view: each once
  assert.deepEqual(app.makeSightings()([GS1, NEXT], 0).length, 2);
  // Two codes of one box, one with the lot and one with the date.
  assert.equal(app.makeSightings()([`]d201${GTIN}10LX2027A`, `]d201${GTIN}17280331`], 0).length, 1);
});

const P = (over = {}) => ({ id: 1, name: 'Lidoplex', strength: '5%', sku: 'P-1', track_expiry: true, is_controlled: false, on_hand: 9, low_level: 0, fill_level: 0, lots: [], barcodes: [{ id: 5, code: GTIN, pack_size: null }], ...over });
const box = (raw = EAN, product = P()) => app.boxOf({ products: [product], labels: [] }, { raw, ...app.parseCode(raw) });
const rows = (list) => list.map((r) => [r.quantity, r.lotNo, r.expiry].join(' ').trim());

test('a box is found by any of its codes, and by no other', () => {
  assert.equal(box(GS1).barcode.id, 5);
  assert.equal(box('4800000000019'), null);
});

test('stock out: the same item once more, or one pack more', () => {
  let list = app.addBox([], box(), { out: true });
  list = app.addBox(list, box(GS1), { out: true });
  assert.deepEqual([list.length, list[0].quantity, list[0].raw, list[0].box.lot], [1, '2', EAN, 'LX2027A']);
  list = app.addBox(list, box(), { out: true, pack: 30 });
  assert.equal(list[0].quantity, '32');
  // A chosen lot keeps its line; another box starts one without a choice.
  const chosen = [{ ...list[0], lot: { id: 1, lot: 'lx2027a', expiry: null, quantity: 9 } }];
  assert.equal(app.addBox(chosen, box(GS1), { out: true })[0].quantity, '33');
  assert.equal(app.addBox(chosen, box(`]d201${GTIN}10OTHER`), { out: true }).length, 2);
  assert.equal(app.addBox(chosen, box(), { out: true }).length, 1);
});

test('stock in: one line per lot and expiry date', () => {
  let list = app.addBox([], box(GS1), { out: false });
  list = app.addBox(list, box(GS1), { out: false });
  list = app.addBox(list, box(`]d201${GTIN}1729013110NEW`), { out: false });
  assert.deepEqual(rows(list), ['1 NEW 2029-01-31', '2 LX2027A 2028-03-31']);
  assert.equal(app.addBox(list, { ...box(), raw: null, barcode: null }, { out: false }).length, 3); // by name: the date can differ
  assert.deepEqual(rows(app.addBox([], box(GS1, P({ track_expiry: false })), { out: false })), ['1']);
});

test('a case that says how many boxes it holds counts them all', () => {
  assert.equal(app.addBox([], box(`]C102${GTIN}3712`), { out: false, pack: 10 })[0].quantity, '120');
});

test('"How many inside?" is asked once', () => {
  assert.equal(app.packOf(box(), [], []), null);
  const list = app.addBox([], box(), { out: true, pack: 30, asked: true });
  assert.deepEqual([list[0].quantity, list[0].pack_size, app.packOf(box(), list, [])], ['30', 30, 30]);
  assert.equal(app.packOf(box(), [], [{ data: { items: [{ product_id: 1, code: GS1, pack_size: 12 }] } }, { data: null }]), 12);
  assert.equal(app.packOf({ ...box(), barcode: { ...box().barcode, pack_size: 6 } }, list, []), 6);
  // Another product with the same code has its own answer.
  assert.equal(app.packOf(box(EAN, P({ id: 2 })), list, [{ data: { items: [{ product_id: 1, code: GS1, pack_size: 12 }] } }]), null);
});

test('stock in: a box without a date in its code may have the date of the line on top, somebody says so', () => {
  const dated = app.addBox([], box(GS1), { out: false });
  const line = app.datedLine(dated, box());
  assert.deepEqual([line.lotNo, line.expiry], ['LX2027A', '2028-03-31']);
  assert.deepEqual(rows(app.addBox(dated, app.withDate(box(), line), { out: false })), ['2 LX2027A 2028-03-31']); // the same date
  const other = app.addBox(dated, box(), { out: false, apart: true }); // another date
  assert.deepEqual(rows(other), ['1', '1 LX2027A 2028-03-31']);
  assert.equal(app.datedLine(other, box()), null, 'the line on top has no date yet: nothing to ask');
  assert.deepEqual(rows(app.addBox(other, box(), { out: false })), ['2', '1 LX2027A 2028-03-31']);
  // The lot is in the code: that lot keeps its date, another lot is another line, with the same date when somebody says so.
  const lot = (name) => box(`]d201${GTIN}10${name}`);
  assert.equal(app.datedLine(other, lot('LX2027A')).expiry, '2028-03-31');
  assert.deepEqual(rows(app.addBox(dated, app.withDate(lot('NEW'), line), { out: false })), ['1 NEW 2028-03-31', '1 LX2027A 2028-03-31']);
  // Never asked: a date in the code, no dates for this product, picked by name, a labelled box, and a list without the product.
  for (const [list, b] of [[dated, box(GS1)], [dated, box(EAN, P({ track_expiry: false }))], [dated, { ...box(), raw: null, barcode: null }], [[], box()],
    [dated, byLabel(L())], [app.addBox([], byLabel(L({ status: 'printed' })), { out: false }), box()]]) assert.equal(app.datedLine(list, b), null);
});

test('stock in: a box that was counted under a date it does not have goes to a line of its own', () => {
  const own = box();
  const dated = app.addBox([], box(GS1), { out: false, pack: 10 });
  const three = [1, 2].reduce((list) => app.addBox(list, app.withDate(own, list[0]), { out: false, pack: 10 }), dated);
  assert.deepEqual(rows(three), ['30 LX2027A 2028-03-31']);
  const { key } = three[0];
  const rest = app.takeOff(three, key, 10);
  assert.deepEqual(rows(rest), ['20 LX2027A 2028-03-31']);
  assert.deepEqual(rows(app.addBox(rest, own, { out: false, pack: 10, apart: true })), ['10', '20 LX2027A 2028-03-31']);
  assert.deepEqual(rows(app.takeOff(dated, dated[0].key, 10)), [], 'nothing is left on the line');
  assert.deepEqual(rows(app.takeOff([{ ...three[0], quantity: '' }], key, 10)), [], 'or somebody emptied it');
  assert.deepEqual(app.takeOff(three, -1, 10), three);
});

test('stock in: a number that somebody typed goes along to the line of its own', () => {
  const own = box();
  const add = (list, b, more) => app.addBox(list, b, { out: false, pack: 30, ...more });
  const [line] = add([], box(GS1));
  // [typed, boxes of 30 in one scan] → what stays on the line, what is on the new one
  for (const [typed, count, stays, moves] of [['20', 1, null, '20'], ['30', 1, null, '30'], ['45', 1, '15', '30'], ['45', 2, null, '45'], ['', 1, null, '30'], ['0', 1, null, '30'], ['x', 1, null, '30']]) {
    const list = [{ ...line, quantity: typed }];
    const pieces = app.piecesApart(list, line.key, 30 * count);
    const after = add(app.takeOff(list, line.key, 30 * count), { ...own, count }, { apart: true, pieces });
    assert.deepEqual(rows(after), [moves, ...(stays ? [`${stays} LX2027A 2028-03-31`] : [])], `${typed} typed, ${count} scanned`);
  }
  assert.equal(app.piecesApart([line], -1, 30), 30, 'its line is gone');
});

test('stock in: a line says when its lot or date was read from a photo', () => {
  const photo = (lot, expiry) => app.addBox([], { ...box(), raw: null, barcode: null, lot, expiry }, { out: false })[0].photo;
  assert.deepEqual([photo('LX2027A', '2028-03-31'), photo(null, '2028-03-31'), photo('LX2027A', null), photo(null, null)], [true, true, true, false]);
  assert.equal(app.addBox([], box(GS1), { out: false })[0].photo, false);
  // Its barcode is readable a moment later: the date is still the one of the photo.
  const [line] = app.addBox([], app.withDate(box(), { lotNo: 'LX2027A', expiry: '2028-03-31', photo: true }), { out: false });
  assert.deepEqual([line.raw, line.lotNo, line.expiry, line.photo], [EAN, 'LX2027A', '2028-03-31', true]);
});

test('a barcode that several products have: all of them to choose from, and the choice stays with the line', () => {
  const [mild, strong] = [P(), P({ id: 2, strength: '10%', is_controlled: true, barcodes: [{ id: 6, code: GTIN, pack_size: 30 }] })];
  const shared = { products: [mild, strong], labels: [] };
  const found = app.boxOf(shared, app.readOf(GS1));
  assert.deepEqual(found.choices.map((c) => [c.product.id, c.barcode.id, c.raw, c.lot, c.expiry]), [[1, 5, GS1, 'LX2027A', '2028-03-31'], [2, 6, GS1, 'LX2027A', '2028-03-31']]);
  assert.equal(box().choices, undefined);
  let list = app.addBox([], { ...found.choices[1], chosen: true }, { out: true });
  assert.deepEqual([list[0].product_id, list[0].raw, list[0].chosen], [2, GS1, true]);
  list = app.addBox(list, { ...found.choices[1], raw: 'OWN', chosen: undefined }, { out: true });
  assert.deepEqual([list.length, list[0].quantity, list[0].chosen], [1, '2', true]);
  assert.equal(app.addBox([], box(), { out: true })[0].chosen, undefined);

  // With an Invex label on the box, its barcode asks nothing, whichever of the products it is.
  const labelled = { ...shared, labels: [L({ product_id: 2 })] };
  const look = app.makeLook();
  assert.deepEqual(look(labelled, [LABEL, EAN], 0).map((s) => s.box.label?.code), [LABEL]);
  assert.deepEqual(look(labelled, [EAN], 150), []);
  const late = app.makeLook();
  assert.equal(late(labelled, [EAN], 0)[0].box.choices.length, 2);
  assert.deepEqual(late(labelled, [EAN, LABEL], 150).map((s) => [s.box.label?.code, s.again]), [[LABEL, true]]);
});

test('a box past its date is known before it is on the list', () => {
  const old = box(`]d201${GTIN}17200131`);
  assert.equal(app.isPast(old), true);
  assert.equal(app.isPast({ ...old, product: P({ track_expiry: false }) }), false);
  assert.equal(app.isPast(box(`]d201${GTIN}17991231`)), false);
  assert.equal(app.isPast(box()), false);
});

const LABEL = 'IVX-ABCDEFGHJKLMNP27';
const L = (over = {}) => ({ code: LABEL, product_id: 1, pieces: 30, pieces_left: 18, lot: 'LX2027A', expiry: '2090-01-01', status: 'in_stock', ...over });
const stock = (...labels) => ({ products: [P()], labels });
const byLabel = (label, raw = LABEL) => app.boxOf(stock(label), app.readOf(raw));

test('a label is known however it was scanned or typed', () => {
  for (const raw of [LABEL, ` ${LABEL.toLowerCase()}\n`, `]Q1${LABEL}`]) assert.equal(app.labelCode(raw), LABEL, raw);
  for (const raw of ['IVX-ABC', `${LABEL}2`, 'IVX-ABCDEFGHJKLMNP01', EAN, 'INV-0001']) assert.equal(app.labelCode(raw), null, raw);
  const { product, label, lot, expiry, barcode } = byLabel(L(), LABEL.toLowerCase());
  assert.deepEqual([product.id, label.pieces_left, lot, expiry, barcode], [1, 18, 'LX2027A', '2090-01-01', null]);
  assert.equal(byLabel(L({ product_id: 7 })), null);
});

test('a label says why its box cannot be used', () => {
  const trouble = (over, out) => app.labelTrouble(L(over), out);
  assert.equal(trouble({}, true), '');
  assert.equal(trouble({ status: 'printed' }, false), '');
  assert.match(trouble({ status: 'printed' }, true), /not received yet.*ask an admin/);
  assert.match(trouble({}, false), /already received/);
  assert.match(trouble({ status: 'empty', pieces_left: 0 }, true), /nothing left/);
  assert.match(trouble({ pieces_left: 0 }, true), /nothing left/); // used up by a record that waits
  for (const out of [true, false]) assert.match(trouble({ status: 'void' }, out), /cancelled/);
});

test('every labelled box has its own line: all of it in, one piece out', () => {
  const incoming = byLabel(L({ status: 'printed', pieces_left: 30 }));
  let list = app.addBox(app.addBox([], box(GS1), { out: false }), incoming, { out: false });
  assert.deepEqual(list.map((r) => [r.quantity, r.lotNo, r.expiry, r.label?.code]), [['30', 'LX2027A', '2090-01-01', LABEL], ['1', 'LX2027A', '2028-03-31', undefined]]);
  list = app.addBox(list, box(GS1), { out: false }); // a box without a label never adds to one with a label
  assert.deepEqual(list.map((r) => r.quantity), ['30', '2']);
  assert.equal(app.addBox([], byLabel(L()), { out: true })[0].quantity, '1');
});

test('the label and the maker\'s barcode of one box count once', () => {
  const seen = (look, raws, now, on = stock(L())) => look(on, raws, now).map((s) => [s.box?.label ? 'label' : s.box ? 'barcode' : 'unknown', s.again].join(' '));
  let look = app.makeLook();
  assert.deepEqual(seen(look, [EAN, LABEL], 0), ['label false']);
  for (const now of [150, 900, 1100, 2000]) assert.deepEqual(seen(look, [EAN], now), []); // the label is covered by a hand
  look = app.makeLook();
  assert.deepEqual(seen(look, [EAN], 0), ['barcode false']);
  assert.deepEqual(seen(look, [EAN, LABEL], 150), ['label true']); // the line of the barcode becomes that of the label
  look = app.makeLook();
  assert.deepEqual(seen(look, [EAN, LABEL], 0, stock()), ['unknown false']); // the server is asked first
  look = app.makeLook();
  assert.deepEqual(seen(look, [LABEL], 0), ['label false']);
  assert.deepEqual(seen(look, [], 1000), []);
  assert.deepEqual(seen(look, [], 2000), []);
  assert.deepEqual(seen(look, [EAN], 6000), ['barcode false']); // another box, later
});

test('a PIN sealed by the app opens on the server, for that person and that record as it was only', async () => {
  const about = '3f2b8c1e0d4a4c579a6b1e2d3c4b5a69';
  const contents = ['stock_out', 1, '2026-01-02T03:04:05.000Z', { reason: 'used', note: undefined, items: [{ quantity: 2, product_id: 5 }] }];
  const who = await app.sealPin(pinKey, { user_id: 12, pin: '0407' }, about, contents);
  assert.deepEqual(Object.keys(who), ['user_id', 'epk', 'iv', 'ct']);
  // As it arrives: without what was undefined, and the keys may be in another order.
  const sent = ['stock_out', 1, '2026-01-02T03:04:05.000Z', { items: [{ product_id: 5, quantity: 2 }], reason: 'used' }];
  assert.equal(openPin(who, { userId: 12, about, contents: sent }), '0407');
  assert.equal(openPin(who, { userId: 13, about, contents: sent }), null);
  assert.equal(openPin(who, { userId: 12, about: 'undo:stock_out:1', contents: sent }), null);
  assert.equal(openPin(who, { userId: 12, about, contents: [...sent.slice(0, 3), { ...sent[3], reason: 'expired' }] }), null);
  assert.equal(openPin(who, { userId: 12, about }), null);
  assert.notEqual((await app.sealPin(pinKey, { user_id: 12, pin: '0407' }, about, contents)).ct, who.ct);
  await assert.rejects(app.sealPin(undefined, { user_id: 12, pin: '0407' }, about, contents), /Connect to the internet once/);
});
