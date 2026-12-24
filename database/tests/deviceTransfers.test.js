// Sending and receiving on the device: the stock it shows before the server answers, what the count screen may know, and what a
// PIN is given for. Node strips the types of the app's own files. Run: pnpm test
require('./env');
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { pinKey, openPin } = require('../../backend/src/utils/pinBox');

let app;
before(async () => {
  app = Object.assign({}, await import('../../frontend/src/lib/offline/stock.ts'), await import('../../frontend/src/lib/scan.ts'),
    await import('../../frontend/src/lib/transfers.ts'), await import('../../frontend/src/lib/pin.ts'));
});

const A = { id: 1, name: 'Site A' };
const B = { id: 2, name: 'Site B' };
const CODE = 'IVX-AAAAAAAAAAAAAAAA';
const P = (over = {}) => ({ id: 1, name: 'X', sku: 'X', unit_of_measure: null, track_expiry: true, low_level: 0, fill_level: 0, on_hand: 20, barcodes: [],
  lots: [{ id: 1, lot: 'OLD', expiry: '2020-01-01', quantity: 6 }, { id: 2, lot: 'A', expiry: '2090-01-01', quantity: 5 }, { id: 3, lot: 'B', expiry: '2091-01-01', quantity: 5 }], ...over }); // 4 in no lot
const S = (over = {}) => ({ site: A, sites: [A, B], products: [P()], restock_orders: [], labels: [], transfers: [], ...over });
const L = (over = {}) => ({ code: CODE, product_id: 1, pieces: 30, pieces_left: 5, lot: 'B', expiry: '2091-01-01', status: 'in_stock', ...over });
const comes = (over = {}) => ({ id: 7, status: 'in_transit', from: B, to: A, note: null, requested_by_id: null, requested_at: null, sent_by_id: 40, sent_at: '2026-06-01T00:00:00Z', items: [{ product_id: 1 }], ...over });
const asked = (over = {}) => ({ id: 8, status: 'requested', from: A, to: B, note: 'soon', requested_by_id: 50, requested_at: '2026-06-01T00:00:00Z', sent_by_id: null, sent_at: null, items: [{ product_id: 1, requested: 12 }], ...over });
const rec = (kind, data, over = {}) => ({ id: 'rec-1', kind, location_id: 1, made_at: '2026-06-02T00:00:00Z', v: 1, data, ...over });
const send = (items, more) => rec('transfer_send', { to_location_id: 2, items, ...more });
const receive = (items, more = { transfer_id: 7 }) => rec('transfer_receive', { items, ...more });
const lots = (stock, at = 0) => [stock.products[at].on_hand, stock.products[at].lots.map((l) => `${l.lot}:${l.quantity}`).join(' ')];
const after = (stock, ...records) => app.applyRecords(stock, records, false);

// ---- The stock on the device ----

test('what is sent leaves the stock at once, first to expire first and never expired', () => {
  assert.deepEqual(lots(after(S(), send([{ product_id: 1, quantity: 7 }]))), [13, 'OLD:6 B:3']);
  assert.deepEqual(lots(after(S(), send([{ product_id: 1, quantity: 6, batch_id: 3, lot: 'B' }]))), [14, 'OLD:6 A:4']);
  assert.deepEqual(lots(after(S(), send([{ product_id: 1, quantity: 99 }]))), [0, '']);
});

test('a whole box goes with its label; of a part the label stays on the box', () => {
  const stock = S({ labels: [L()] });
  const whole = after(stock, send([{ product_id: 1, quantity: 5, label_code: CODE }]));
  assert.deepEqual([...lots(whole), whole.labels], [15, 'OLD:6 A:5', []]);
  const part = after(stock, send([{ product_id: 1, quantity: 2, label_code: CODE }]));
  assert.deepEqual([...lots(part), part.labels], [18, 'OLD:6 A:5 B:3', [L({ pieces_left: 3 })]]);
  assert.deepEqual(stock.labels, [L()]); // taken back: everything is as it was
});

test('a request that was answered here does not wait any more', () => {
  const stock = S({ transfers: [asked(), asked({ id: 9 }), comes({ id: 8 + 1000 })] });
  assert.deepEqual(after(stock, send([{ product_id: 1, quantity: 1 }], { request_id: 8 })).transfers.map((t) => t.id), [9, 1008]);
  assert.equal(after(stock, send([{ product_id: 1, quantity: 1 }])).transfers.length, 3);
});

test('what was counted is here, once, and the transfer is off the list', () => {
  const stock = S({ transfers: [comes(), comes({ id: 6 })] });
  const now = after(stock, receive([{ product_id: 1, quantity: 3 }]));
  assert.deepEqual([...lots(now), now.transfers.map((t) => t.id)], [23, 'OLD:6 A:5 B:5', [6]]);
  assert.deepEqual(lots(after(stock, receive([{ product_id: 1, quantity: 3 }]), receive([{ product_id: 1, quantity: 3 }]))), lots(now)); // two tabs
  assert.deepEqual(lots(after(S(), receive([{ product_id: 1, quantity: 3 }]))), lots(S())); // somebody else received it meanwhile
  assert.deepEqual(after(stock, receive([])).transfers.map((t) => t.id), [6]); // nothing came
});

test('a counted box is in stock with what was counted in it, in its own lot', () => {
  const box = { code: CODE, product_id: 1, lot: 'C', expiry: '2092-01-01', status: 'in_transit' };
  const now = after(S({ labels: [box], transfers: [comes()] }), receive([{ product_id: 1, quantity: 8, label_code: CODE }, { product_id: 1, quantity: 2 }]));
  assert.deepEqual(lots(now), [30, 'OLD:6 A:5 B:5 C:8']);
  assert.deepEqual(now.labels, [{ ...box, status: 'in_stock', pieces: 8, pieces_left: 8 }]);
});

test('received pieces are no delivery of what was ordered', () => {
  const order = { id: 1, product_id: 1, quantity: 9, received: 0, expected_date: '2090-01-01', ordered_at: '2026-01-01T00:00:00Z' };
  const now = after(S({ restock_orders: [order], transfers: [comes()] }), receive([{ product_id: 1, quantity: 9 }]));
  assert.deepEqual([now.products[0].on_hand, now.restock_orders], [29, [order]]);
});

test('the restock list says what is on its way here, and orders the same amount', () => {
  const low = P({ low_level: 5, fill_level: 30, on_hand: 0, lots: [] });
  const [row] = app.restockList(S({ products: [low], transfers: [comes(), comes({ id: 6, items: [{ product_id: 2 }] }), asked()] }));
  assert.deepEqual([row.amount, row.transfers], [30, [{ id: 7, from: B, sent_at: '2026-06-01T00:00:00Z' }]]);
});

// ---- What the count screen may know ----

test('nothing about how much was sent reaches the count, whatever the device has', () => {
  const [own] = app.incomingOf(S({ transfers: [comes({ items: [{ product_id: 1, sent: 4711, requested: 4712 }], on_the_way: 4713 }), asked()] }), []);
  const [mine] = app.incomingOf(S(), [{ user_id: 40, record: rec('transfer_send', { to_location_id: 1, items: [{ product_id: 1, quantity: 4711 }, { product_id: 1, quantity: 4712 }] }, { id: 'send-1', location_id: 2 }) }]);
  for (const t of [own, mine]) assert.doesNotMatch(JSON.stringify(t), /471/);
  // Whoever else had a part in sending it counts as the sender too; an older Invex did not keep that.
  const shared = { ...own, also_sent: [41] };
  assert.deepEqual([40, 41, 42].map((id) => app.isSender(shared, id)), [true, true, false]);
  assert.deepEqual([app.isSender({ ...own, also_sent: [null] }, 42), app.isSender({ ...own, also_sent: undefined }, 42)], [true, false]);
  assert.deepEqual([own.transfer_id, own.from, own.product_ids, own.sent_by_id], [7, 'Site B', [1], 40]);
  assert.deepEqual([mine.send_id, mine.transfer_id, mine.from, mine.product_ids, mine.sent_by_id], ['send-1', undefined, 'Site B', [1], 40]);
});

test('a sending that waits here can be received once, and only at its own site', () => {
  const waiting = [{ user_id: -3, record: rec('transfer_send', { to_location_id: 1, items: [{ product_id: 1, quantity: 2 }] }, { id: 'send-1', location_id: 2, who: { user_id: 41 } }) }];
  assert.deepEqual(app.incomingOf(S(), waiting).map((t) => t.sent_by_id), [41]); // on a shared device: whose PIN it has
  assert.equal(app.incomingOf(S({ site: B }), waiting).length, 0);
  assert.equal(app.incomingOf(S(), [...waiting, { user_id: 41, record: receive([], { send_id: 'send-1' }) }]).length, 0);
});

test('a stock in of something on its way here is noticed, until the transfer was counted or when it is something else', () => {
  const stock = S({ transfers: [comes(), comes({ id: 9, items: [{ product_id: 2 }] }), asked()] });
  const waits = [{ user_id: 40, record: rec('transfer_send', { to_location_id: 1, items: [{ product_id: 1, quantity: 3 }] }, { id: 'send-1', location_id: 2 }) }];
  assert.deepEqual(app.comingWith(stock, waits, [1, 5]).map((t) => t.key), ['7', 'send-1']);
  assert.deepEqual(app.comingWith(stock, [], [5]), []);
  assert.deepEqual(app.comingWith(after(stock, receive([{ product_id: 1, quantity: 1 }])), [], [1]), []);
});

test('a labelled box starts without a number: somebody counts what is inside', () => {
  const box = (over = {}) => ({ product: P(), raw: CODE, barcode: null, lot: 'C', expiry: '2092-01-01', count: null, label: L({ status: 'in_transit', pieces: 30, pieces_left: 28 }), ...over });
  const [row] = app.addBox([], box(), { out: false, counting: true });
  assert.deepEqual([row.quantity, row.label.pieces, row.label.pieces_left], ['', undefined, undefined]);
});

test('a labelled box that is scanned to be sent goes as a whole, until somebody says less', () => {
  const box = { product: P(), barcode: null, raw: CODE, lot: 'B', expiry: '2091-01-01', count: null, label: L() };
  assert.equal(app.addBox([], box, { out: true, whole: true })[0].quantity, '5');
  assert.equal(app.addBox([], box, { out: true })[0].quantity, '1'); // a stock out takes pieces from it
});

test('a labelled box that is on its way is not entered by its name: that would count it twice', () => {
  const says = (code, location_name) => app.refusedLabel({ code, message: `M ${location_name}.`, location_name }, 'Site B');
  assert.match(says('LABEL_IN_TRANSIT', 'Site B'), /Receive/);
  assert.match(says('LABEL_IN_TRANSIT', 'Site A'), /^M Site A\. .*admin/);
  for (const at of ['Site A', 'Site B']) assert.doesNotMatch(says('LABEL_IN_TRANSIT', at), /by name/);
  assert.match(says('LABEL_OTHER_SITE', 'Site A'), /^M Site A\. Search for the product by name/);
  assert.match(says('UNKNOWN_CODE'), /^Invex does not know this label\./);
});

test('counting adds up per lot that a code names; another date asks nothing', () => {
  const box = (lot, expiry = null) => ({ product: P(), raw: '4800000000033', barcode: { id: 1, code: '4800000000033', pack_size: 1 }, lot, expiry, count: null });
  let rows = [];
  for (const b of [box('A', '2090-01-01'), box('B'), box('a'), box(null), box(null)]) rows = app.addBox(rows, b, { out: false, counting: true, pack: 2 });
  assert.deepEqual(rows.map((r) => `${r.lotNo}:${r.quantity}`), [':4', 'B:2', 'A:4']);
});

test('products nobody counted are asked about, those of an empty line too', () => {
  const [t] = app.incomingOf(S({ transfers: [comes({ items: [{ product_id: 1 }, { product_id: 2 }, { product_id: 3 }] })] }), []);
  assert.deepEqual(app.notCounted(t, [{ product_id: 2, quantity: '4' }, { product_id: 3, quantity: '' }]), [1, 3]);
});

test('a label says where its box can be used', () => {
  for (const out of [true, false]) assert.match(app.labelTrouble({ status: 'in_transit' }, out), /Receive/);
  assert.equal(app.receiveTrouble({ status: 'in_transit' }), '');
  for (const status of ['printed', 'in_stock', 'empty', 'void']) assert.notEqual(app.receiveTrouble({ status }), '');
});

// ---- What is sent ----

const row = (over = {}) => ({ key: 1, product_id: 1, quantity: '3', raw: null, pack_size: null, lot: null, box: null, lotNo: '', expiry: '', ...over });

test('a count is sent with the lot and the label it is about, and the reason only when there is one', () => {
  const [t] = app.incomingOf(S({ transfers: [comes()] }), []);
  const rows = [row({ lotNo: 'A', expiry: '2090-01-01', raw: '4800000000033', chosen: true, pack_size: 3 }), row({ quantity: '8', label: L() })];
  assert.deepEqual(JSON.parse(JSON.stringify(app.receiveData(t, rows, ' '))), { transfer_id: 7, items: [
    { product_id: 1, quantity: 3, lot: 'A', code: '4800000000033', chosen: true, pack_size: 3 }, { product_id: 1, quantity: 8, label_code: CODE }] });
  assert.equal(app.receiveData({ ...t, transfer_id: undefined, send_id: 'send-1' }, [], ' nobody else here ').override_reason, 'nobody else here');
});

test('a sending names the lot somebody chose, and the request it answers', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(app.sendData(2, 8, [row({ lot: { id: 3, lot: 'B', expiry: null, quantity: 5 } }), row({ label: L(), raw: CODE })]))), {
    to_location_id: 2, request_id: 8, items: [{ product_id: 1, quantity: 3, batch_id: 3, lot: 'B' }, { product_id: 1, quantity: 3, label_code: CODE, code: CODE }] });
  assert.equal('request_id' in JSON.parse(JSON.stringify(app.sendData(2, null, []))), false);
});

test('an answer that somebody was faster is told apart from one that this person can do something about', () => {
  const late = ['ALREADY_SENT', 'ALREADY_RECEIVED', 'ALREADY_RESOLVED', 'ALREADY_REVERSED', 'TRANSFER_DECLINED', 'TRANSFER_CANCELLED'];
  assert.deepEqual(late.filter((code) => !app.cameLate({ code })), []);
  assert.deepEqual(['REASON_REQUIRED', 'NOT_CANCELLING', 'SAME_PERSON', undefined].filter((code) => app.cameLate({ code })), []);
});

// ---- What a PIN is given for ----

test('the PIN of a request or a step opens on the server for exactly what was on the screen', async () => {
  const who = { user_id: 12, pin: '4821' };
  const open = (sealed, about, contents) => openPin(sealed, { userId: 12, about, contents: JSON.parse(JSON.stringify(contents)) });
  const items = [{ product_id: 1, quantity: 5 }];
  const ask = app.requestPin('key-1', 3, { from_location_id: 2, items, note: undefined });
  const sealed = await app.sealPin(pinKey, who, ...ask);
  assert.equal(open(sealed, 'transfer:request:key-1', [3, 2, items, null]), '4821');
  assert.equal(open(sealed, 'transfer:request:key-1', [3, 2, [{ product_id: 1, quantity: 6 }], null]), null);
  assert.equal(open(await app.sealPin(pinKey, who, ...app.stepPin(7, 'confirm-back', {})), 'transfer:7:confirm-back', [null, null]), '4821');
  const outcome = [{ product_id: 1, outcome: 'lost' }];
  assert.equal(open(await app.sealPin(pinKey, who, ...app.stepPin(7, 'resolve', { items: outcome })), 'transfer:7:resolve', [null, outcome]), '4821');
  assert.equal(open(await app.sealPin(pinKey, who, ...app.stepPin(7, 'cancel', { reason: 'wrong site' })), 'transfer:7:cancel', ['wrong site', null]), '4821');
  assert.equal(open(await app.sealPin(pinKey, who, ...app.stepPin(7, 'cancel', { reason: 'wrong site' })), 'transfer:7:cancel', ['another reason', null]), null);
});
