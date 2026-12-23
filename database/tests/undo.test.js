// The Records list and Undo: who may, for how long, and that exactly the same lots get their pieces back, once.
// Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');
const { shareDevice, setPin } = require('./pins');

let t;
let ids;
let staff; // tokens
let ben;
let admin;
let boss;
let staffId;
let n = 0;

const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const day = (d) => new Date(Date.now() + d * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

before(async () => {
  t = await start();
  ids = t.ids;
  staffId = await addUser(t.db, 'ana', 'staff', ids.storeA);
  staff = await signIn(t.db, staffId);
  ben = await signIn(t.db, await addUser(t.db, 'ben', 'staff', ids.storeA));
  admin = await signIn(t.db, ids.admin);
  boss = await signIn(t.db, ids.user);
});
after(() => t.stop());
afterEach(async () => {
  assert.deepEqual(await rows(`SELECT p.name, s.quantity, COALESCE(sum(b.quantity), 0)::int AS lots
      FROM invex.product_stock s JOIN invex.products p ON p.id = s.product_id AND p.track_expiry
      LEFT JOIN invex.product_batches b ON b.product_id = s.product_id AND b.location_id = s.location_id AND NOT b.is_deleted
     GROUP BY s.location_id, 1, 2 HAVING s.quantity <> COALESCE(sum(b.quantity), 0) OR s.quantity < 0`), []);
});

/** `lots`: [[lot, days until expiry, quantity]]. Without lots the product is not tracked and has `loose` pieces. */
const product = async (lots, { loose = 0, site = ids.storeA } = {}) => {
  n += 1;
  const { id } = await one(`INSERT INTO invex.products (name, strength, sku, category_id, track_expiry)
      VALUES ($1::varchar, '5 mg', $1, (SELECT min(id) FROM invex.categories), $2) RETURNING id`, [`ITEM${n}`, Boolean(lots)]);
  await setStock(t.db, id, site, loose + (lots || []).reduce((sum, lot) => sum + lot[2], 0));
  for (const [lot, expiry, quantity] of lots || []) {
    await t.db.query('INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, $5)', [id, site, lot, day(expiry), quantity]);
  }
  return id;
};
/** The stock and every lot of a product, to compare before and after. Empty lots do not count. */
const state = async (id) => ({
  stock: (await rows('SELECT location_id, quantity FROM invex.product_stock WHERE product_id = $1 AND quantity > 0 ORDER BY 1', [id])),
  lots: await rows('SELECT location_id, batch_no, expiry_date::text AS expiry, quantity FROM invex.product_batches WHERE product_id = $1 AND NOT is_deleted AND quantity > 0 ORDER BY id', [id]),
});

const sync = async (kind, data, { token = staff, status, ...extra } = {}) => {
  const rec = { id: randomUUID(), kind, location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data, ...extra };
  const r = await t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [rec] });
  assert.equal(r.status, 200, r.text);
  const [result] = r.body.results;
  assert.ok(status ? result.status === status : ['saved', 'review'].includes(result.status), JSON.stringify(result));
  return { ...result, sent: rec };
};
const out = (items, extra, reason = 'used') => sync('stock_out', { reason, items }, extra);
const into = (items, extra) => sync('stock_in', { items }, extra);
const undo = (what, token = staff, body = {}) => t.call(token, 'POST', `/records/${what.kind}/${what.id}/undo`, body);
const undone = async (what, token, body) => { const r = await undo(what, token, body); assert.equal(r.status, 200, r.text); return r.body.data; };
const refused = async (what, status, code, token, body) => {
  const r = await undo(what, token, body);
  assert.deepEqual([r.status, r.body.code], [status, code], r.text);
  return r.body;
};
const list = async (query = '', token = admin) => { const r = await t.call(token, 'GET', `/records${query}`); assert.equal(r.status, 200, r.text); return r.body; };
const find = async (what, token) => (await list('?limit=200', token)).data.find((r) => r.kind === what.kind && r.id === what.id);
const adjust = async (body) => {
  const { id } = await one(`SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'`);
  const r = await t.call(admin, 'POST', '/adjustments', { location_id: ids.storeA, reason_code_id: id, ...body });
  assert.equal(r.status, 201, r.text);
  return { kind: 'correction', id: String(r.body.data.id) };
};
const reviewId = async (key, kind = 'write_off') => (await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1 AND kind = $2 ORDER BY id LIMIT 1', [key, kind])).id;
const decide = async (id, action, body) => { const r = await t.call(admin, 'POST', `/reviews/${id}/decide`, { action, ...body }); assert.equal(r.status, 200, r.text); };

// ---- exactly the same lots

test('stock out: every lot gets its own pieces back', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5], ['C', 30, 7]]);
  const before = await state(id);
  const r = await out([{ product_id: id, quantity: 6 }, { product_id: id, quantity: 2, lot: 'C' }]);
  assert.deepEqual(r.record.undo, { kind: 'stock_out', id: String(r.record.id) });
  assert.deepEqual((await state(id)).lots.map((l) => [l.batch_no, l.quantity]), [['B', 2], ['C', 5]]);
  const record = await undone(r.record.undo);
  assert.deepEqual(await state(id), before);
  assert.deepEqual([record.status, record.undone_by, record.undo_reason, record.can_undo], ['undone', 'ana', null, false]);
  assert.ok(Date.parse(record.undone_at));
  assert.deepEqual(record.items.map((i) => [i.lot, i.quantity]), [['C', 2], ['A', 3], ['B', 3]].sort(), 'what it was stays readable');
});

test('stock in: the pieces leave the lot they went into, and only that one', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const before = await state(id);
  const r = await into([{ product_id: id, quantity: 4, lot: 'B', expiry: day(20) }, { product_id: id, quantity: 6, lot: 'NEW', expiry: day(300) }]);
  assert.equal((await state(id)).stock[0].quantity, 18);
  await undone(r.record.undo);
  assert.deepEqual(await state(id), before);
});

test('stock in whose pieces were used is refused, whole', async () => {
  const id = await product([['A', 10, 3]]);
  const other = await product([['X', 10, 3]]);
  const r = await into([{ product_id: other, quantity: 5, lot: 'X', expiry: day(10) }, { product_id: id, quantity: 6, lot: 'NEW', expiry: day(300) }]);
  await out([{ product_id: id, quantity: 1, lot: 'NEW' }]);
  const now = [await state(id), await state(other)];
  const { message } = await refused(r.record.undo, 409, 'ALREADY_USED');
  assert.equal(message, 'Some of it has been used. Count it instead.');
  assert.deepEqual([await state(id), await state(other)], now);
  assert.equal((await find(r.record.undo)).status, 'saved');
  // The pieces are there in total, but not in that lot: still refused.
  await into([{ product_id: id, quantity: 50, lot: 'A', expiry: day(10) }]);
  await refused(r.record.undo, 409, 'ALREADY_USED');
});

test('pieces that are in another lot since, by their date, are not said to be used', async () => {
  const moved = async (what) => assert.equal((await refused(what, 409, 'LOT_MOVED', admin)).message, 'Some of it was put in another lot since, by its expiry date. Count it instead.');
  const change = async (lot, quantity, expiry) => {
    const r = await t.call(admin, 'PUT', `/batches/${lot}/expiry`, { expiry_date: day(expiry), reason: 'Read on the box', quantity });
    assert.equal(r.status, 200, r.text);
  };
  const undated = async (pieces) => {
    const id = await product([['A', 10, 30]]);
    await setStock(t.db, id, ids.storeA, 30 + pieces);
    const lot = (await one(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity) VALUES ($1, $2, 'No date', $3) RETURNING id`, [id, ids.storeA, pieces])).id;
    return [id, lot, () => adjust({ product_id: id, adjustment_type: 'INCREASE', quantity_change: 6, batch_id: lot })];
  };
  const [id, lot, add] = await undated(4);
  const up = await add();
  await change(lot, 7, 100);
  const now = await state(id);
  await moved(up);
  assert.deepEqual(await state(id), now);
  // The rest too: they join a lot that has this date.
  await change(lot, 3, 100);
  await moved(up);
  // The date came before these pieces, or the whole lot got it and stayed one: then they were used.
  const more = await add();
  await out([{ product_id: id, quantity: 3, lot: 'No date' }]);
  await refused(more, 409, 'ALREADY_USED', admin);
  const [other, whole, fill] = await undated(0);
  const all = await fill();
  await change(whole, 6, 100);
  await out([{ product_id: other, quantity: 1, lot: `EXP ${day(100)}` }]);
  await refused(all, 409, 'ALREADY_USED', admin);

  // Came in while the product had no lots.
  const loose = await product(null, { loose: 1 });
  const came = await into([{ product_id: loose, quantity: 4 }]);
  assert.equal((await t.call(admin, 'PUT', `/products/${loose}`, { track_expiry: true })).status, 200);
  await moved(came.record.undo);
  await out([{ product_id: loose, quantity: 2 }]);
  await refused(came.record.undo, 409, 'ALREADY_USED', admin);
});

test('pieces that were reported and still wait are not taken back either', async () => {
  const id = await product([['A', 10, 3]]);
  const r = await into([{ product_id: id, quantity: 6, lot: 'NEW', expiry: day(300) }]);
  const reported = await out([{ product_id: id, quantity: 1, lot: 'NEW' }], {}, 'damaged');
  await refused(r.record.undo, 409, 'ALREADY_USED');
  await undone(reported.record.undo);
  await undone(r.record.undo);
  assert.deepEqual((await state(id)).stock[0].quantity, 3);
  const loose = await product(null, { loose: 2 });
  const came = await into([{ product_id: loose, quantity: 4 }]);
  await out([{ product_id: loose, quantity: 3 }], {}, 'damaged');
  await refused(came.record.undo, 409, 'ALREADY_USED');
});

test('pieces in no lot come from and go back to no lot', async () => {
  const id = await product(null, { loose: 10 });
  const before = await state(id);
  const r = await out([{ product_id: id, quantity: 4 }]);
  await undone(r.record.undo);
  assert.deepEqual(await state(id), before);
  const came = await into([{ product_id: id, quantity: 4 }]);
  await undone(came.record.undo);
  assert.deepEqual(await state(id), before);
  const more = await into([{ product_id: id, quantity: 4 }]);
  await out([{ product_id: id, quantity: 11 }]);
  await refused(more.record.undo, 409, 'ALREADY_USED');
});

test('taken before the product kept lots: what comes back waits for its date', async () => {
  const track = async (id) => assert.equal((await t.call(admin, 'PUT', `/products/${id}`, { track_expiry: true })).status, 200);
  const nodrift = async () => assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift'), []);
  const lots = async (id) => (await state(id)).lots.map((l) => [l.batch_no, l.expiry, l.quantity]);
  const id = await product(null, { loose: 20 });
  const used = await out([{ product_id: id, quantity: 4 }]);
  const down = await adjust({ product_id: id, adjustment_type: 'DECREASE', quantity_change: 3 });
  const damaged = await out([{ product_id: id, quantity: 2 }], {}, 'damaged');
  await decide(await reviewId(damaged.id), 'approve');
  const all = await out([{ product_id: id, quantity: 11 }]); // so that there is no lot yet when the first ones come back
  await track(id);
  await undone(used.record.undo, admin);
  assert.deepEqual(await lots(id), [['No date', null, 4]]);
  await nodrift();
  for (const what of [down, damaged.record.undo, all.record.undo]) await undone(what, admin);
  assert.deepEqual(await lots(id), [['No date', null, 20]]);
  await nodrift();
});

test('stock that changed while a product kept no lots: with lots again they add up, also after an undo', async () => {
  const track = async (id, on) => assert.equal((await t.call(admin, 'PUT', `/products/${id}`, { track_expiry: on })).status, 200);
  const lots = async (id) => (await state(id)).lots.map((l) => [l.batch_no, l.quantity]);
  const id = await product([['LATE', 90, 4], ['SOON', 10, 5]]);
  await track(id, false);
  const down = await adjust({ product_id: id, adjustment_type: 'DECREASE', quantity_change: 6 });
  await track(id, true);
  assert.deepEqual(await lots(id), [['LATE', 3]]);
  await undone(down, admin);
  assert.deepEqual(await lots(id), [['LATE', 3], ['No date', 6]]);
  assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift'), []);
});

test('what was short was never taken, so it does not come back', async () => {
  const id = await product([['A', 10, 3]]);
  const before = await state(id);
  const r = await out([{ product_id: id, quantity: 5 }], { live: false });
  assert.deepEqual(r.reviews, ['short']);
  const record = await undone(r.record.undo);
  assert.deepEqual(await state(id), before);
  assert.deepEqual(record.items.map((i) => [i.quantity, i.short]), [[3, 2]]);
  assert.deepEqual(await rows('SELECT status, decided_by FROM invex.stock_reviews WHERE order_id = $1', [r.record.id]), [{ status: 'undone', decided_by: staffId }], 'nothing left to look at');
  const again = await t.call(staff, 'POST', '/sync', { device_time: new Date().toISOString(), records: [r.sent] });
  assert.equal(again.body.results[0].duplicate, true, 'sent again it is not saved again');
  assert.deepEqual(await state(id), before);
});

test('a lot that was deleted meanwhile comes back with only these pieces', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const r = await out([{ product_id: id, quantity: 3 }]);
  await t.db.query(`UPDATE invex.product_batches SET is_deleted = TRUE WHERE product_id = $1 AND batch_no = 'A'`, [id]);
  await undone(r.record.undo);
  assert.deepEqual((await state(id)).lots.map((l) => [l.batch_no, l.quantity]), [['A', 3], ['B', 5]]);
});

test('a product that was deleted meanwhile does not stop it', async () => {
  const id = await product([['A', 10, 3]]);
  const before = await state(id);
  const r = await out([{ product_id: id, quantity: 3 }]);
  await t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [id]);
  await undone(r.record.undo);
  assert.deepEqual(await state(id), before);
});

test('nor does it matter that the person who made it is gone', async () => {
  const id = await product([['A', 10, 3]]);
  const before = await state(id);
  const cara = await addUser(t.db, 'cara', 'staff', ids.storeA);
  const r = await out([{ product_id: id, quantity: 3 }], { token: await signIn(t.db, cara) });
  await t.db.query('UPDATE invex.users SET is_deleted = TRUE WHERE id = $1', [cara]);
  await undone(r.record.undo, admin);
  assert.deepEqual(await state(id), before);
});

test('a correction by an admin: up, down, in a lot or not', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const batch = (await one(`SELECT id FROM invex.product_batches WHERE product_id = $1 AND batch_no = 'B'`, [id])).id;
  for (const body of [{ adjustment_type: 'DECREASE', quantity_change: 6 }, { adjustment_type: 'DECREASE', quantity_change: 2, batch_id: batch },
    { adjustment_type: 'INCREASE', quantity_change: 9, lot: 'C', expiry_date: '2037-01-31' }, { adjustment_type: 'INCREASE', quantity_change: 9, batch_id: batch }]) {
    const before = await state(id);
    const what = await adjust({ product_id: id, ...body });
    assert.notDeepEqual(await state(id), before);
    const row = await find(what);
    assert.deepEqual([row.status, row.items.length, row.items[0].quantity, row.reason], ['saved', 1, body.adjustment_type === 'INCREASE' ? body.quantity_change : -body.quantity_change, 'Quantity correction after recount']);
    await refused(what, 403, 'NOT_YOURS');
    await undone(what, admin);
    assert.deepEqual(await state(id), before);
  }
  const loose = await product(null, { loose: 5 });
  const up = await adjust({ product_id: loose, adjustment_type: 'INCREASE', quantity_change: 5 });
  await out([{ product_id: loose, quantity: 8 }]);
  await refused(up, 409, 'ALREADY_USED', admin);
});

test('older records did not note their lots: they are undone by the old rule', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const order = async (type, quantity) => {
    const made = (await one(`INSERT INTO invex.orders (order_type, ${type === 'OUT' ? 'source' : 'destination'}_location_id, user_id) VALUES ($1, $2, $3) RETURNING id`, [type, ids.storeA, ids.admin])).id;
    await t.db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 0)', [made, id, quantity]);
    return { kind: type === 'OUT' ? 'stock_out' : 'stock_in', id: String(made) };
  };
  await undone(await order('OUT', 4), admin);
  assert.equal((await state(id)).stock[0].quantity, 12);
  await undone(await order('IN', 10), admin);
  assert.equal((await state(id)).stock[0].quantity, 2);
  await refused(await order('IN', 10), 409, 'ALREADY_USED', admin);
  const what = await adjust({ product_id: id, adjustment_type: 'INCREASE', quantity_change: 5, lot: 'C', expiry_date: '2037-01-31' });
  await t.db.query('UPDATE invex.stock_adjustments SET lots = NULL WHERE id = $1', [what.id]);
  await undone(what, admin);
  assert.equal((await state(id)).stock[0].quantity, 2);
});

// ---- write-offs

test('a write-off that waits is taken back: nothing had left yet', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const before = await state(id);
  const r = await out([{ product_id: id, quantity: 5 }], {}, 'damaged');
  assert.deepEqual([r.record.id, r.record.undo], [null, { kind: 'write_off', id: r.sent.id }]);
  const row = await find(r.record.undo, staff);
  assert.deepEqual([row.status, row.reason, row.can_undo, row.items.map((i) => [i.lot, i.quantity, i.status])],
    ['waiting', 'damaged', true, [['A', 3, 'waiting'], ['B', 2, 'waiting']]]);
  assert.equal((await undone(r.record.undo)).status, 'undone');
  assert.deepEqual(await state(id), before);
  assert.deepEqual((await t.call(admin, 'POST', `/reviews/${await reviewId(r.sent.id)}/decide`, { action: 'approve' })).body.code, 'ALREADY_DECIDED');
  await out([{ product_id: id, quantity: 8 }], {}, 'damaged'); // all of it can be reported again
});

test('one that was approved: staff cannot, an admin puts exactly those pieces back', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const before = await state(id);
  const r = await out([{ product_id: id, quantity: 5 }], {}, 'damaged');
  await decide(await reviewId(r.sent.id), 'approve');
  assert.equal((await find(r.record.undo)).status, 'waiting', 'the other lot still waits');
  assert.equal((await state(id)).stock[0].quantity, 5);
  await refused(r.record.undo, 409, 'ALREADY_DECIDED');
  await undone(r.record.undo, admin, { reason: 'Wrong box' });
  assert.deepEqual(await state(id), before);
  const row = await find(r.record.undo);
  assert.deepEqual([row.status, row.undone_by, row.undo_reason, row.items.map((i) => i.status)], ['undone', 'manager', 'Wrong box', ['undone', 'undone']]);
  assert.deepEqual(await one('SELECT is_deleted, undone_by, undo_reason FROM invex.stock_adjustments ORDER BY id DESC LIMIT 1'),
    { is_deleted: true, undone_by: ids.admin, undo_reason: 'Wrong box' });
  // An admin's own needs no approval, and can be undone as well.
  const own = await out([{ product_id: id, quantity: 4 }], { token: admin }, 'damaged');
  assert.equal((await find(own.record.undo)).status, 'approved');
  await undone(own.record.undo, admin);
  assert.deepEqual(await state(id), before);
});

test('one that was refused has nothing to undo', async () => {
  const id = await product([['A', 10, 3]]);
  const r = await out([{ product_id: id, quantity: 2 }], {}, 'damaged');
  await decide(await reviewId(r.sent.id), 'refuse');
  assert.equal((await find(r.record.undo)).status, 'refused');
  await refused(r.record.undo, 409, 'ALREADY_DECIDED', admin);
  await refused(r.record.undo, 409, 'ALREADY_DECIDED');
});

// ---- who may, and how long

test('staff undo their own, within five minutes of when it was made', async () => {
  const id = await product([['A', 10, 50]]);
  const r = await out([{ product_id: id, quantity: 1 }]);
  assert.deepEqual([(await find(r.record.undo, staff)).can_undo, (await find(r.record.undo, ben)).can_undo, (await find(r.record.undo)).can_undo], [true, false, true]);
  await refused(r.record.undo, 403, 'NOT_YOURS', ben);
  await t.db.query(`UPDATE invex.orders SET made_at = now() - INTERVAL '4 minutes 55 seconds' WHERE id = $1`, [r.record.id]);
  await undone(r.record.undo);

  const late = await out([{ product_id: id, quantity: 1 }]);
  await t.db.query(`UPDATE invex.orders SET made_at = now() - INTERVAL '5 minutes 1 second' WHERE id = $1`, [late.record.id]);
  await refused(late.record.undo, 403, 'UNDO_TOO_LATE');
  assert.equal((await find(late.record.undo, staff)).can_undo, false);
  // Made without connection: the time it was made counts, not when it arrived. A clock that is ahead gives no more time.
  await refused((await out([{ product_id: id, quantity: 1 }], { live: false, made_at: ago(6) })).record.undo, 403, 'UNDO_TOO_LATE');
  const ahead = await out([{ product_id: id, quantity: 1 }], { live: false, made_at: ago(-60) });
  assert.ok((await one('SELECT made_at <= now() AS ok FROM invex.orders WHERE id = $1', [ahead.record.id])).ok);

  assert.equal((await undone(late.record.undo, admin)).undone_by, 'manager', 'an admin always can');
});

test('the super admin undoes with a reason; an admin may give one', async () => {
  const id = await product([['A', 10, 50]]);
  const r = await out([{ product_id: id, quantity: 1 }]);
  for (const reason of [undefined, null, '', '   ']) await refused(r.record.undo, 400, 'REASON_REQUIRED', boss, { reason });
  for (const reason of [5, 'x'.repeat(501)]) await refused(r.record.undo, 400, 'INVALID_REASON', boss, { reason });
  const row = await undone(r.record.undo, boss, { reason: ' Counted twice ' });
  assert.deepEqual([row.undone_by, row.undo_reason], ['Test User', 'Counted twice']);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual((await rows(`SELECT user_id, entity_type, entity_id FROM invex.activity_logs WHERE action = 'UNDO_RECORD' AND entity_id = $1`, [r.record.id])),
    [{ user_id: ids.user, entity_type: 'orders', entity_id: r.record.id }]);
  assert.equal((await one(`SELECT changed_by FROM invex.audit_logs WHERE table_name = 'orders' AND action = 'UPDATE' AND record_id = $1`, [r.record.id])).changed_by, ids.user);
});

test('another site, a record that is not there, a kind that is not one', async () => {
  const id = await product([['A', 10, 50]], { site: ids.storeB });
  const away = await out([{ product_id: id, quantity: 1 }], { token: admin, location_id: ids.storeB });
  assert.equal((await undo(away.record.undo)).status, 404);
  assert.equal(await find(away.record.undo, staff), undefined);
  for (const what of [{ kind: 'stock_in', id: away.record.undo.id }, { kind: 'stock_out', id: '999999' }, { kind: 'stock_out', id: 'x' }, { kind: 'correction', id: '99999999999999999999' },
    { kind: 'write_off', id: randomUUID() }, { kind: 'nothing', id: '1' }, { kind: 'constructor', id: '1' }, { kind: 'transfer', id: 'order-1' }]) {
    assert.equal((await undo(what, admin)).status, 404, JSON.stringify(what));
  }
});

test('twice is once, also at the same moment', async () => {
  const id = await product([['A', 10, 3], ['B', 20, 5]]);
  const before = await state(id);
  for (const reason of ['used', 'damaged']) {
    const r = await out([{ product_id: id, quantity: 5 }], { token: reason === 'used' ? staff : admin }, reason);
    const answers = await Promise.all(Array.from({ length: 8 }, () => undo(r.record.undo, admin)));
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, ...Array(7).fill(409)]);
    assert.deepEqual([...new Set(answers.filter((a) => a.status === 409).map((a) => a.body.code))], ['ALREADY_UNDONE']);
    assert.deepEqual(await state(id), before);
  }
  const r = await out([{ product_id: id, quantity: 1 }]);
  const key = { 'Idempotency-Key': randomUUID() };
  const send = () => t.call(staff, 'POST', `/records/stock_out/${r.record.id}/undo`, {}, key);
  assert.equal((await send()).status, 200);
  assert.deepEqual((await send()).body, { success: true, duplicate: true, message: 'Already saved.' });
});

test('undoing while others work: the stock is right, and no one waits for ever', async () => {
  const a = await product([['A', 10, 40], ['B', 20, 40]]);
  const b = await product([['X', 10, 40], ['Y', 20, 40]]);
  const made = [];
  for (let i = 0; i < 6; i += 1) {
    made.push(await out([{ product_id: a, quantity: 3 }, { product_id: b, quantity: 3 }]));
    made.push(await into([{ product_id: b, quantity: 5, lot: 'Y', expiry: day(20) }, { product_id: a, quantity: 5, lot: 'B', expiry: day(20) }]));
  }
  const before = [await state(a), await state(b)];
  const work = made.map((r) => undo(r.record.undo));
  for (let i = 0; i < 12; i += 1) work.push(out([{ product_id: i % 2 ? a : b, quantity: 1 }, { product_id: i % 2 ? b : a, quantity: 1 }], { token: i % 3 ? staff : admin }));
  const answers = await Promise.all(work);
  assert.deepEqual([...new Set(answers.slice(0, 12).map((r) => r.status))], [200]);
  const total = (s) => s.stock[0].quantity;
  // 6 × 3 came back, 6 × 5 left again, 12 × 1 were used.
  assert.deepEqual([total(await state(a)), total(await state(b))], before.map((s) => total(s) + 18 - 30 - 12));
});

test('undone while an admin approves it: one of the two, never both', async () => {
  for (let i = 0; i < 5; i += 1) {
    const id = await product([['A', 10, 5]]);
    const r = await out([{ product_id: id, quantity: 5 }], {}, 'damaged');
    const review = await reviewId(r.sent.id);
    const [u, d] = await Promise.all([undo(r.record.undo), t.call(admin, 'POST', `/reviews/${review}/decide`, { action: 'approve' })]);
    assert.deepEqual([u.status, d.status].sort(), [200, 409], `${u.text} ${d.text}`);
    assert.equal((await state(id)).stock[0]?.quantity ?? 0, u.status === 200 ? 5 : 0);
  }
});

test('an undone record is gone from the lists and numbers that count', async () => {
  const id = await product([['A', 10, 50]]);
  const r = await out([{ product_id: id, quantity: 20 }]);
  const usage = async () => (await one('SELECT invex.fn_avg_daily_usage($1, $2) AS n', [id, ids.storeA])).n;
  const orders = async () => (await t.call(admin, 'GET', '/orders')).body.data.some((o) => o.id === r.record.id);
  const history = async () => (await t.call(admin, 'GET', `/products/${id}/history`)).body.count;
  assert.deepEqual([await orders(), await history()], [true, 1]);
  await undone(r.record.undo);
  assert.deepEqual([await orders(), await history(), Number(await usage() ?? 0)], [false, 0, 0]);
});

// ---- the list

test('the list: every kind, newest first, with who, where, what and on which device', async () => {
  const id = await product([['A', 10, 50]]);
  const { name, sku } = await one('SELECT name, sku FROM invex.products WHERE id = $1', [id]);
  const expiry = day(10);
  const inn = await into([{ product_id: id, quantity: 7, lot: 'A', expiry }]);
  const used = await sync('stock_out', { reason: 'other', note: 'Training', items: [{ product_id: id, quantity: 2 }] });
  const waste = await out([{ product_id: id, quantity: 3 }], {}, 'damaged');
  const fix = await adjust({ product_id: id, adjustment_type: 'DECREASE', quantity_change: 1, notes: 'Shelf count' });
  // Transfers as they were saved before migration 025, both ways: they can still be read.
  const { id: adjusted } = await one(`INSERT INTO invex.stock_adjustments (product_id, location_id, to_location_id, adjustment_type, quantity_change, reason_code_id, user_id, adjustment_date)
    VALUES ($1, $2, $3, 'TRANSFER', 4, (SELECT id FROM invex.reason_codes WHERE code = 'TRANSFER'), $4, now()) RETURNING id`, [id, ids.storeA, ids.storeB, ids.admin]);
  const move = { kind: 'transfer', id: `adjustment-${adjusted}` };
  const { id: logged } = await one(`INSERT INTO invex.location_transfer_logs (product_id, from_location_id, to_location_id, quantity, transferred_by, transferred_at)
    VALUES ($1, $2, $3, 5, $4, now() + interval '1 second') RETURNING id`, [id, ids.storeA, ids.storeB, ids.admin]);

  const { data, total } = await list('?limit=6');
  assert.ok(total >= 6);
  assert.deepEqual(data.map((r) => [r.kind, r.id]), [['transfer', `log-${logged}`], ['transfer', move.id], ['correction', fix.id], ['write_off', waste.sent.id],
    ['stock_out', String(used.record.id)], ['stock_in', String(inn.record.id)]]);
  const { at, made_at, reference_no, ...row } = data[4];
  assert.ok(Date.parse(at) && Date.parse(made_at) && /^OUT-/.test(reference_no));
  assert.deepEqual(row, {
    kind: 'stock_out', id: String(used.record.id), location_id: ids.storeA, location_name: 'Store A', to_location_id: null, to_location_name: null,
    by: 'ana', by_id: staffId, picked_by: null, sent_by: null, device: null, reason: 'other', note: 'Training',
    items: [{ product_id: id, product_name: `${name} 5 mg`, sku, quantity: 2, short: 0, lot: 'A', expiry, label_code: null }],
    transfer_id: null, not_saved: [], saved_later: [], status: 'saved', undone_by: null, undone_at: null, undo_reason: null, can_undo: true });
  assert.deepEqual([data[0].to_location_name, data[0].items[0].quantity, data[0].can_undo, data[1].to_location_id], ['Store B', 5, false, ids.storeB]);
  assert.deepEqual([data[2].by, data[2].note, data[2].items[0].quantity, data[2].items[0].lot], ['manager', 'Shelf count', -1, 'A']);
  assert.doesNotMatch(JSON.stringify(data), /price|cost|supplier/);

  await refused(move, 409, 'CANNOT_UNDO', admin);
  await refused(data[0], 409, 'CANNOT_UNDO', admin);
  // Staff see their own site: a transfer from either side. The approval is not a second record.
  assert.ok(await find(move, staff));
  await decide(await reviewId(waste.sent.id), 'approve');
  assert.equal((await list()).total, total);
});

test('the list can be narrowed, and pages do not overlap', async () => {
  const all = await list('?limit=200');
  assert.equal(all.data.length, all.total);
  const kinds = [...new Set(all.data.map((r) => r.kind))].sort();
  assert.deepEqual(kinds, ['correction', 'stock_in', 'stock_out', 'transfer', 'write_off']);
  let sum = 0;
  for (const kind of kinds) {
    const some = await list(`?kind=${kind}&limit=200`);
    assert.ok(some.data.every((r) => r.kind === kind));
    sum += some.total;
  }
  assert.equal(sum, all.total);
  assert.deepEqual([...new Set((await list(`?user_id=${staffId}&limit=200`)).data.map((r) => r.by))], ['ana']);
  assert.ok((await list(`?location_id=${ids.storeB}&limit=200`)).data.every((r) => [r.location_id, r.to_location_id].includes(ids.storeB)));
  assert.equal((await t.call(staff, 'GET', `/records?location_id=${ids.storeB}`)).body.code, 'LOCATION_FORBIDDEN');
  const pages = [];
  for (let page = 1; pages.length < all.total; page += 1) pages.push(...(await list(`?limit=7&page=${page}`)).data);
  assert.deepEqual(pages.map((r) => `${r.kind} ${r.id}`), all.data.map((r) => `${r.kind} ${r.id}`));

  // Days are Manila days, both included.
  const id = await product([['A', 10, 50]]);
  const { record } = await out([{ product_id: id, quantity: 1 }]);
  await t.db.query(`UPDATE invex.orders SET made_at = '2026-03-09 23:59:59+08' WHERE id = $1`, [record.id]);
  const on = async (query) => (await list(`?${query}&limit=200`)).data.some((r) => r.id === String(record.id));
  assert.deepEqual([await on('from=2026-03-09&to=2026-03-09'), await on('from=2026-03-10'), await on('to=2026-03-08'), await on('to=2026-03-09')], [true, false, false, true]);
  for (const query of ['kind=x', 'kind[]=stock_in', 'from=yesterday', 'to=2026-02-30', 'user_id=x', 'from[]=2026-03-09']) {
    assert.equal((await t.call(admin, 'GET', `/records?${query}`)).status, 400, query);
  }
  for (const query of ['page=0', 'page=-1', 'page=x', 'limit=x', 'limit=100000', 'page=2147483647', 'page[]=1']) assert.ok((await t.call(admin, 'GET', `/records?${query}`)).status < 500, query);
});

test('a record deleted before there was an undo shows as undone, without who', async () => {
  const id = await product([['A', 10, 50]]);
  const { record } = await out([{ product_id: id, quantity: 1 }]);
  await t.db.query('UPDATE invex.orders SET is_deleted = TRUE WHERE id = $1', [record.id]);
  await t.db.query('UPDATE invex.order_items SET is_deleted = TRUE WHERE order_id = $1', [record.id]);
  const row = await find(record.undo);
  assert.deepEqual([row.status, row.undone_by, row.undone_at, row.items.length, row.can_undo], ['undone', null, null, 1, false]);
  await refused(record.undo, 409, 'ALREADY_UNDONE', admin);
  // Not what the test above wants: put the piece back.
  await t.db.query(`UPDATE invex.product_batches SET quantity = 50 WHERE product_id = $1`, [id]);
  await setStock(t.db, id, ids.storeA, 50);
});

// ---- on a shared device

test('on a shared device the PIN says who undoes', async () => {
  await setPin(t, staffId, '4821');
  await setPin(t, ids.admin, '9064');
  const ipad = await shareDevice(t);
  const id = await product([['A', 10, 50]]);
  const before = await state(id);
  const save = async (userId, pin, extra = {}) => {
    const rec = { id: randomUUID(), kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data: { reason: 'used', items: [{ product_id: id, quantity: 2 }] }, ...extra };
    rec.who = await ipad.sign(rec, userId, pin);
    const { body: { results: [r] } } = await t.call(ipad.token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [rec] });
    return r.record.undo;
  };
  const press = async (what, userId, pin, about = `undo:${what.kind}:${what.id}`) => undo(what, ipad.token, { ...(userId && { who: await ipad.who(userId, about, pin, [null]) }) });
  const what = await save(staffId, '4821');
  const row = await find(what, ipad.token);
  assert.deepEqual([row.by, row.device, row.can_undo], ['ana', 'Front desk', true]);
  assert.equal((await press(what)).body.code, 'WHO_REQUIRED');
  assert.deepEqual((await press(what, staffId, '1112')).body.tries_left, 4);
  assert.equal((await press(what, staffId, '4821', 'undo:stock_out:1')).body.code, 'PIN_UNREADABLE');
  const done = await press(what, staffId, '4821');
  assert.deepEqual([done.status, done.body.data.undone_by], [200, 'ana'], done.text);
  assert.deepEqual(await state(id), before);

  const theirs = await save(ids.admin, '9064');
  assert.equal((await press(theirs, staffId, '4821')).body.code, 'NOT_YOURS');
  assert.equal((await press(theirs, ids.admin, '9064')).status, 200);
  // Nobody confirmed it, so it is nobody's own: an admin.
  const unknown = await save(staffId, '1112', { live: false });
  assert.equal((await find(unknown)).by, null);
  assert.equal((await press(unknown, staffId, '4821')).body.code, 'NOT_YOURS');
  assert.equal((await press(unknown, ids.admin, '9064')).status, 200);
  assert.deepEqual(await state(id), before);
  assert.deepEqual(await one(`SELECT changed_by, device_id FROM invex.audit_logs WHERE table_name = 'orders' ORDER BY id DESC LIMIT 1`), { changed_by: ids.admin, device_id: ipad.id });

  // An admin works at every site, but this iPad is of one.
  const far = await product([['A', 10, 50]], { site: ids.storeB });
  const away = await out([{ product_id: far, quantity: 1 }], { token: admin, location_id: ids.storeB });
  assert.equal((await press(away.record.undo, ids.admin, '9064')).status, 404);
  assert.ok((await list('?limit=200', ipad.token)).data.every((r) => [r.location_id, r.to_location_id].includes(ids.storeA)));
  await t.db.query(`UPDATE invex.orders SET made_at = now() - INTERVAL '6 minutes' WHERE id = $1`, [(await save(staffId, '4821')).id]);
  assert.equal((await list('?limit=1&kind=stock_out', ipad.token)).data.some((r) => r.can_undo && r.items[0].product_id === id), false);
});

test('pieces that come back after their empty lot was filled again with another date keep their own date', async () => {
  const lotsOf = async (id) => Object.fromEntries((await state(id)).lots.map((l) => [l.batch_no, [l.expiry, l.quantity]]));
  const undo = async (kind, record) => assert.equal((await t.call(admin, 'POST', `/records/${kind}/${record.id}/undo`, {})).status, 200);
  // Emptied by a stock out, and filled by a delivery.
  const id = await product([['L1', 40, 3]]);
  const out = await sync('stock_out', { reason: 'used', items: [{ product_id: id, quantity: 3 }] });
  const came = await sync('stock_in', { items: [{ product_id: id, quantity: 5, lot: 'L1', expiry: day(400) }] });
  await undo('stock_out', out.record);
  assert.deepEqual(await lotsOf(id), { L1: [day(400), 5], [`L1 (${day(40)})`]: [day(40), 3] });
  // It is an ordinary lot again: the next box of it is found, whatever is printed after the name here.
  await sync('stock_in', { items: [{ product_id: id, quantity: 1, lot: 'l1', expiry: day(40) }] });
  assert.deepEqual((await lotsOf(id))[`L1 (${day(40)})`], [day(40), 4]);
  await undo('stock_in', came.record);
  assert.deepEqual(await lotsOf(id), { [`L1 (${day(40)})`]: [day(40), 4] });

  // The same on the Adjustments page, and when the lot was filled and emptied twice.
  const two = await product([['L1', 40, 3]]);
  const first = await sync('stock_out', { reason: 'used', items: [{ product_id: two, quantity: 3 }] });
  await sync('stock_in', { items: [{ product_id: two, quantity: 2, lot: 'L1', expiry: day(200) }] });
  const second = await sync('stock_out', { reason: 'used', items: [{ product_id: two, quantity: 2 }] });
  const { id: reason } = await one("SELECT id FROM invex.reason_codes WHERE adjustment_type IN ('INCREASE', 'BOTH') AND NOT is_deleted ORDER BY id LIMIT 1");
  const more = await t.call(admin, 'POST', '/adjustments', { product_id: two, location_id: ids.storeA, adjustment_type: 'INCREASE', quantity_change: 1, reason_code_id: reason, lot: 'L1', expiry_date: day(300) });
  assert.equal(more.status, 201, more.text);
  await undo('stock_out', second.record);
  await undo('stock_out', first.record);
  assert.deepEqual(await lotsOf(two), { L1: [day(300), 1], [`L1 (${day(200)})`]: [day(200), 2], [`L1 (${day(40)})`]: [day(40), 3] });
});
