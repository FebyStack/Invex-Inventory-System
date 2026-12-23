// Lots by hand and on the move: changing a date, adding pieces, a transfer, switching tracking on, and what expires today.
// The database is two days behind Manila here, so everything that asks for today has to ask for Manila's.
// Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DB, addUser, connect, signIn, setStock } = require('./setup');
const { start } = require('./api');
const { manilaToday, addDays } = require('../../backend/services/askTime');

const day = (n) => addDays(manilaToday(), n);
const words = (date) => new Date(date).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).replace('Sept', 'Sep');
let t;
let ids;
let admin;
let staff;
let category;
let reason;

const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];

before(async () => {
  t = await start();
  ids = t.ids;
  await t.db.query(`ALTER DATABASE ${DB.database} SET timezone = '<B>+40'`);
  await t.db.end();
  t.db = await connect();
  admin = await signIn(t.db, ids.admin);
  staff = await signIn(t.db, await addUser(t.db, 'ana', 'staff', ids.storeA));
  category = (await one('SELECT id FROM invex.categories')).id;
  reason = Object.fromEntries((await rows('SELECT code, id FROM invex.reason_codes')).map((r) => [r.code, r.id]));
});
after(async () => { await t.db.end(); await t.stop(); });

// The rule that must hold whatever a test did.
afterEach(async () => assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift'), []));

let n = 0;
/** A product with lots at Site A: [[lot, days until it expires, pieces]]; `loose` pieces are in no lot. */
const product = async (lots = [], { tracked = true, loose = 0, site = ids.storeA } = {}) => {
  n += 1;
  const { id } = await one('INSERT INTO invex.products (name, sku, category_id, track_expiry) VALUES ($1, $1, $2, $3) RETURNING id', [`LOT${n}`, category, tracked]);
  await setStock(t.db, id, site, loose + lots.reduce((sum, lot) => sum + lot[2], 0));
  for (const [lot, expires, quantity] of lots) await addLot(id, site, lot, expires, quantity);
  return id;
};
const addLot = (id, site, lot, expires, quantity) => t.db.query(
  'INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, $5)',
  [id, site, lot, expires === null ? null : day(expires), quantity]);
/** { lot: [date, pieces] } */
const lots = async (id, site = ids.storeA) => Object.fromEntries((await rows(
  'SELECT batch_no, expiry_date::text AS date, quantity FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND NOT is_deleted ORDER BY id',
  [id, site])).map((l) => [l.batch_no, [l.date, l.quantity]]));
const lotId = async (id, lot, site = ids.storeA) => (await one(
  'SELECT id FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND batch_no = $3', [id, site, lot])).id;
const send = async (kind, data, { by = staff, ...more } = {}) => (await t.call(by, 'POST', '/sync', { device_time: new Date().toISOString(),
  records: [{ id: randomUUID(), kind, location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data, ...more }] })).body.results[0];
const used = (id, quantity, more, options) => send('stock_out', { reason: 'used', items: [{ product_id: id, quantity, ...more }] }, options);
const ok = (r, status = 200) => { assert.equal(r.status, status, r.text); return r.body; };
const refused = (r, status, message) => { assert.equal(r.status, status, r.text); if (message) assert.match(r.body.message, message); };

// ---- the date of a lot ----

const change = (id, expiry_date, why = 'Read wrong', by = admin, more = {}) => t.call(by, 'PUT', `/batches/${id}/expiry`, { expiry_date, reason: why, ...more });

test('an admin changes the date of a lot with pieces, and who, why and both dates are written down', async () => {
  const id = await product([['L1', 300, 5]]);
  const lot = await lotId(id, 'L1');
  const { data } = ok(await change(lot, day(100), '  Read wrong '));
  assert.deepEqual([data.id, data.batch_no, data.quantity], [lot, 'L1', 5]);
  assert.deepEqual(await lots(id), { L1: [day(100), 5] });
  const log = await one(`SELECT user_id, entity_type, entity_id, location_id, details FROM invex.activity_logs WHERE action = 'CHANGE_LOT_DATE'`);
  assert.deepEqual({ ...log, details: JSON.parse(log.details) }, { user_id: ids.admin, entity_type: 'product_batches', entity_id: lot, location_id: ids.storeA,
    details: { product_name: `LOT${n}`, batch_no: 'L1', old_date: day(300), new_date: day(100), reason: 'Read wrong' } });
});

test('a lot that is named after its date is named after the new one', async () => {
  const id = await product([[`EXP ${day(50)}`, 50, 1], [`L1 (${day(60)})`, 60, 2], ['No date', null, 3]]);
  ok(await change(await lotId(id, `EXP ${day(50)}`), day(51)));
  ok(await change(await lotId(id, `L1 (${day(60)})`), day(61)));
  ok(await change(await lotId(id, 'No date'), day(52)));
  assert.deepEqual(await lots(id), { [`EXP ${day(51)}`]: [day(51), 1], [`L1 (${day(61)})`]: [day(61), 2], [`EXP ${day(52)}`]: [day(52), 3] });
  // A name that only a deleted lot still has is free.
  await t.db.query('UPDATE invex.product_batches SET is_deleted = TRUE, quantity = 0 WHERE product_id = $1 AND expiry_date = $2', [id, day(51)]);
  await t.db.query('UPDATE invex.product_stock SET quantity = 5 WHERE product_id = $1', [id]);
  ok(await change(await lotId(id, `EXP ${day(52)}`), day(51)));
  assert.deepEqual((await lots(id))[`EXP ${day(51)}`], [day(51), 3]);
});

test('a date that makes it the same lot as another one is refused, and says what to do', async () => {
  const id = await product([['L1', 300, 5], [`l1 (${day(100)})`, 100, 2]]);
  const start = await lots(id);
  const r = await change(await lotId(id, 'L1'), day(100));
  refused(r, 409, /already here with/);
  assert.match(r.body.message, /Stock out.*Adjustments/);
  assert.equal(r.body.code, 'LOT_EXISTS');
  refused(await change(await lotId(id, 'L1'), day(300)), 409, /has that date already/);
  assert.deepEqual(await lots(id), start);
  // The same number at another site is another lot.
  await setStock(t.db, id, ids.storeB, 1);
  await addLot(id, ids.storeB, 'L1', 200, 1);
  ok(await change(await lotId(id, 'L1'), day(200)));
});

const some = (id, expiry_date, quantity) => change(id, expiry_date, 'Counted', admin, { quantity });
const label = (id, pieces, lot) => t.call(admin, 'POST', '/labels', { product_id: id, count: 1, pieces, in_stock: { location_id: ids.storeA, batch_id: lot } });

test('pieces without a date get their dates in parts, and the rest keeps waiting', async () => {
  const id = await product([['No date', null, 30]]);
  const lot = await lotId(id, 'No date');
  const { data } = ok(await some(lot, day(100), 18));
  assert.deepEqual([data.batch_no, data.quantity, data.expiry], [`EXP ${day(100)}`, 18, day(100)], 'the answer is the lot with the date');
  assert.deepEqual(await lots(id), { 'No date': [null, 12], [`EXP ${day(100)}`]: [day(100), 18] });
  const { details } = await one(`SELECT details FROM invex.activity_logs WHERE action = 'CHANGE_LOT_DATE' AND entity_id = $1`, [lot]);
  assert.deepEqual([JSON.parse(details).quantity, JSON.parse(details).batch_no], [18, 'No date']);

  for (const wrong of [0, -1, 1.5, 'some']) refused(await some(lot, day(50), wrong), 400, /whole number/);
  refused(await some(lot, day(50), 13), 409, /Only 12 pieces/);
  ok(await some(lot, day(50), 5));
  // More with a date that is there already join it, the last ones too.
  ok(await some(lot, day(100), 3));
  ok(await change(lot, day(100)));
  assert.deepEqual(await lots(id), { 'No date': [null, 0], [`EXP ${day(100)}`]: [day(100), 25], [`EXP ${day(50)}`]: [day(50), 5] });
  const listed = ok(await t.call(admin, 'GET', '/batches')).data.filter((b) => b.product_id === id).map((b) => b.batch_no);
  assert.deepEqual(listed.sort(), [`EXP ${day(50)}`, `EXP ${day(100)}`].sort(), 'without pieces there is nothing left to give a date');

  // A lot with a name keeps it. All of a lot with a date change together.
  const named = await product([['L7', null, 10], ['L8', 40, 6]]);
  ok(await some(await lotId(named, 'L7'), day(60), 4));
  assert.deepEqual(await lots(named), { L7: [null, 6], L8: [day(40), 6], [`L7 (${day(60)})`]: [day(60), 4] });
  refused(await some(await lotId(named, 'L8'), day(60), 2), 400, /all its pieces/);
  ok(await some(await lotId(named, 'L8'), day(60), 6));
});

test('a part of the pieces without a date: a box with a label stays in the lot its label is of', async () => {
  const id = await product([['No date', null, 30]]);
  const lot = await lotId(id, 'No date');
  const { data: [box] } = ok(await label(id, 10, lot), 201);
  refused(await some(lot, day(100), 21), 409, /Only 20 .*label.*void/i);
  assert.deepEqual(ok(await some(lot, day(100), 20)).data.old_labels, [], 'none of them has a label');
  // The box is all that is left: it goes to the lot with that date, and so does what waits to be written off.
  await t.db.query(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, product_id, batch_id, label_id, quantity, reason) VALUES ('write_off', $1, $2, $3, $4, $5, 2, 'damaged')`,
    [ids.storeA, ids.admin, id, lot, box.id]);
  const { data } = ok(await some(lot, day(100), 10));
  assert.deepEqual([data.quantity, data.old_labels], [30, [box.id]]);
  assert.deepEqual((await used(id, 1, { label_code: box.code })).record.items[0].lots, [{ lot: `EXP ${day(100)}`, expiry: day(100), quantity: 1 }]);
  assert.equal((await one(`SELECT batch_id FROM invex.stock_reviews WHERE label_id = $1`, [box.id])).batch_id, data.id);
});

test('after another date, the answer names the labels that still show the old one', async () => {
  const id = await product([['L1', 300, 30]]);
  const lot = await lotId(id, 'L1');
  const boxes = [];
  for (let i = 0; i < 3; i += 1) boxes.push(ok(await label(id, 5, lot), 201).data[0].id);
  ok(await t.call(admin, 'POST', `/labels/${boxes[0]}/void`, {}));
  assert.deepEqual(ok(await change(lot, day(100))).data.old_labels, boxes.slice(1));
});

test('a date somebody else has changed meanwhile is not overwritten', async () => {
  const id = await product([['L1', 300, 5], ['No date', null, 2]]);
  const [lot, undated] = [await lotId(id, 'L1'), await lotId(id, 'No date')];
  const saw = (which, old_expiry_date, date) => change(which, date, 'Read wrong', admin, { old_expiry_date });
  ok(await saw(lot, day(300), day(100)));
  const r = await saw(lot, day(300), day(200));
  refused(r, 409, new RegExp(`${words(day(100))}.*Nothing was changed`));
  assert.equal(r.body.code, 'DATE_CHANGED');
  ok(await saw(undated, null, day(90)));
  assert.equal((await saw(undated, null, day(80))).body.code, 'DATE_CHANGED');
  assert.deepEqual(await lots(id), { L1: [day(100), 5], [`EXP ${day(90)}`]: [day(90), 2] });
  refused(await saw(lot, 'yesterday', day(200)), 400);
  ok(await saw(lot, day(100), day(200)));
  ok(await change(lot, day(150)));
});

test('changing a date takes an admin, a real date and a reason', async () => {
  const id = await product([['L1', 300, 5]]);
  const lot = await lotId(id, 'L1');
  for (const by of [staff, await signIn(t.db, ids.user)]) refused(await change(lot, day(100), 'x', by), 403);
  for (const date of ['05/06/2027', '2027-02-30', '', null, 20270101]) refused(await change(lot, date), 400, /real expiry date/);
  for (const why of ['', '   ', null, 5]) refused(await change(lot, day(100), why), 400, /why|reason/);
  refused(await change(lot, day(100), 'x'.repeat(501)), 400, /500/);
  refused(await change(999999, day(100)), 404);
  refused(await change('abc', day(100)), 400);
  assert.deepEqual(await lots(id), { L1: [day(300), 5] });
});

test('stock in with another date than the lot has says who can change it, and where', async () => {
  const id = await product([['L1', 300, 5]]);
  const into = (by) => send('stock_in', { items: [{ product_id: id, quantity: 1, lot: 'L1', expiry: day(100) }] }, { by });
  const [asStaff, asAdmin] = [await into(staff), await into(admin)];
  assert.deepEqual([asStaff.code, asAdmin.code], ['LOT_DATE_DIFFERS', 'LOT_DATE_DIFFERS']);
  assert.match(asStaff.message, /ask an admin/);
  assert.match(asAdmin.message, /Batches page/);
});

test('nothing else changes a lot by hand', async () => {
  const id = await product([['L1', 300, 5]]);
  const lot = await lotId(id, 'L1');
  refused(await t.call(admin, 'POST', '/batches', { product_id: id, location_id: ids.storeA, batch_no: 'L2', quantity: 50, expiry_date: day(9) }), 404);
  refused(await t.call(admin, 'PUT', `/batches/${lot}`, { quantity: 99 }), 404);
  refused(await t.call(admin, 'DELETE', `/batches/${lot}`), 404);

  // A product form may still send the date it was shown. Another one is not saved, and neither is the rest.
  const first = await product([['INIT-X', 300, 5]]);
  ok(await t.call(admin, 'PUT', `/products/${first}`, { name: 'Renamed', track_expiry: true, expiry_date: day(300) }));
  refused(await t.call(admin, 'PUT', `/products/${first}`, { name: 'Again', track_expiry: true, expiry_date: day(100) }), 409, /Batches page/);
  assert.equal((await one('SELECT name FROM invex.products WHERE id = $1', [first])).name, 'Renamed');
  assert.deepEqual([await lots(id), await lots(first)], [{ L1: [day(300), 5] }, { 'INIT-X': [day(300), 5] }]);
});

// ---- a transfer ----

/** Sends pieces to another site, where somebody else receives all of them. Returns the refusal, or how they were received. */
const move = async (id, quantity, { from = ids.storeA, to = ids.storeB, ...more } = {}) => {
  const [sender, receiver] = from === ids.storeA ? [staff, admin] : [admin, staff];
  const sent = await send('transfer_send', { to_location_id: to, items: [{ product_id: id, quantity, ...more }] }, { by: sender, location_id: from });
  return sent.status !== 'saved' ? sent
    : send('transfer_receive', { transfer_id: sent.record.id, items: [{ product_id: id, quantity }] }, { by: receiver, location_id: to });
};

test('a transfer keeps the date of every piece: another date is another lot', async () => {
  const id = await product([['L1', 40, 6], ['L2', 50, 2], ['No date', null, 1]]);
  await setStock(t.db, id, ids.storeB, 1);
  await addLot(id, ids.storeB, 'l1', 300, 1);
  await addLot(id, ids.storeB, 'L2', 400, 0);
  assert.equal((await move(id, 4)).status, 'saved');
  assert.deepEqual(await lots(id, ids.storeB), { l1: [day(300), 1], L2: [day(400), 0], [`L1 (${day(40)})`]: [day(40), 4] });
  // Again to the lot with that date; an empty lot takes the date.
  assert.equal((await move(id, 5)).status, 'saved');
  assert.deepEqual(await lots(id, ids.storeB), { l1: [day(300), 1], L2: [day(50), 2], [`L1 (${day(40)})`]: [day(40), 6], 'No date': [null, 1] });
  // Back where the name is free or its own, it has its own name again.
  assert.equal((await move(id, 6, { from: ids.storeB, to: ids.storeA, batch_id: await lotId(id, `L1 (${day(40)})`, ids.storeB) })).status, 'saved');
  assert.deepEqual(await lots(id), { L1: [day(40), 6], L2: [day(50), 0], 'No date': [null, 0] });
  // Stock in finds it there under the name it got.
  await t.db.query('UPDATE invex.product_batches SET batch_no = $2 WHERE id = $1', [await lotId(id, 'L1'), `L1 (${day(40)})`]);
  await addLot(id, ids.storeA, 'L1', 300, 0);
  await t.db.query(`UPDATE invex.product_batches SET quantity = 1 WHERE product_id = $1 AND location_id = $2 AND batch_no = 'L1'`, [id, ids.storeA]);
  await setStock(t.db, id, ids.storeA, 7);
  assert.equal((await send('stock_in', { items: [{ product_id: id, quantity: 1, lot: 'L1', expiry: day(40) }] })).status, 'saved');
  assert.deepEqual((await lots(id))[`L1 (${day(40)})`], [day(40), 7]);
});

test('expired pieces do not go to another site, and the answer says why', async () => {
  const id = await product([['OLD', -3, 6], ['TODAY', 0, 2]]);
  const [old, start] = [await lotId(id, 'OLD'), await lots(id)];
  const no = (r, code, message) => { assert.deepEqual([r.status, r.code], ['refused', code]); assert.match(r.message, message); };
  no(await move(id, 1, { batch_id: old }), 'EXPIRED_LOT', new RegExp(`^Lot OLD of .* expired on ${words(day(-3))}\\.`));
  no(await move(id, 3), 'NOT_ENOUGH', /^Only 2 left/);
  assert.deepEqual([await lots(id), await lots(id, ids.storeB)], [start, {}]);
  assert.equal((await move(id, 2)).status, 'saved');
  assert.deepEqual([await lots(id), await lots(id, ids.storeB)], [{ OLD: [day(-3), 6], TODAY: [day(0), 0] }, { TODAY: [day(0), 2] }]);
  no(await move(id, 1), 'EXPIRED_LOT', /^Only expired stock of .* is left: lot OLD/);
  // Written off here, they still can be.
  ok(await t.call(admin, 'POST', '/adjustments', { product_id: id, location_id: ids.storeA, adjustment_type: 'DECREASE', quantity_change: 6, reason_code_id: reason.EXPIRED }), 201);
  assert.equal((await lots(id)).OLD[1], 0);
  // Without tracking nobody looks at the date.
  const free = await product([['OLD', -3, 6]], { tracked: false });
  assert.equal((await move(free, 1, { batch_id: await lotId(free, 'OLD') })).status, 'saved');
});

// ---- adding pieces by hand ----

const add = (id, quantity_change, more) => t.call(admin, 'POST', '/adjustments', { product_id: id, location_id: ids.storeA, adjustment_type: 'INCREASE',
  quantity_change, reason_code_id: reason.FOUND, ...more });

test('pieces an admin adds go to the lot the admin says, one that is there or a new one', async () => {
  const id = await product([['OLD', -3, 0], ['NEW', 200, 20]]);
  const start = await lots(id);
  const r = await add(id, 3);
  refused(r, 400, /lot.*reload/i); // the app of before does not ask for it
  assert.equal(r.body.code, 'LOT_REQUIRED');
  refused(await add(id, 3, { lot: 'L9' }), 400, /expiry date/);
  refused(await add(id, 3, { lot: 'L9', expiry_date: '2027-02-30' }), 400, /real expiry date/);
  refused(await add(id, 3, { lot: 'x'.repeat(51), expiry_date: day(9) }), 400, /50/);
  refused(await add(id, 3, { lot: 'new', expiry_date: day(100) }), 409, new RegExp(`Lot NEW .*${words(day(200))}.*Batches page`));
  assert.deepEqual(await lots(id), start);

  const saved = ok(await add(id, 3, { batch_id: await lotId(id, 'NEW') }), 201);
  assert.equal(saved.data.batch_id, await lotId(id, 'NEW'));
  ok(await add(id, 1, { lot: ' new ', expiry_date: day(200) }), 201);
  ok(await add(id, 2, { lot: 'L9', expiry_date: day(90) }), 201);
  ok(await add(id, 4, { expiry_date: day(80) }), 201);
  ok(await add(id, 5, { lot: 'old', expiry_date: day(70) }), 201);
  assert.deepEqual(await lots(id), { OLD: [day(70), 5], NEW: [day(200), 24], L9: [day(90), 2], [`EXP ${day(80)}`]: [day(80), 4] });
  assert.equal((await used(id, 35)).status, 'saved');
  ok(await add(await product([], { tracked: false }), 3), 201);
});

test('pieces an admin takes off by hand come from the lot the admin says, and no other', async () => {
  const id = await product([['OLD', 10, 5], ['NEW', 200, 20]]);
  const take = (quantity_change, more) => t.call(admin, 'POST', '/adjustments', { product_id: id, location_id: ids.storeA, adjustment_type: 'DECREASE', quantity_change,
    reason_code_id: reason.DAMAGED, ...more });
  const batch_id = await lotId(id, 'NEW');
  ok(await take(4, { batch_id }), 201);
  assert.deepEqual(await lots(id), { OLD: [day(10), 5], NEW: [day(200), 16] });
  const r = await take(17, { batch_id });
  refused(r, 409, /Lot NEW has only 16 /);
  assert.equal(r.body.code, 'NOT_ENOUGH');
  assert.deepEqual(await lots(id), { OLD: [day(10), 5], NEW: [day(200), 16] });
  // To another site the same.
  const away = await send('transfer_send', { to_location_id: ids.storeB, items: [{ product_id: id, quantity: 17, batch_id }] });
  assert.deepEqual([away.status, away.code, away.left], ['refused', 'NOT_ENOUGH', 16]);
  assert.deepEqual(await lots(id), { OLD: [day(10), 5], NEW: [day(200), 16] });
  ok(await take(2), 201); // the app of before names no lot: what expires first
  assert.deepEqual(await lots(id), { OLD: [day(10), 3], NEW: [day(200), 16] });
});

test('a long lot name is not cut in the middle of a character', async () => {
  const long = `${'x'.repeat(36)}\u{1F600}yz`;
  const id = await product([[long, 300, 1]]);
  assert.equal((await send('stock_in', { items: [{ product_id: id, quantity: 2, lot: long, expiry: day(40) }] }, { live: false })).status, 'review');
  const cut = `${'x'.repeat(36)}\u{1F600} (${day(40)})`;
  assert.deepEqual(await lots(id), { [long]: [day(300), 1], [cut]: [day(40), 2] });
  // The database cuts it the same way: it is one lot.
  assert.equal((await one('SELECT invex.fn_lot_for($1, $2, $3, $4) AS lot', [id, ids.storeA, long, day(40)])).lot, await lotId(id, cut));
});

// ---- switching tracking on ----

test('switching tracking on puts the pieces of each site in a lot without a date, and that can be finished', async () => {
  const id = await product([['L1', 100, 2]], { tracked: false, loose: 30 });
  await setStock(t.db, id, ids.storeB, 4);
  // A box and a report of pieces that are in no lot go with them.
  const code = 'IVX-AAAAAAAAAAAAAAAA';
  await t.db.query(`INSERT INTO invex.box_labels (code, product_id, pieces, pieces_left, status, location_id, received_at, created_by) VALUES ($1, $2, 10, 10, 'in_stock', $3, now(), $4)`,
    [code, id, ids.storeA, ids.admin]);
  const report = await t.db.query(`INSERT INTO invex.stock_reviews (kind, location_id, user_id, product_id, quantity, reason) VALUES ('write_off', $1, $2, $3, 3, 'damaged') RETURNING id`,
    [ids.storeA, ids.admin, id]);

  ok(await t.call(admin, 'PUT', `/products/${id}`, { track_expiry: true }));
  assert.deepEqual([await lots(id), await lots(id, ids.storeB)], [{ L1: [day(100), 2], 'No date': [null, 30] }, { 'No date': [null, 4] }]);
  ok(await t.call(admin, 'PUT', `/products/${id}`, { track_expiry: true, notes: 'again' }));
  assert.equal((await lots(id))['No date'][1], 30);

  assert.deepEqual((await used(id, 4, { label_code: code })).record.items[0].lots, [{ lot: 'No date', expiry: null, quantity: 4 }]);
  assert.deepEqual((await used(id, 4)).record.items[0].lots.map((l) => [l.lot, l.quantity]), [['L1', 2], ['No date', 2]]);
  ok(await t.call(admin, 'POST', `/reviews/${report.rows[0].id}/decide`, { action: 'approve' }));
  assert.deepEqual(await lots(id), { L1: [day(100), 0], 'No date': [null, 21] });

  const listed = ok(await t.call(admin, 'GET', '/batches')).data.filter((b) => b.product_id === id && b.expiry_date === null);
  assert.deepEqual(listed.map((b) => [b.batch_no, b.location_id]).sort((a, b) => a[1] - b[1]), [['No date', ids.storeA], ['No date', ids.storeB]]);
  ok(await change(await lotId(id, 'No date'), day(70)));
  assert.deepEqual(await lots(id), { L1: [day(100), 0], [`EXP ${day(70)}`]: [day(70), 21] });
});

test('the first pieces of a new product with tracking and no date are in a lot without a date', async () => {
  const { photos } = require('./photos');
  const { data } = ok(await t.call(admin, 'POST', '/products', { name: 'Fresh', category_id: category, location_id: ids.storeA, track_expiry: true, initial_quantity: 8, photos: photos() }), 201);
  assert.deepEqual(await lots(data.id), { 'No date': [null, 8] });
});

test('an import row with a date switches tracking on the same way', async () => {
  const id = await product([], { tracked: false, loose: 40 });
  ok(await t.call(admin, 'POST', '/import/products/commit', { rows: [{ name: `LOT${n}`, unit_price: 1, category_id: category, location_id: ids.storeA, initial_quantity: 3,
    expiry_date: day(90) }] }), 201);
  assert.deepEqual(await lots(id), { 'No date': [null, 40], [`INIT-LOT${n}`]: [day(90), 3] });
});

test('stock in that was made without a date before tracking was on is not lost', async () => {
  const id = await product([['L1', 100, 2]]);
  const items = [{ product_id: id, quantity: 5 }, { product_id: id, quantity: 1, lot: 'L1' }, { product_id: id, quantity: 1, lot: 'L2' }];
  const held = await send('stock_in', { items }, { live: false });
  assert.equal(held.status, 'held');
  const review = await one(`SELECT id FROM invex.stock_reviews WHERE submission_id = $1`, [held.id]);
  ok(await t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action: 'apply' }));
  assert.deepEqual(await lots(id), { L1: [day(100), 3], 'No date': [null, 5], L2: [null, 1] });
});

// ---- today ----

test('what expires counts from the date in Manila, wherever the database is', async () => {
  const id = await product([['GONE', -1, 1], ['TODAY', 0, 1], ['WEEK', 7, 1], ['MONTH', 30, 1], ['AFTER', 31, 1]]);
  assert.notEqual((await one('SELECT CURRENT_DATE::text AS d')).d, day(0));
  const mine = (list) => list.filter((b) => b.sku === `LOT${n}` || b.product_id === id).map((b) => b.batch_no);
  assert.deepEqual(mine(ok(await t.call(admin, 'GET', '/batches/expiring?days=30')).data), ['TODAY', 'WEEK', 'MONTH']);
  const report = ok(await t.call(admin, 'GET', '/reports/expiring?days=30')).data.filter((b) => b.sku === `LOT${n}`);
  assert.deepEqual(report.map((b) => [b.batch_no, b.days_until_expiry]), [['GONE', -1], ['TODAY', 0], ['WEEK', 7], ['MONTH', 30]]);
  assert.deepEqual((await rows('SELECT batch_no, days_until_expiry AS days FROM invex.vw_expiring_batches WHERE sku = $1 ORDER BY expiry_date', [`LOT${n}`])).map((b) => [b.batch_no, b.days]),
    [['GONE', -1], ['TODAY', 0], ['WEEK', 7], ['MONTH', 30]]);

  await t.db.query('UPDATE invex.product_batches SET is_deleted = TRUE WHERE product_id <> $1', [id]);
  await t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id <> $1', [id]);
  assert.equal(ok(await t.call(admin, 'GET', '/dashboard/urgent-batches?days=30')).data.expiringCount, 3);
  const summary = await one('SELECT expiring_soon_count::int AS soon, expired_count::int AS gone FROM invex.location_stock_summary WHERE location_id = $1', [ids.storeA]);
  assert.deepEqual(summary, { soon: 3, gone: 1 });
  const { runScan } = require('../../backend/services/notificationService');
  const alerts = (await runScan({ silent: true })).findings.filter((a) => a.type.endsWith('_BATCH'));
  assert.deepEqual(alerts.map((a) => [a.type, a.body.match(/^Batch (\w+)/)[1], a.body.match(/expire[ds] [^(]+(?= \()/)[0]]),
    [['EXPIRED_BATCH', 'GONE', 'expired 1 day ago'], ['EXPIRING_BATCH', 'TODAY', 'expires today'], ['EXPIRING_BATCH', 'WEEK', 'expires in 7 days']]);

  await used(id, 1);
  const { data } = ok(await t.call(admin, 'GET', '/reports/dashboard'));
  const last = data.charts.stockMovementSeries.at(-1);
  assert.deepEqual([new Date(last.date).toLocaleDateString('en-CA'), last.out >= 1], [day(0), true]);
});
