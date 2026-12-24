// Today on a phone: which cards there are and in which order, that none of them tells how many there should be of what is
// still to be counted, and when somebody is asked before they leave a list. Node strips the types of the app's own files.
// Run: pnpm test
require('./env');
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { capabilitiesOf } = require('../../backend/src/utils/capabilities');

let app;
before(async () => { app = Object.assign({}, await import('../../frontend/src/lib/today.ts'), await import('../../frontend/src/lib/offline/stock.ts'), await import('../../frontend/src/lib/modes.ts')); });

const as = (role) => (capability) => capabilitiesOf(role).includes(capability);
const inDays = (n) => app.manilaDay(new Date(Date.now() + n * 86_400_000).toISOString());
const A = { id: 1, name: 'Site A' };
const B = { id: 2, name: 'Site B' };
const lot = (id, expiry, quantity) => ({ id, lot: `L${id}`, expiry, quantity });
const P = (id, name, over = {}) => ({ id, name, strength: null, sku: name, unit_of_measure: null, track_expiry: true, is_controlled: false, photo_version: null, barcodes: [], low_level: 0, fill_level: 0, on_hand: 20, lots: [], ...over });
const S = (products = [], over = {}) => ({ site: A, sites: [A, B], products, restock_orders: [], labels: [], transfers: [], counts: { day: app.manilaDay(), items: [] }, ...over });
const tasks = (...ids) => ({ day: app.manilaDay(), items: ids.map((product_id) => ({ product_id, done: false })) });
/** As the device keeps a product that is still to be counted today. */
const open = (product) => ({ ...product, on_hand: null, lots: product.lots.map((l) => ({ ...l, quantity: null })) });
const T = (over = {}) => ({ id: 7, status: 'in_transit', from: B, to: A, note: null, requested_by: null, requested_at: null, sent_by: 'Cora', sent_at: '2026-06-01T02:00:00Z', late: false,
  items: [{ product_id: 1, product_name: 'Gauze', requested: null, sent: null }], actions: ['receive'], ...over });
const entry = (over = {}) => ({ seq: 1, user_id: 5, record: { id: 'r', kind: 'stock_out', location_id: 1, data: {} }, label: { title: 'Stock out', lines: [] }, tries: 0, message: null, ...over });
const cards = (over = {}) => app.todayCards({ can: as('staff'), shared: false, me: 5, stock: S(), waiting: [], transfers: null, reviews: null, expired: null, ...over });
const kinds = (list) => list.map((c) => c.kind).filter((kind, i, all) => kind !== all[i - 1]);

const LOW = (id, name) => P(id, name, { low_level: 30, fill_level: 60 });
const FULL = () => S([LOW(1, 'Gauze'), P(2, 'Gloves', { lots: [lot(1, inDays(-3), 4), lot(2, inDays(9), 6)] }), open(P(3, 'Saline'))], { counts: tasks(3) });

test('the order: records that need this person, transfers, counts, reviews, running low, expired, expiring soon', () => {
  const all = { stock: FULL(), waiting: [entry({ message: 'Not enough.' })], transfers: [T()], reviews: 2 };
  assert.deepEqual(kinds(cards({ ...all, can: as('admin') })), ['records', 'transfer', 'count', 'review', 'low', 'expired', 'soon']);
  assert.deepEqual(kinds(cards(all)), ['records', 'transfer', 'count', 'low', 'expired', 'soon']); // only admins decide about reviews
  assert.deepEqual(cards({ ...all, can: as('super_admin') }).filter((c) => c.kind !== 'records'), []); // moves no stock
});

test('nothing to do gives no cards, and neither does a device without a stock list', () => {
  assert.deepEqual(cards({ stock: S([P(1, 'Gauze')]) }), []);
  assert.deepEqual(cards({ stock: null }), []);
  assert.deepEqual(kinds(cards({ stock: null, transfers: [T()], reviews: 1, can: as('admin') })), ['transfer', 'review']); // one source that is missing leaves the others
});

test('at most ten of a kind, then one card that leads to the whole list', () => {
  const low = cards({ stock: S(Array.from({ length: 13 }, (_, i) => LOW(i + 1, `P${String(i).padStart(2, '0')}`))) });
  assert.equal(low.length, 11);
  assert.deepEqual([low[9].product.name, low[10].product, low[10].title, low[10].to], ['P09', undefined, '3 more are running low', '/restock']);
  const ten = cards({ stock: S(Array.from({ length: 10 }, (_, i) => open(P(i + 1, `P${i}`))), { counts: tasks(1, 2, 3, 4, 5, 6, 7, 8, 9, 10) }) });
  assert.equal(ten.length, 10);
});

test('a card leads to its page with the product filled in, and is gone when the task is done', () => {
  const [transfer, count, low] = cards({ stock: FULL(), transfers: [T()] });
  assert.deepEqual([transfer.to, transfer.site, count.to, low.to], ['/scan/receive/7', 1, '/scan/count/3', '/restock']);
  assert.equal(cards({ stock: S([LOW(1, 'Gauze')]), can: as('admin') })[0].to, '/restock?order=1');
  assert.deepEqual(cards({ stock: S([P(3, 'Saline')], { counts: { day: app.manilaDay(), items: [{ product_id: 3, done: true }] } }) }), []);
  assert.deepEqual(cards({ stock: S([open(P(3, 'Saline'))], { counts: { ...tasks(3), day: '2020-01-01' } }) }), []); // the list of another day
});

test('each transfer has the button for what this person can do with it', () => {
  const at = (status, action, over) => { const [c] = cards({ transfers: [T({ status, actions: [action], ...over })], can: as('admin') }); return [c.to, c.site]; };
  assert.deepEqual(at('in_transit', 'override'), ['/scan/receive/7', 1]);
  assert.deepEqual(at('requested', 'send', { from: A, to: B }), ['/scan/send/7', 1]);
  assert.deepEqual(at('cancelling', 'confirm_back'), ['/transfers/7', undefined]);
  assert.deepEqual(at('short', 'resolve'), ['/transfers/7', undefined]);
  // Only what is missing, how many, and no number that this person may not know.
  const item = (product_name, sent, received, over) => ({ product_name, requested: null, sent, received, missing: sent === null ? null : sent - received, outcome: null, ...over });
  const items = [item('Gloves', 12, 10), item('Vials', 4, 4), item('Gauze', 5, 4, { outcome: 'lost' }), item('Saline', null, null)];
  assert.deepEqual(cards({ transfers: [T({ status: 'short', actions: ['resolve'], items })], can: as('admin') })[0].items, ['2 × Gloves', 'Saline']);
  const mixed = [T({ status: 'short', actions: ['resolve'] }), T({ id: 8, status: 'requested', actions: ['send'], from: A, to: B }), T({ id: 9 })];
  assert.deepEqual(cards({ transfers: mixed, can: as('admin') }).map((c) => c.button), ['Receive', 'Send it', 'Open the transfer']);
  assert.deepEqual(cards({ transfers: [T({ actions: ['cancel'] })] }), []); // may, but does not have to
});

test('without the server the transfers are those of the device; who sent one does not count it', () => {
  const OPEN = { note: null, items: [{ product_id: 1, requested: 3 }], requested_by_id: 9, requested_at: '2026-06-01T02:00:00Z', sent_by_id: null, sent_at: null };
  const stock = S([P(1, 'Gauze')], { transfers: [{ ...OPEN, id: 7, status: 'in_transit', from: B, to: A, sent_by_id: 9, sent_at: '2026-06-01T02:00:00Z' }, { ...OPEN, id: 8, status: 'requested', from: A, to: B }] });
  assert.deepEqual(cards({ stock }).map((c) => c.to), ['/scan/receive/7', '/scan/send/8']);
  assert.deepEqual(cards({ stock, me: 9 }), []);
  assert.deepEqual(cards({ stock, me: 9, can: as('admin') }).map((c) => c.to), ['/scan/receive/7']); // with a reason
  assert.deepEqual(cards({ stock, me: -4, shared: true }).map((c) => c.to), ['/scan/receive/7', '/scan/send/8']); // known only after the name
});

test('expired lots: the whole lot is filled in; what somebody reported, or recorded on this device, is done', () => {
  const stock = S([P(2, 'Gloves', { lots: [lot(1, inDays(-3), 4)] })]);
  const [card] = cards({ stock });
  assert.deepEqual([card.to, card.lot.id, card.lot.left], [undefined, 1, 4]);
  const known = (left) => [{ id: 1, product_id: 2, location_id: 1, batch_no: 'L1', expiry: inDays(-3), quantity: 4, reported: 4 - left, left, product_name: 'Gloves', location_name: 'Site A' }];
  assert.equal(cards({ stock, expired: known(1) })[0].lot.left, 1);
  assert.deepEqual(cards({ stock, expired: known(0) }), []);
  assert.deepEqual(cards({ stock, waiting: [entry({ record: { id: 'r', kind: 'stock_out', location_id: 1, data: { reason: 'expired', items: [{ product_id: 2, quantity: 4 }] } } })] }), []);
});

test('expiring soon is within 30 days, the first to expire first', () => {
  const soon = cards({ stock: S([P(1, 'A', { lots: [lot(1, inDays(31), 4), lot(2, inDays(30), 4)] }), P(2, 'B', { lots: [lot(3, inDays(0), 4), lot(4, inDays(5), 0), lot(5, null, 9)] })]) });
  assert.deepEqual(soon.map((c) => c.key), ['soon 2 L3', 'soon 1 L2']);
});

test('what is still to be counted gives one card, the same whatever Invex has: no number, no level, no other card', () => {
  const make = (on_hand, over) => S([open(P(1, 'Gauze', { on_hand, low_level: 30, fill_level: 60, lots: [lot(1, inDays(-2), on_hand), lot(2, inDays(3), 5)] })), P(2, 'Tape')], { counts: tasks(1), ...over });
  for (const role of ['staff', 'admin']) {
    const [card, ...others] = cards({ stock: make(0), can: as(role) });
    assert.deepEqual([card.kind, others], ['count', []]);
    assert.doesNotMatch(`${card.title} ${card.text} ${card.button}`, /\d|low|expire|left|stock/i);
    assert.deepEqual(cards({ stock: make(500), can: as(role) }), [card]);
    // What the server says about its lots makes no card either, also when it tells an admin the numbers.
    const expired = [{ id: 1, product_id: 1, location_id: 1, batch_no: 'L1', expiry: inDays(-2), quantity: 4, reported: 0, left: 4, product_name: 'Gauze', location_name: 'Site A' }];
    assert.deepEqual(cards({ stock: make(500), can: as(role), expired }), [card]);
  }
});

test('counts come by name, so their order says nothing', () => {
  const stock = S([open(P(1, 'Tape', { low_level: 9, fill_level: 20 })), open(P(2, 'Gauze'))], { counts: tasks(1, 2) });
  assert.deepEqual(cards({ stock }).map((c) => c.product.name), ['Gauze', 'Tape']);
});

test('a number nobody knows is not in the card of a transfer either', () => {
  const [card] = cards({ transfers: [T({ sent_at: null })] });
  assert.doesNotMatch(`${card.title} ${card.text}`, /\d/);
  assert.deepEqual(card.items, ['Gauze']);
  const many = Array.from({ length: 7 }, (_, i) => ({ product_id: i, product_name: `P${i}`, requested: null, sent: null }));
  assert.deepEqual(cards({ transfers: [T({ items: many })] })[0].items, ['P0', 'P1', 'P2', 'P3', 'and 3 more']);
});

test('a shared phone: how many records wait but not whose, and only pages it may open', () => {
  const mine = entry({ user_id: -4, message: 'Not enough gauze.', label: { title: 'Stock out by Ana', lines: ['3 × Gauze'] } });
  const list = cards({ stock: FULL(), shared: true, me: -4, waiting: [mine], transfers: [T()], reviews: 3 });
  assert.deepEqual(kinds(list), ['records', 'transfer', 'count', 'low', 'expired', 'soon']);
  assert.doesNotMatch(JSON.stringify([list[0].title, list[0].text]), /Ana|Gauze/i);
  const many = cards({ stock: S(Array.from({ length: 12 }, (_, i) => P(i + 1, `P${i}`, { lots: [lot(i + 1, inDays(2), 4)] }))), shared: true, me: -4 });
  assert.equal(many.at(-1).to, '/stock'); // Lots is not there
});

test("somebody else's record on this device is not this person's task", () => {
  assert.deepEqual(cards({ waiting: [entry({ user_id: 6, message: 'Not enough.' })] }), []);
  assert.deepEqual(cards({ waiting: [entry()] }), []); // it is sent by itself
});

test('the modes of the camera are those this person may use; + starts with Stock out', () => {
  assert.deepEqual(app.modesFor(as('staff')).map((m) => m.to), ['/scan/in', '/scan/out', '/scan/count', '/scan/send', '/scan/receive']);
  assert.deepEqual(app.modesFor(as('super_admin')), []);
  assert.deepEqual(app.modesFor((c) => c === 'stock.move').map((m) => m.to), ['/scan/in', '/scan/out']);
});

test('another mode asks first while there is something on the list', () => {
  assert.equal(app.asksFirst(2, '/scan/out', '/scan/send'), true);
  assert.equal(app.asksFirst(0, '/scan/out', '/scan/send'), false);
  assert.equal(app.asksFirst(2, '/scan/out', '/scan/out'), false);
});

test('a transfer for another site than the one of this device says which', () => {
  const text = (over) => cards({ can: as('admin'), transfers: [T(over)] })[0].text;
  assert.match(text({ from: A, to: B }), /^For Site B\. Sent /);
  assert.match(text({ status: 'requested', actions: ['send'], from: B, to: A }), /^For Site B to send\. /);
  assert.doesNotMatch(text(), /Site [AB]/);
});
