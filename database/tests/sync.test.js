// Records made on a device and sent through POST /api/sync: saved once, never lost, stock right after every step.
// Also what a device may keep (the snapshot) and what happens to records of a session that was ended.
// Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash, randomBytes } = require('node:crypto');
const { existsSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');

let t;
let ids;
let staff; // tokens
let admin;
let boss;
let staffId;

const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const HOUR = 3_600_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
/** The date in Manila `n` days from now, as YYYY-MM-DD. */
const day = (n) => new Date(Date.now() + n * 24 * HOUR).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

before(async () => {
  t = await start();
  ids = t.ids;
  staffId = await addUser(t.db, 'ana', 'staff', ids.storeA);
  staff = await signIn(t.db, staffId);
  admin = await signIn(t.db, ids.admin);
  boss = await signIn(t.db, ids.user);
});
after(() => t.stop());

// The rule that must hold whatever a test did.
afterEach(async () => {
  assert.deepEqual(await rows(`SELECT p.name, s.location_id, s.quantity, COALESCE(sum(b.quantity), 0)::int AS lots
      FROM invex.product_stock s JOIN invex.products p ON p.id = s.product_id AND p.track_expiry
      LEFT JOIN invex.product_batches b ON b.product_id = s.product_id AND b.location_id = s.location_id AND NOT b.is_deleted
     GROUP BY 1, 2, 3 HAVING s.quantity <> COALESCE(sum(b.quantity), 0) OR s.quantity < 0`), []);
});

let n = 0;
/** A product at Store A. `lots`: [[lot, expiry, quantity]]; a product with lots tracks expiry. `loose` pieces are in no lot. */
const product = async (lots, { loose = 0, site = ids.storeA, tracked = Boolean(lots) } = {}) => {
  n += 1;
  const { id } = await one(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
      VALUES ($1, $1, (SELECT min(id) FROM invex.categories), 12.5, $2) RETURNING id`, [`ITEM${n}`, tracked]);
  await setStock(t.db, id, site, loose + (lots || []).reduce((sum, lot) => sum + lot[2], 0));
  for (const [lot, expiry, quantity] of lots || []) {
    await t.db.query('INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, $5)',
      [id, site, lot, expiry, quantity]);
  }
  return id;
};
const lotId = async (productId, lot) => (await one('SELECT id FROM invex.product_batches WHERE product_id = $1 AND batch_no = $2', [productId, lot])).id;
const stock = async (id, site = ids.storeA) => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, site]))?.quantity;
const lots = async (id, site = ids.storeA) => Object.fromEntries((await rows(
  `SELECT batch_no, quantity FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND NOT is_deleted ORDER BY expiry_date, id`,
  [id, site])).map((r) => [r.batch_no, r.quantity]));
const reviewsOf = (recordId) => rows('SELECT * FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id', [recordId]);
const orders = async () => (await one('SELECT count(*)::int AS n FROM invex.orders')).n;

const record = (kind, data, extra) => ({ id: randomUUID(), kind, location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data, ...extra });
const later = { live: false };
const used = (items, extra, data) => record('stock_out', { reason: 'used', items, ...data }, extra);
const received = (items, extra) => record('stock_in', { items }, extra);
const send = (token, records, extra) => t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records, ...extra });
/** Sends one record and returns its result. */
const save = async (rec, token = staff, extra) => {
  const r = await send(token, [rec], extra);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.results.length, 1);
  assert.equal(r.body.results[0].id, rec.id);
  return r.body.results[0];
};
const refused = async (rec, code, token) => {
  const before = await orders();
  const r = await save(rec, token);
  assert.deepEqual([r.status, r.code], ['refused', code], JSON.stringify(r));
  assert.ok(r.message);
  assert.equal(await orders(), before);
  assert.deepEqual(await reviewsOf(rec.id), []);
  return r;
};

// ---- saved once ----

test('a stock out takes the pieces, answers what it did, and is saved as one order', async () => {
  const id = await product([['L1', day(30), 4], ['L2', day(60), 6]]);
  const rec = used([{ product_id: id, quantity: 7 }]);
  const r = await save(rec);
  const order = await one('SELECT * FROM invex.orders ORDER BY id DESC LIMIT 1');
  assert.deepEqual(r, { id: rec.id, status: 'saved', reviews: [], record: { kind: 'stock_out', id: order.id, undo: { kind: 'stock_out', id: String(order.id) }, items: [{
    product_id: id, name: `ITEM${n}`, quantity: 7, short: 0, on_hand: 3,
    lots: [{ lot: 'L1', expiry: day(30), quantity: 4 }, { lot: 'L2', expiry: day(60), quantity: 3 }] }] } });
  assert.deepEqual(await lots(id), { L1: 0, L2: 3 });
  assert.deepEqual([order.order_type, order.source_location_id, order.user_id, order.reason, order.saved_offline],
    ['OUT', ids.storeA, staffId, 'used', false]);
  assert.match(order.reference_no, /^OUT-ITEM\d+-\d{5}$/);
  assert.ok(Math.abs(order.made_at - Date.now()) < 5000);
  const lines = await rows('SELECT batch_id, quantity, short_quantity FROM invex.order_items WHERE order_id = $1 ORDER BY id', [order.id]);
  assert.deepEqual(lines, [{ batch_id: await lotId(id, 'L1'), quantity: 4, short_quantity: 0 }, { batch_id: await lotId(id, 'L2'), quantity: 3, short_quantity: 0 }]);
  // The audit trail names the person.
  const { changed_by } = await one(`SELECT changed_by FROM invex.audit_logs WHERE table_name = 'orders' AND record_id = $1 ORDER BY id LIMIT 1`, [order.id]);
  assert.equal(changed_by, staffId);
});

test('the same record sent again, live or later, answers the first result and moves nothing', async () => {
  const id = await product([['L1', day(30), 10]]);
  const rec = used([{ product_id: id, quantity: 2 }]);
  const first = await save(rec);
  assert.deepEqual(await save(rec), { ...first, duplicate: true });
  assert.deepEqual(await save({ ...rec, live: false }), { ...first, duplicate: true });
  assert.equal(await stock(id), 8);

  // Twice in one request too.
  const twice = used([{ product_id: id, quantity: 1 }], later);
  const { body } = await send(staff, [twice, twice]);
  assert.deepEqual(body.results.map((r) => [r.status, r.duplicate]), [['saved', undefined], ['saved', true]]);
  assert.equal(await stock(id), 7);
});

test('a refused record leaves nothing behind, so it can still be saved later', async () => {
  const id = await product([['L1', day(30), 1]]);
  const rec = used([{ product_id: id, quantity: 3 }]);
  await refused(rec, 'NOT_ENOUGH');
  const r = await save({ ...rec, live: false });
  assert.deepEqual([r.status, r.reviews], ['review', ['short']]);
  assert.equal(await stock(id), 0);
});

test('the same record from another person is not saved again', async () => {
  const id = await product([['L1', day(30), 10]]);
  const rec = used([{ product_id: id, quantity: 2 }], later);
  await save(rec);
  const r = await save(rec, admin);
  assert.deepEqual([r.status, r.code, r.record], ['refused', 'ALREADY_SAVED', undefined]);
  assert.deepEqual([await stock(id), await reviewsOf(rec.id)], [8, []]);
});

test('a number that something else has already: refused live, held under a new number when made earlier', async () => {
  const id = await product([['L1', day(30), 10]]);
  const rec = used([{ product_id: id, quantity: 2 }], later);
  await save(rec);
  let more = 0;
  for (const [other, token] of [[{ ...rec, data: { ...rec.data, items: [{ product_id: id, quantity: 5 }] } }, staff],
    [{ ...rec, kind: 'stock_in' }, staff], [{ ...rec, made_at: ago(HOUR) }, staff], [{ ...rec, data: { ...rec.data, items: [{ product_id: id, quantity: 3 }] } }, admin]]) {
    await refused({ ...other, live: true }, 'ID_TAKEN', token);
    const held = await save(other, token);
    more += 1;
    assert.deepEqual([held.id, held.status, held.code, held.reviews], [rec.id, 'held', 'ID_TAKEN', ['held']]);
    assert.equal((await save(other, token)).duplicate, true, 'sent again: the same answer');
    const waiting = await rows(`SELECT * FROM invex.stock_reviews WHERE reason = 'id_taken' ORDER BY id`);
    assert.equal(waiting.length, more);
    const review = waiting.at(-1);
    assert.notEqual(review.submission_id, rec.id);
    assert.deepEqual([review.kind, review.user_id, review.details.record.data],
      ['held', token === admin ? ids.admin : staffId, other.kind === 'stock_in' ? { items: other.data.items } : other.data]); // a delivery has no reason
  }
  assert.equal(await stock(id), 8);
  // It is a record like any other: an admin can apply it.
  const last = await one(`SELECT id FROM invex.stock_reviews WHERE reason = 'id_taken' ORDER BY id DESC LIMIT 1`);
  const applied = await t.call(admin, 'POST', `/reviews/${last.id}/decide`, { action: 'apply' });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(await stock(id), 5);
});

test('one record sent ten times at the same moment is saved once', async () => {
  const id = await product([['L1', day(30), 50]]);
  const rec = used([{ product_id: id, quantity: 3 }], later);
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => save({ ...rec, live: i % 2 === 0 })));
  assert.deepEqual(all.filter((r) => !r.duplicate).length, 1);
  assert.ok(all.every((r) => r.status === 'saved'));
  assert.equal(await stock(id), 47);
});

test('a record without an answer: the device asks what became of it, and one that was not saved never is', async () => {
  const id = await product([['L1', day(30), 100]]);
  const ask = async (key, token = staff) => { const r = await t.call(token, 'POST', '/sync/settle', { id: key }); assert.equal(r.status, 200, r.text); return r.body; };
  const take = (quantity, extra, data) => used([{ product_id: id, quantity }], extra, data);

  const saved = take(2);
  const first = await save(saved);
  for (let i = 0; i < 2; i += 1) assert.deepEqual(await ask(saved.id), { success: true, saved: true, record: first });
  const review = take(3, {}, { reason: 'damaged' });
  assert.deepEqual([(await save(review)).status, (await ask(review.id)).record.status], ['review', 'review']);
  const held = take(1, { ...later, kind: 'nonsense' });
  assert.deepEqual([(await save(held)).status, (await ask(held.id)).saved, (await ask(held.id)).record.status], ['held', true, 'held']);

  // The request comes only now: too late, whatever it says.
  const lost = take(5);
  for (let i = 0; i < 2; i += 1) assert.deepEqual(await ask(lost.id), { success: true, saved: false, record: null });
  await refused(lost, 'ID_TAKEN');
  assert.deepEqual(await ask(lost.id), { success: true, saved: false, record: null });
  assert.equal(await stock(id), 98);

  // Somebody else hears nothing about it, and cannot stop it either.
  const mine = take(4);
  assert.equal((await ask(mine.id, admin)).saved, false);
  assert.equal((await save(mine)).status, 'saved');
  assert.deepEqual(await ask(mine.id, admin), { success: true, saved: false, record: null });
  assert.equal(await stock(id), 94);

  for (const key of [undefined, null, 7, {}, 'short', 'x'.repeat(65), "' OR 1=1 -- and more"]) {
    const r = await t.call(staff, 'POST', '/sync/settle', { id: key });
    assert.deepEqual([r.status, r.body.code], [400, 'INVALID_ID'], String(key));
  }
});

test('asked at the moment the record is being saved: the answer is what happened to it', async () => {
  const id = await product([['L1', day(30), 100]]);
  let taken = 0;
  for (let i = 0; i < 12; i += 1) {
    const rec = used([{ product_id: id, quantity: 1 }]);
    const [result, { body }] = await Promise.all([save(rec), t.call(staff, 'POST', '/sync/settle', { id: rec.id })]);
    taken += result.status === 'saved' ? 1 : 0;
    assert.equal(body.saved, result.status === 'saved');
    if (!body.saved) assert.equal(result.code, 'ID_TAKEN');
  }
  assert.equal(await stock(id), 100 - taken);
});

test('different records at the same moment never take more than there is, live or later', async () => {
  const [a, b] = [await product([['L1', day(30), 5], ['L2', day(40), 5]]), await product([['M1', day(30), 10]])];
  const take = (live) => Array.from({ length: 8 }, (_, i) => used(
    i % 2 ? [{ product_id: a, quantity: 2 }, { product_id: b, quantity: 2 }] : [{ product_id: b, quantity: 2 }, { product_id: a, quantity: 2 }], { live }));
  const live = await Promise.all(take(true).map((rec) => save(rec)));
  assert.deepEqual([live.filter((r) => r.status === 'saved').length, live.filter((r) => r.code === 'NOT_ENOUGH').length], [5, 3]);
  assert.deepEqual([await stock(a), await stock(b)], [0, 0]);

  const back = received([{ product_id: a, quantity: 10, lot: 'L1', expiry: day(30) }, { product_id: b, quantity: 10, lot: 'M1', expiry: day(30) }]);
  assert.equal((await save(back)).status, 'saved');
  const late = await Promise.all([...take(false).map((rec) => save(rec)), save(received([{ product_id: a, quantity: 6, lot: 'L3', expiry: day(50) }], later))]);
  assert.ok(late.every((r) => ['saved', 'review'].includes(r.status)));
  // Everything asked for is either taken or written down as short.
  const { taken, short } = await one(`SELECT sum(i.quantity)::int AS taken, sum(i.short_quantity)::int AS short FROM invex.order_items i
      JOIN invex.orders o ON o.id = i.order_id WHERE i.product_id = $1 AND o.order_type = 'OUT'`, [a]);
  assert.equal(taken + short, 10 + 16);
  assert.equal(await stock(a), 26 - taken);
});

test('records are handled in the order sent, and a bad one does not stop the rest', async () => {
  const id = await product([]);
  const { status, body } = await send(staff, [
    received([{ product_id: id, quantity: 5, lot: 'N1', expiry: day(90) }], later),
    { id: randomUUID(), kind: 'no_such_kind', live: false },
    used([{ product_id: id, quantity: 2, lot: 'n1' }], later),
    null,
    used([{ product_id: id, quantity: 3 }], later),
  ]);
  assert.equal(status, 200);
  assert.ok(Date.parse(body.server_time));
  assert.deepEqual(body.results.map((r) => r.status), ['saved', 'held', 'saved', 'held', 'saved']);
  assert.deepEqual(await lots(id), { N1: 0 });
});

test('an error nobody expected holds a later record and never saves half of it; a live one stays on the device', async (ctx) => {
  const records = require('../../backend/services/records');
  const logged = ctx.mock.method(console, 'error', () => {});
  const id = await product([['L1', day(30), 9]]);
  records.register('broken', { capability: 'stock.move', fields: { note: (value) => value }, validate: (data) => data, apply: async (client) => {
    await client.query('UPDATE invex.product_stock SET quantity = 0 WHERE product_id = $1', [id]);
    throw new Error('SECRET contents');
  } });
  const rec = record('broken', { note: 'SECRET contents' }, later);
  const { body } = await send(staff, [rec, used([{ product_id: id, quantity: 1 }], later)]);
  assert.deepEqual(body.results.map((r) => [r.status, r.code]), [['held', 'UNKNOWN_ERROR'], ['saved', undefined]]);
  assert.equal(await stock(id), 8);
  const [review] = await reviewsOf(rec.id);
  assert.deepEqual([review.kind, review.reason, review.details.record.data], ['held', 'unknown_error', rec.data]);

  const live = await send(staff, [record('broken', {})]);
  assert.equal(live.status, 503);
  assert.ok(logged.mock.callCount() > 0);
  assert.ok(!JSON.stringify(logged.mock.calls.map((c) => c.arguments.map(String))).includes('SECRET'));
  assert.ok(!live.text.includes('SECRET'));
});

test('a database that is too busy, or a cancelled query, is not a reason to hold a record: the device sends it again', async (ctx) => {
  const records = require('../../backend/services/records');
  ctx.mock.method(console, 'error', () => {});
  const id = await product([['L1', day(30), 5]]);
  let failure;
  records.register('busy', { capability: 'stock.move', validate: (data) => data, apply: async () => {
    if (failure) throw Object.assign(new Error('no'), failure);
    return { result: { kind: 'busy', id: null, items: [] }, reviews: [] };
  } });
  for (const code of ['40P01', '40001', '55P03', '57014']) {
    failure = { code };
    const [rec, next] = [record('busy', {}, later), used([{ product_id: id, quantity: 1 }], later)];
    const { status, body } = await send(staff, [rec, next]);
    assert.equal(status, 200, code);
    assert.deepEqual(body.results.map((r) => [r.id, r.status, r.code]), [[rec.id, 'refused', 'TRY_LATER'], [next.id, 'saved', undefined]], code);
    assert.deepEqual(await reviewsOf(rec.id), []);
    failure = undefined;
    assert.equal((await save(rec)).status, 'saved');
  }
  // The database is not there: that is not about one record.
  for (const gone of [{ code: '57P01' }, { code: '08006' }, { code: '53300' }, { code: 'ECONNRESET' }, { code: '25P03', severity: 'FATAL' }, { message: 'Connection terminated unexpectedly' }]) {
    failure = gone;
    const rec = record('busy', {}, later);
    const r = await send(staff, [rec]);
    assert.deepEqual([r.status, r.body.code], [503, 'TRY_AGAIN'], JSON.stringify(gone));
    assert.deepEqual(await reviewsOf(rec.id), []);
  }
});

test('a record the server can neither save nor hold is to be sent again later, and does not stop the ones after it', async (ctx) => {
  const reviewModel = require('../../backend/models/reviewModel');
  ctx.mock.method(console, 'error', () => {});
  const id = await product([['L1', day(30), 5]]);
  const insert = ctx.mock.method(reviewModel, 'insert', async () => { throw new TypeError('no'); });
  const [bad, good] = [used([{ product_id: id, quantity: 0 }], later), used([{ product_id: id, quantity: 1 }], later)];
  const { status, body } = await send(staff, [bad, good]);
  assert.equal(status, 200);
  assert.deepEqual(body.results.map((r) => [r.id, r.status, r.code]), [[bad.id, 'refused', 'TRY_LATER'], [good.id, 'saved', undefined]]);
  assert.match(body.results[0].message, /sent again/);
  insert.mock.restore();
  assert.equal((await save(bad)).status, 'held');
  assert.equal(await stock(id), 4);
});

// ---- who, where, what ----

test('the person, their role and their site come from the session, not from the record', async () => {
  const id = await product([['L1', day(30), 5]]);
  await setStock(t.db, id, ids.storeB, 0);
  const forged = { user_id: ids.admin, role: 'admin', user: { id: ids.admin, role: 'admin' }, capabilities: ['reviews.decide'], approver: ids.admin };
  const rec = { ...used([{ product_id: id, quantity: 1, unit_price: 0, on_hand: 99 }], forged), order_id: 1 };
  await save(rec);
  const order = await one('SELECT user_id FROM invex.orders ORDER BY id DESC LIMIT 1');
  assert.equal(order.user_id, staffId);
  assert.equal((await one('SELECT unit_price FROM invex.order_items ORDER BY id DESC LIMIT 1')).unit_price, '12.50');

  await refused(used([{ product_id: id, quantity: 1 }], { location_id: ids.storeB, ...forged }), 'LOCATION_FORBIDDEN');
  const other = await save(used([{ product_id: id, quantity: 1 }], { location_id: ids.storeB, ...forged, ...later }));
  assert.deepEqual([other.status, other.code, other.reviews], ['held', 'LOCATION_FORBIDDEN', ['held']]);
  const [review] = await reviewsOf(other.id);
  assert.deepEqual([review.kind, review.status, review.user_id, review.location_id, review.reason], ['held', 'waiting', staffId, ids.storeB, 'location_forbidden']);
  assert.equal(await stock(id), 4);

  // Damaged pieces are not approved because the record says so.
  const damaged = await save(record('stock_out', { reason: 'damaged', items: [{ product_id: id, quantity: 1 }], approve: true }, forged));
  assert.deepEqual([damaged.status, damaged.reviews], ['review', ['write_off']]);
  assert.equal(await stock(id), 4);
});

test('an admin saves at any site that exists; someone who moves no stock saves nothing', async () => {
  const id = await product([['L1', day(30), 5]], { site: ids.storeB });
  assert.equal((await save(used([{ product_id: id, quantity: 1 }], { location_id: ids.storeB }), admin)).status, 'saved');
  assert.equal(await stock(id, ids.storeB), 4);
  for (const location_id of [undefined, null, 'x', '', [ids.storeB], 1.5]) {
    await refused(used([{ product_id: id, quantity: 1 }], { location_id }), 'INVALID_SITE', admin);
  }
  await refused(used([{ product_id: id, quantity: 1 }], { location_id: 999999 }), 'INVALID_SITE', admin);
  await refused(used([{ product_id: id, quantity: 1 }], { location_id: ids.storeB }), 'NOT_ALLOWED', boss);
  const held = await save(used([{ product_id: id, quantity: 1 }], { location_id: ids.storeB, ...later }), boss);
  assert.deepEqual([held.status, held.code], ['held', 'NOT_ALLOWED']);
});

test('staff without a site any more: what they made is held, not lost', async () => {
  const id = await product([['L1', day(30), 5]]);
  const lost = await signIn(t.db, await addUser(t.db, 'moved', 'staff'));
  const r = await save(used([{ product_id: id, quantity: 1 }], later), lost);
  assert.deepEqual([r.status, r.code], ['held', 'LOCATION_FORBIDDEN']);
  assert.equal(await stock(id), 5);
});

test('contents that make no sense: refused live, held whole when made earlier', async () => {
  const id = await product([['L1', day(30), 500]]);
  const item = (extra) => ({ product_id: id, quantity: 1, ...extra });
  const wrong = [
    ...[0, -1, 1.5, 100001, 1e308, '3', null, undefined, true, [1], {}, NaN].map((quantity) => ({ reason: 'used', items: [item({ quantity })] })),
    ...[undefined, null, 0, -4, 'abc', '1 OR 1=1', {}, 99999999999].map((product_id) => ({ reason: 'used', items: [item({ product_id })] })),
    ...['L'.repeat(51), 7, {}, ['L1']].map((lot) => ({ reason: 'used', items: [item({ lot })] })),
    ...['x', -1, {}].map((batch_id) => ({ reason: 'used', items: [item({ batch_id })] })),
    ...[undefined, 'lost', 'USED', {}, 'constructor', '__proto__'].map((reason) => ({ reason, items: [item()] })),
    ...[undefined, null, [], {}, 'x', [null], [5], [[]], Array.from({ length: 101 }, () => item())].map((items) => ({ reason: 'used', items })),
    { reason: 'used', items: [item()], note: 'x'.repeat(501) }, { reason: 'used', items: [item()], note: { a: 1 } },
    null, undefined, 'text', 5, [],
  ];
  for (const data of wrong) {
    const live = await save(record('stock_out', data));
    assert.deepEqual([live.status, live.code], ['refused', 'INVALID_RECORD'], JSON.stringify(data)?.slice(0, 80));
    const rec = record('stock_out', data, later);
    const held = await save(rec);
    assert.deepEqual([held.status, held.code], ['held', 'INVALID_RECORD']);
    const { data: sent, ...envelope } = JSON.parse(JSON.stringify(rec));
    const { data: held_, ...around } = (await reviewsOf(rec.id))[0].details.record;
    assert.deepEqual(around, envelope);
    // Of the data what has the right type; what is too long stays too long.
    for (const [key, value] of Object.entries(held_ ?? {})) if (key !== 'items') assert.ok(value === null || value === sent[key], key);
    for (const [i, kept] of (held_?.items ?? []).entries()) assert.deepEqual(kept, Object.fromEntries(Object.entries(kept).map(([key]) => [key, sent.items[i][key]])));
    if (Array.isArray(sent?.items)) assert.equal(held_.items.length, sent.items.length);
  }
  assert.equal(await stock(id), 500);
  const at = await save(used([item(), item({ quantity: 0 })]));
  assert.equal(at.item, 1);
  await refused(used([item()], {}, { reason: 'other' }), 'NOTE_REQUIRED');
  await refused(used([item()], {}, { reason: 'other', note: '  ' }), 'NOTE_REQUIRED');
});

test('hostile records are held or refused, never an error, and never block the ones after them', async () => {
  const id = await product([['L1', day(30), 5]]);
  let deep = '1';
  for (let i = 0; i < 20000; i += 1) deep = `[${deep}]`;
  const uuid = randomUUID;
  const texts = [
    `{"id":"${uuid()}","kind":"__proto__","live":false}`, `{"id":"${uuid()}","kind":"constructor","live":false}`,
    `{"id":"${uuid()}","kind":{"a":1},"live":false}`, `{"id":"${uuid()}","kind":"stock_out","live":"true","data":{"__proto__":{"reason":"used"}}}`,
    `{"id":"${uuid()}","kind":"stock_out","live":false,"location_id":${ids.storeA},"data":{"reason":"used","note":"a\\u0000b\\ud800","items":[{"product_id":${id},"quantity":1e999}]}}`,
    `{"id":"${uuid()}","kind":"stock_out","live":false,"data":${deep}}`,
    `{"id":"short","kind":"stock_out","live":false}`, `{"id":{"$ne":1},"live":false}`, `{"id":"${'x'.repeat(5000)}","live":false}`, `{"id":7,"live":false}`,
    '"text"', '7', '[]', 'null', '{}',
  ];
  const good = used([{ product_id: id, quantity: 1 }], later);
  const raw = `{"device_time":"${new Date().toISOString()}","waiting":0,"records":[${texts.join(',')},${JSON.stringify(good)}]}`;
  const first = await t.raw(staff, '/sync', raw);
  assert.equal(first.status, 200, first.text.slice(0, 300));
  assert.deepEqual(first.body.results.map((r) => r.status), [...texts.map(() => 'held'), 'saved']);
  assert.equal(await stock(id), 4);
  // The same again adds nothing.
  const count = async () => (await one('SELECT count(*)::int AS n FROM invex.stock_reviews')).n;
  const before = await count();
  assert.deepEqual((await t.raw(staff, '/sync', raw)).body.results.map((r) => r.duplicate), [...texts, good].map(() => true));
  assert.equal(await count(), before);
});

test('a request that is not a list of at most 50 records and 500 KB is refused whole', async () => {
  for (const records of [undefined, null, {}, 'x', 5]) {
    const r = await send(staff, records);
    assert.deepEqual([r.status, r.body.code], [400, 'INVALID_REQUEST']);
  }
  assert.equal((await t.raw(staff, '/sync', '[]')).status, 400);
  assert.equal((await t.raw(staff, '/sync', '{"records":')).status, 400);
  const many = await send(staff, Array.from({ length: 51 }, () => used([], later)));
  assert.deepEqual([many.status, many.body.code], [413, 'TOO_LARGE']);
  const big = await send(staff, [used([], later, { note: 'x'.repeat(520_000) })]);
  assert.deepEqual([big.status, big.body.code], [413, 'TOO_LARGE']);
  assert.equal((await send(staff, [used([], later, { note: 'x'.repeat(300_000) })])).body.results[0].status, 'held');
  assert.deepEqual((await send(staff, [])).body.results, []);
  assert.equal((await send(null, [])).status, 401);
});

test('a deleted product: refused live with the item; made earlier, only that item is held', async () => {
  const [good, gone] = [await product([['L1', day(30), 5]]), await product([['L1', day(30), 5]])];
  await t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [gone]);
  const items = [{ product_id: good, quantity: 1 }, { product_id: gone, quantity: 1 }];
  const r = await refused(used(items), 'PRODUCT_NOT_FOUND');
  assert.deepEqual([r.item, r.product_id], [1, gone]);
  assert.equal(await stock(good), 5); // all or nothing
  const rec = used(items, later);
  assert.deepEqual(await save(rec).then((x) => [x.status, x.reviews]), ['review', ['held']]);
  assert.equal(await stock(good), 4);
  const [review] = await reviewsOf(rec.id);
  assert.deepEqual(review.details.items.map((i) => [i.product_id, i.quantity, Boolean(i.name)]), [[gone, 1, true]]);
  await refused(used([{ product_id: 999999, quantity: 1 }]), 'PRODUCT_NOT_FOUND');
});

// ---- stock out ----

test('not enough: live is refused and says how many are left; later takes what is there and writes down the rest', async () => {
  const id = await product([['L1', day(30), 3]]);
  const r = await refused(used([{ product_id: id, quantity: 5 }]), 'NOT_ENOUGH');
  assert.deepEqual([r.item, r.product_id, r.left], [0, id, 3]);
  assert.match(r.message, /^Only 3 left of ITEM\d+/);

  const rec = used([{ product_id: id, quantity: 5 }], later);
  const saved = await save(rec);
  assert.deepEqual([saved.status, saved.reviews], ['review', ['short']]);
  const [item] = saved.record.items;
  assert.deepEqual([item.quantity, item.short, item.on_hand, item.lots.map((l) => l.quantity)], [5, 2, 0, [3]]);
  const [review] = await reviewsOf(rec.id);
  assert.deepEqual([review.kind, review.product_id, review.quantity, review.order_id, review.details], ['short', id, 2, saved.record.id, { asked: 5, had: 3 }]);

  const none = await save(used([{ product_id: id, quantity: 4 }], later));
  assert.deepEqual([none.reviews, none.record.items[0].short, none.record.items[0].lots], [['short'], 4, []]);
  assert.deepEqual(await rows('SELECT quantity, short_quantity FROM invex.order_items WHERE order_id = $1', [none.record.id]), [{ quantity: 0, short_quantity: 4 }]);
  assert.equal(await stock(id), 0);
});

test('expired lots: never taken by themselves; live refuses them, later takes them and asks an admin to look', async () => {
  const id = await product([['OLD', day(-1), 4], ['TODAY', day(0), 2], ['NEW', day(30), 3]]);
  const named = await refused(used([{ product_id: id, quantity: 1, lot: 'OLD' }]), 'EXPIRED_LOT');
  assert.deepEqual([named.lot, named.expiry], ['OLD', day(-1)]);
  assert.match(named.message, /OLD/);
  assert.equal((await refused(used([{ product_id: id, quantity: 6 }]), 'NOT_ENOUGH')).left, 5);
  assert.deepEqual((await save(used([{ product_id: id, quantity: 5 }]))).record.items[0].lots.map((l) => l.lot), ['TODAY', 'NEW']);
  assert.equal((await refused(used([{ product_id: id, quantity: 1 }]), 'EXPIRED_LOT')).lot, 'OLD');

  const rec = used([{ product_id: id, quantity: 5 }], later);
  const r = await save(rec);
  assert.deepEqual([r.status, r.reviews, r.record.items[0].short], ['review', ['expired_lot', 'short'], 1]);
  const [expired] = await reviewsOf(rec.id);
  assert.deepEqual([expired.quantity, expired.details], [4, { lots: [{ lot: 'OLD', expiry: day(-1), quantity: 4 }] }]);
});

test('a product that does not track expiry is never blocked by an old date: such a lot is only taken last', async () => {
  const id = await product([['OLD', day(-1), 2], ['NEW', day(30), 2]], { tracked: false, loose: 1 });
  assert.deepEqual((await save(used([{ product_id: id, quantity: 4 }]))).record.items[0].lots.map((l) => [l.lot, l.quantity]),
    [['NEW', 2], [null, 1], ['OLD', 1]]);
  const r = await save(used([{ product_id: id, quantity: 1, lot: 'OLD' }], later));
  assert.deepEqual([r.status, r.reviews], ['saved', []]);
  assert.deepEqual([await stock(id), await lots(id)], [0, { OLD: 0, NEW: 0 }]);
});

test('a lot that is expired when the record arrives is always looked at, whatever time the record gives', async () => {
  const id = await product([['L1', day(-1), 5], ['L2', day(30), 5]]);
  const rec = used([{ product_id: id, quantity: 1 }], { ...later, made_at: ago(50 * HOUR) });
  const r = await save(rec);
  // The lot that was good then is still the one it was taken from.
  assert.deepEqual([r.status, r.reviews, r.record.items[0].lots.map((l) => l.lot)], ['review', ['expired_lot', 'clock'], ['L1']]);
  assert.deepEqual((await reviewsOf(rec.id))[0].details, { lots: [{ lot: 'L1', expiry: day(-1), quantity: 1 }] });

  const box = received([{ product_id: id, quantity: 2, lot: 'L3', expiry: day(-1) }], { ...later, made_at: ago(50 * HOUR) });
  assert.deepEqual((await save(box)).reviews, ['expired_lot', 'clock']);
  assert.deepEqual((await save(used([{ product_id: id, quantity: 1, lot: 'L2' }], { ...later, made_at: ago(2 * HOUR) }))).reviews, []);
});

test('the pieces of one record together are at most 100,000', async () => {
  const id = await product([]);
  const some = (extra) => received(Array.from({ length: 3 }, (_, i) => ({ product_id: id, quantity: 40_000, lot: `T${i}`, expiry: day(90) })), extra);
  const r = await refused(some(), 'TOO_MANY_PIECES');
  assert.equal(r.item, 2);
  assert.match(r.message, /100,000/);
  const rec = some(later);
  const late = await save(rec);
  assert.deepEqual([late.reviews, late.left_out.map((l) => l.item), await stock(id)], [['held'], [2], 80_000]);
  assert.equal((await save(received([{ product_id: id, quantity: 100_000, lot: 'T9', expiry: day(90) }]))).status, 'saved');
});

test('a lot chosen by the person: only that lot live; when it is used up, later takes the next ones and says so', async () => {
  const id = await product([['A1', day(10), 5], ['B1', day(20), 3], ['C1', day(30), 4]]);
  const b1 = await lotId(id, 'B1');
  assert.deepEqual((await save(used([{ product_id: id, quantity: 1, batch_id: b1 }]))).record.items[0].lots, [{ lot: 'B1', expiry: day(20), quantity: 1 }]);
  assert.deepEqual((await save(used([{ product_id: id, quantity: 1, lot: ' b1 ' }]))).record.items[0].lots.map((l) => l.lot), ['B1']);
  const few = await refused(used([{ product_id: id, quantity: 2, batch_id: b1 }]), 'NOT_ENOUGH');
  assert.deepEqual([few.left, few.lot], [1, 'B1']);

  const rec = used([{ product_id: id, quantity: 3, lot: 'B1' }], later);
  const r = await save(rec);
  assert.deepEqual([r.reviews, r.record.items[0].lots.map((l) => [l.lot, l.quantity])], [['lot_changed'], [['B1', 1], ['A1', 2]]]);
  const [review] = await reviewsOf(rec.id);
  assert.deepEqual([review.quantity, review.details], [2, { asked_lot: 'B1', lots: [{ lot: 'A1', expiry: day(10), quantity: 2 }] }]);

  await refused(used([{ product_id: id, quantity: 1, batch_id: b1 }]), 'LOT_EMPTY');
  await refused(used([{ product_id: id, quantity: 1, lot: 'NOPE' }]), 'LOT_EMPTY');
  // A lot of another product or another site is not a lot here.
  const other = await product([['Z1', day(10), 5]]);
  const elsewhere = await product([['Y1', day(10), 5]], { site: ids.storeB });
  await refused(used([{ product_id: id, quantity: 1, batch_id: await lotId(other, 'Z1') }]), 'LOT_EMPTY');
  const away = await save(used([{ product_id: elsewhere, quantity: 1, batch_id: await lotId(elsewhere, 'Y1') }], later));
  assert.deepEqual([away.record.items[0].short, await stock(elsewhere, ids.storeB)], [1, 5]);
});

test('the same product and lot twice is added up; a chosen lot goes before the ones Invex picks', async () => {
  const id = await product([['A1', day(10), 4], ['B1', day(20), 4]]);
  const r = await save(used([{ product_id: id, quantity: 4 }, { product_id: id, quantity: 1, lot: 'A1' }, { product_id: id, quantity: 1, lot: 'a1' }]));
  assert.equal(r.status, 'saved', JSON.stringify(r));
  assert.deepEqual(r.record.items.map((i) => [i.quantity, i.lots.map((l) => [l.lot, l.quantity])]), [[4, [['A1', 2], ['B1', 2]]], [2, [['A1', 2]]]]);
  assert.deepEqual(r.record.items.map((i) => i.on_hand), [2, 2]);
  await refused(used([{ product_id: id, quantity: 1, lot: 'B1' }, { product_id: id, quantity: 2, lot: 'B1' }]), 'NOT_ENOUGH');
});

test('pieces that are in no lot count too, and lots never add up to more than the stock', async () => {
  const id = await product([['L1', day(10), 4]], { loose: 6, tracked: false });
  const r = await save(used([{ product_id: id, quantity: 5 }]));
  assert.deepEqual(r.record.items[0].lots, [{ lot: 'L1', expiry: day(10), quantity: 4 }, { lot: null, expiry: null, quantity: 1 }]);
  assert.deepEqual([await stock(id), await lots(id)], [5, { L1: 0 }]);
});

test('lots that hold more than the stock (old data) never give more than the stock', async () => {
  const id = await product([['L1', day(30), 5]], { tracked: false });
  await setStock(t.db, id, ids.storeA, 3);
  assert.equal((await refused(used([{ product_id: id, quantity: 4 }]), 'NOT_ENOUGH')).left, 3);
  const r = await save(used([{ product_id: id, quantity: 5 }], later));
  assert.deepEqual([r.reviews, r.record.items[0].short, await stock(id)], [['short'], 2, 0]);
});

test('undoing a saved stock out puts every piece back in its lot, once', async () => {
  const id = await product([['L1', day(10), 4], ['L2', day(20), 4]]);
  const r = await save(used([{ product_id: id, quantity: 11 }], later));
  assert.equal(await stock(id), 0);
  const undone = await Promise.all([1, 2, 3].map(() => t.call(admin, 'POST', `/records/stock_out/${r.record.id}/undo`, {})));
  assert.deepEqual(undone.map((u) => u.status).sort(), [200, 409, 409]);
  assert.deepEqual([await stock(id), await lots(id)], [8, { L1: 4, L2: 4 }]);
});

// ---- damaged and expired ----

test('damaged pieces stay in stock until an admin agrees, and are not counted twice', async () => {
  const id = await product([['L1', day(10), 3], ['L2', day(20), 3]]);
  const damaged = (quantity, extra, item) => record('stock_out', { reason: 'damaged', note: 'Wet box', items: [{ product_id: id, quantity, ...item }] }, extra);
  const rec = damaged(4);
  const r = await save(rec);
  assert.deepEqual([r.status, r.reviews, r.record.id, r.record.items[0].on_hand], ['review', ['write_off'], null, 6]);
  assert.deepEqual((await reviewsOf(rec.id)).map((v) => [v.kind, v.status, v.quantity, v.reason, v.note, v.batch_id, v.product_id]), [
    ['write_off', 'waiting', 3, 'damaged', 'Wet box', await lotId(id, 'L1'), id], ['write_off', 'waiting', 1, 'damaged', 'Wet box', await lotId(id, 'L2'), id]]);
  assert.equal(await stock(id), 6);

  assert.equal((await refused(damaged(3), 'NOT_ENOUGH')).left, 2);
  assert.deepEqual([(await refused(damaged(3, {}, { lot: 'L2' }), 'NOT_ENOUGH')).left], [2]);
  await refused(damaged(1, {}, { lot: 'L1' }), 'LOT_EMPTY');
  const over = await save(damaged(3, later));
  assert.deepEqual([over.reviews, over.record.items[0].short], [['write_off', 'short'], 1]);
  const both = await Promise.all([1, 2].map(() => save(damaged(1, later))));
  assert.ok(both.every((b) => b.reviews.join() === 'short'));
});

test('two people reporting the same damaged pieces at the same moment: they are written down once', async () => {
  const id = await product([['L1', day(10), 5]]);
  const all = await Promise.all(Array.from({ length: 6 }, () => save(record('stock_out', { reason: 'damaged', items: [{ product_id: id, quantity: 2 }] }))));
  assert.deepEqual([all.filter((r) => r.status === 'review').length, all.filter((r) => r.status === 'refused').length], [2, 4]);
});

test('expired picks the expired lot, and only an expired one', async () => {
  const id = await product([['OLD', day(-5), 2], ['NEW', day(20), 3]]);
  const expired = (quantity, item, extra) => record('stock_out', { reason: 'expired', items: [{ product_id: id, quantity, ...item }] }, extra);
  assert.equal((await refused(expired(1, { lot: 'NEW' }), 'NOT_EXPIRED')).lot, 'NEW');
  assert.equal((await refused(expired(3), 'NOT_ENOUGH')).left, 2);
  assert.deepEqual((await save(expired(2))).record.items[0].lots, [{ lot: 'OLD', expiry: day(-5), quantity: 2 }]);
  const fresh = await product([['NEW', day(20), 3]]);
  await refused(record('stock_out', { reason: 'expired', items: [{ product_id: fresh, quantity: 1 }] }), 'NOT_EXPIRED');
  const said = await save(record('stock_out', { reason: 'expired', items: [{ product_id: fresh, quantity: 1 }] }, later));
  assert.deepEqual(said.reviews, ['write_off']);
});

test('an admin\'s own damaged pieces leave the stock in the same save', async () => {
  const id = await product([['L1', day(10), 3], ['L2', day(20), 3]]);
  const rec = record('stock_out', { reason: 'damaged', items: [{ product_id: id, quantity: 4 }] });
  const r = await save(rec, admin);
  assert.deepEqual([r.status, r.reviews, r.record.items[0].on_hand], ['saved', [], 2]);
  assert.deepEqual([await stock(id), await lots(id)], [2, { L1: 0, L2: 2 }]);
  for (const review of await reviewsOf(rec.id)) {
    assert.deepEqual([review.status, review.decided_by], ['approved', ids.admin]);
    const adjustment = await one('SELECT * FROM invex.stock_adjustments WHERE id = $1', [review.adjustment_id]);
    assert.deepEqual([adjustment.quantity_change, adjustment.batch_id, adjustment.adjustment_type], [review.quantity, review.batch_id, 'DECREASE']);
  }
  await save(rec, admin);
  assert.equal(await stock(id), 2);
});

// ---- stock in ----

test('stock in makes the lot, adds to it the next time, and is one order', async () => {
  const id = await product([]);
  const plain = await product(null);
  const r = await save(received([{ product_id: id, quantity: 5, lot: 'LX1', expiry: day(100) }, { product_id: id, quantity: 2, expiry: day(50) }, { product_id: plain, quantity: 9 }]));
  assert.equal(r.status, 'saved');
  assert.deepEqual(r.record.items.map((i) => [i.product_id, i.quantity, i.short, i.on_hand, i.lots]), [
    [id, 5, 0, 7, [{ lot: 'LX1', expiry: day(100), quantity: 5 }]],
    [id, 2, 0, 7, [{ lot: `EXP ${day(50)}`, expiry: day(50), quantity: 2 }]],
    [plain, 9, 0, 9, [{ lot: null, expiry: null, quantity: 9 }]],
  ]);
  const order = await one('SELECT * FROM invex.orders WHERE id = $1', [r.record.id]);
  assert.deepEqual([order.order_type, order.destination_location_id, order.source_location_id], ['IN', ids.storeA, null]);
  await save(received([{ product_id: id, quantity: 1, lot: 'lx1', expiry: day(100) }, { product_id: id, quantity: 1, lot: 'LX1', expiry: day(100) }]));
  assert.deepEqual(await lots(id), { [`EXP ${day(50)}`]: 2, LX1: 7 });
});

test('stock in checks the date: needed, real, not past, and the same as the lot already has', async () => {
  const id = await product([['LX1', day(100), 5]]);
  const item = (extra) => received([{ product_id: id, quantity: 1, ...extra }]);
  await refused(item(), 'EXPIRY_REQUIRED');
  await refused(item({ lot: 'LX1' }), 'EXPIRY_REQUIRED');
  for (const expiry of ['2027-02-30', '31/01/2027', '1999-01-01', '2100-01-01', 20270131, {}, '2027-1-1', 'tomorrow']) await refused(item({ expiry }), 'INVALID_RECORD');
  await refused(item({ expiry: day(-1) }), 'EXPIRED_LOT');
  assert.equal((await save(item({ lot: 'T', expiry: day(0) }))).status, 'saved');
  const differs = await refused(item({ lot: 'LX1', expiry: day(101) }), 'LOT_DATE_DIFFERS');
  assert.deepEqual([differs.lot, differs.expiry], ['LX1', day(100)]);

  const rec = received([{ product_id: id, quantity: 2, lot: 'LX1', expiry: day(101) }, { product_id: id, quantity: 3, lot: 'GONE', expiry: day(-3) }], later);
  const r = await save(rec);
  assert.deepEqual([r.status, r.reviews], ['review', ['lot_changed', 'expired_lot']]);
  assert.deepEqual((await reviewsOf(rec.id)).map((v) => [v.quantity, v.details]), [
    [2, { asked_lot: 'LX1', saved_lot: `LX1 (${day(101)})`, expiry: day(101), saved_expiry: day(100) }],
    [3, { lots: [{ lot: 'GONE', expiry: day(-3), quantity: 3 }] }]]);
  assert.deepEqual(await lots(id), { GONE: 3, T: 1, LX1: 5, [`LX1 (${day(101)})`]: 2 });
  assert.equal((await save(received([{ product_id: id, quantity: 1 }], later))).code, 'EXPIRY_REQUIRED');

  // The longest lot name still fits with its date.
  const long = 'L'.repeat(50);
  await save(received([{ product_id: id, quantity: 1, lot: long, expiry: day(100) }]));
  assert.equal((await save(received([{ product_id: id, quantity: 1, lot: long, expiry: day(101) }], later))).status, 'review');
});

test('a lot that was deleted comes back with only the new pieces', async () => {
  const id = await product([['LX1', day(100), 5]]);
  await t.db.query('UPDATE invex.product_batches SET is_deleted = TRUE WHERE product_id = $1', [id]);
  await setStock(t.db, id, ids.storeA, 0);
  assert.equal((await save(received([{ product_id: id, quantity: 2, lot: 'LX1', expiry: day(50) }]))).status, 'saved');
  assert.deepEqual(await lots(id), { LX1: 2 });
});

test('a lot without pieces takes the date of what comes in, live and later', async () => {
  const id = await product([['LX1', day(100), 1], ['LX2', day(300), 0]]);
  const right = await save(received([{ product_id: id, quantity: 4, lot: 'lx2', expiry: day(200) }]));
  assert.deepEqual([right.status, right.record.items[0].lots], ['saved', [{ lot: 'LX2', expiry: day(200), quantity: 4 }]]);
  assert.equal((await one(`SELECT expiry_date::text AS d FROM invex.product_batches WHERE product_id = $1 AND batch_no = 'LX2'`, [id])).d, day(200));

  await save(used([{ product_id: id, quantity: 1, lot: 'LX1' }]));
  const r = await save(received([{ product_id: id, quantity: 2, lot: 'LX1', expiry: day(50) }], later));
  assert.deepEqual([r.status, r.record.items[0].lots], ['saved', [{ lot: 'LX1', expiry: day(50), quantity: 2 }]]);
  assert.deepEqual(await lots(id), { LX1: 2, LX2: 4 });

  // Pieces that come in with the same record count too: the second date is another lot.
  await save(used([{ product_id: id, quantity: 2, lot: 'LX1' }]));
  const both = [{ product_id: id, quantity: 1, lot: 'LX1', expiry: day(60) }, { product_id: id, quantity: 1, lot: 'LX1', expiry: day(70) }];
  await refused(received(both), 'LOT_DATE_DIFFERS');
  await save(received(both, later));
  assert.deepEqual(await lots(id), { LX1: 1, [`LX1 (${day(70)})`]: 1, LX2: 4 });
});

test('two deliveries of a new lot at the same moment make one lot', async () => {
  const id = await product([]);
  await Promise.all(Array.from({ length: 6 }, () => save(received([{ product_id: id, quantity: 2, lot: 'LX1', expiry: day(100) }]))));
  assert.deepEqual([await stock(id), await lots(id)], [12, { LX1: 12 }]);
});

// ---- time ----

test('the time a record was made is corrected by the device\'s own clock error', async () => {
  const id = await product([['L1', day(30), 50]]);
  const made = async (made_at, device_time, extra = later) => {
    const rec = used([{ product_id: id, quantity: 1 }], { ...extra, made_at });
    const r = await save(rec, staff, { device_time });
    const order = await one('SELECT made_at, order_date, created_at FROM invex.orders WHERE id = $1', [r.record.id]);
    const review = (await reviewsOf(rec.id)).find((v) => v.kind === 'clock');
    return { hoursAgo: Math.round((Date.now() - order.made_at) / HOUR), reason: review?.reason, review, order };
  };
  const now = () => new Date().toISOString();
  const usual = await made(ago(2 * HOUR), now());
  assert.deepEqual([usual.hoursAgo, usual.reason], [2, undefined]);
  assert.equal(usual.order.order_date.getTime(), usual.order.made_at.getTime());
  assert.ok(Date.now() - usual.order.created_at < 5000);
  const five = await made(ago(HOUR + 5 * 60_000), ago(5 * 60_000));
  assert.deepEqual([five.hoursAgo, five.reason], [1, undefined]);
  const slow = await made(ago(5 * HOUR), ago(3 * HOUR));
  assert.deepEqual([slow.hoursAgo, slow.reason], [2, 'clock_off']);
  assert.deepEqual(Object.keys(slow.review.details).sort(), ['arrived_at', 'device_time', 'made_at']);
  assert.deepEqual(await made(ago(30 * HOUR), now()).then((m) => [m.hoursAgo, m.reason]), [30, 'late']);
  assert.deepEqual(await made(ago(-3 * HOUR), now()).then((m) => [m.hoursAgo, m.reason]), [0, 'future']);
  for (const [a, b] of [['nonsense', now()], [now(), undefined], [undefined, now()], [12345, now()], ['0001-01-01T00:00:00Z', now()], [{ a: 1 }, { b: 1 }]]) {
    assert.deepEqual(await made(a, b).then((m) => [m.hoursAgo, m.reason]), [0, 'unknown'], JSON.stringify([a, b]));
  }
});

test('a record sent the moment it was made has the server\'s time, whatever the device\'s clock says', async () => {
  const id = await product([['L1', day(30), 5]]);
  const rec = used([{ product_id: id, quantity: 1 }], { made_at: ago(400 * HOUR) });
  const r = await save(rec, staff, { device_time: ago(9 * HOUR) });
  assert.deepEqual([r.status, r.reviews], ['saved', []]);
  assert.ok(Date.now() - (await one('SELECT made_at FROM invex.orders WHERE id = $1', [r.record.id])).made_at < 5000);
});

// ---- the snapshot ----

const snapshot = (token, query = '', headers = {}) => t.call(token, 'GET', `/sync/snapshot${query}`, undefined, headers);

test('the snapshot holds the stock of one site and nothing a device should not keep', async () => {
  const id = await product([['OLD', day(-3), 1], ['L2', day(20), 4], ['L3', day(40), 0]]);
  const away = await product([['FAR-LOT', day(20), 7777]], { site: ids.storeB });
  const r = await snapshot(staff);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.body).sort(), ['counts', 'labels', 'products', 'recent', 'restock_orders', 'server_time', 'site', 'sites', 'success', 'transfers']);
  assert.deepEqual(r.body.site, { id: ids.storeA, name: 'Store A' });
  assert.deepEqual(r.body.sites, [{ id: ids.storeA, name: 'Store A' }, { id: ids.storeB, name: 'Store B' }]);
  const mine = r.body.products.find((p) => p.id === id);
  assert.deepEqual(mine, { id, name: `ITEM${n - 1}`, strength: null, form: null, maker: null, is_controlled: false, photo_version: null, barcodes: [],
    sku: `ITEM${n - 1}`, unit_of_measure: 'pcs', track_expiry: true, low_level: 0, fill_level: 0, on_hand: 5,
    lots: [{ id: await lotId(id, 'OLD'), lot: 'OLD', expiry: day(-3), quantity: 1 }, { id: await lotId(id, 'L2'), lot: 'L2', expiry: day(20), quantity: 4 }] });
  assert.deepEqual([r.body.products.find((p) => p.id === away).on_hand, r.body.products.find((p) => p.id === away).lots], [0, []]);
  // Who recorded what lately is the one place for names (entered.test.js).
  const { recent, ...rest } = r.body;
  assert.doesNotMatch(JSON.stringify(rest), /price|supplier|12\.5|7777|FAR-LOT|email|@|ana|manager|notes/i);
  assert.doesNotMatch(JSON.stringify(recent.map((r) => ({ ...r, made_at: null }))), /price|supplier|12\.5|7777|FAR-LOT|email|@|lots|short|note/i);
  const { count } = await one('SELECT count(*)::int FROM invex.active_products');
  assert.equal(r.body.products.length, count);
});

test('the snapshot: staff their own site only, an admin any, and 304 while nothing changed', async () => {
  const other = await snapshot(staff, `?location_id=${ids.storeB}`);
  assert.deepEqual([other.status, other.body.code], [403, 'LOCATION_FORBIDDEN']);
  assert.equal((await snapshot(staff, `?location_id=${ids.storeA}`)).status, 200);
  assert.deepEqual(await snapshot(admin).then((r) => [r.status, r.body.code]), [400, 'INVALID_SITE']);
  assert.deepEqual(await snapshot(admin, '?location_id=999999').then((r) => [r.status, r.body.code]), [404, 'INVALID_SITE']);
  assert.equal((await snapshot(admin, `?location_id=${ids.storeB}`)).body.site.id, ids.storeB);
  assert.equal((await snapshot(boss, `?location_id=${ids.storeB}`)).status, 200);

  const id = await product([['L1', day(20), 4]]);
  const etag = (await snapshot(staff)).headers.get('etag');
  assert.ok(etag);
  for (const headers of [{ 'If-None-Match': etag }, { 'If-None-Match': etag, 'Cache-Control': 'no-cache' }]) {
    const same = await snapshot(staff, '', headers);
    assert.deepEqual([same.status, same.text], [304, '']);
    assert.ok(Math.abs(Date.parse(same.headers.get('date')) - Date.now()) < 5000);
  }
  await save(used([{ product_id: id, quantity: 1 }]));
  assert.equal((await snapshot(staff, '', { 'If-None-Match': etag })).status, 200);
  assert.equal((await snapshot(staff)).headers.get('cache-control'), 'no-store');
});

test('the session remembers when a device last synced and how much it still holds', async () => {
  const token = await signIn(t.db, staffId);
  const session = () => one('SELECT waiting, last_sync_at FROM invex.sessions WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [staffId]);
  assert.deepEqual(await session(), { waiting: null, last_sync_at: null });
  await send(token, [], { waiting: 3 });
  const first = await session();
  assert.equal(first.waiting, 3);
  assert.ok(Date.now() - first.last_sync_at < 5000);
  for (const waiting of [-1, 'x', 1.5, 1e12, null, {}]) await send(token, [], { waiting });
  assert.equal((await session()).waiting, 3);
  await snapshot(token, '?waiting=0');
  assert.equal((await session()).waiting, 0);
  const { body } = await t.call(token, 'GET', '/auth/sessions');
  assert.equal(body.data.find((s) => s.current).waiting, 0);
});

test('refresh says when this browser synced last, so that it notices when its storage was cleared', async () => {
  const { id, headers } = await cookieFor(staffId);
  const refresh = async () => (await t.call(null, 'POST', '/auth/refresh', undefined, headers)).body.last_sync_at;
  assert.equal(await refresh(), null);
  const at = new Date(Date.now() - HOUR);
  await t.db.query('UPDATE invex.sessions SET last_sync_at = $2 WHERE id = $1', [id, at]);
  assert.equal(await refresh(), at.toISOString());
});

// ---- signed out from afar: handing over ----

const cookieFor = async (userId) => {
  const token = randomBytes(32).toString('hex');
  const { id } = await one('INSERT INTO invex.sessions (user_id, token_hash) VALUES ($1, $2) RETURNING id',
    [userId, createHash('sha256').update(token).digest('hex')]);
  return { id, headers: { Cookie: `invex_session=${token}` } };
};
const handover = (headers, records, extra, token = null) => t.call(token, 'POST', '/sync/handover', { device_time: new Date().toISOString(), records, ...extra }, headers);
const cleared = (r) => /^invex_session=;/.test(r.headers.get('set-cookie') || '');

test('refresh says why a session is over, and keeps the cookie of one that was ended', async () => {
  const refresh = (headers) => t.call(null, 'POST', '/auth/refresh', undefined, headers);
  const code = (r) => [r.status, r.body.code, cleared(r)];
  const userId = await addUser(t.db, 'refresher', 'staff', ids.storeA);
  const ended = await cookieFor(userId);
  await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE id = $1', [ended.id]);
  assert.deepEqual(code(await refresh(ended.headers)), [401, 'SESSION_ENDED', false]);
  await t.db.query(`UPDATE invex.sessions SET expires_at = now() - INTERVAL '1 day' WHERE id = $1`, [ended.id]);
  assert.deepEqual(code(await refresh(ended.headers)), [401, 'SESSION_EXPIRED', true]);
  const old = await cookieFor(userId);
  await t.db.query(`UPDATE invex.sessions SET expires_at = now() - INTERVAL '1 day' WHERE id = $1`, [old.id]);
  assert.deepEqual(code(await refresh(old.headers)), [401, 'SESSION_EXPIRED', true]);
  const disabled = await cookieFor(userId);
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [userId]);
  assert.deepEqual(code(await refresh(disabled.headers)), [401, 'SESSION_ENDED', false]);
  for (const headers of [{}, { Cookie: `invex_session=${'0'.repeat(64)}` }]) assert.deepEqual(code(await refresh(headers)), [401, 'NO_SESSION', true]);
});

test('records of an ended session are held for its person, once, and nothing is applied', async () => {
  const id = await product([['L1', day(30), 5]]);
  const s = await cookieFor(staffId);
  const recs = [used([{ product_id: id, quantity: 2 }], later), used([{ product_id: id, quantity: 1 }], { live: true })];
  const open = await handover(s.headers, recs);
  assert.deepEqual([open.status, open.body.code], [409, 'SESSION_OPEN']);

  await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE id = $1', [s.id]);
  const saved = used([{ product_id: id, quantity: 1 }], later); // its answer never reached the device
  await save(saved);
  const first = await handover(s.headers, [...recs, recs[0], saved], { more: true });
  assert.equal(first.status, 200, first.text);
  assert.ok(!cleared(first));
  assert.deepEqual(first.body.results, [
    { id: recs[0].id, status: 'held' }, { id: recs[1].id, status: 'held' },
    { id: recs[0].id, status: 'held', duplicate: true }, { id: saved.id, status: 'saved', duplicate: true }]);
  assert.equal(await stock(id), 4);
  const [review, ...rest] = await reviewsOf(recs[0].id);
  assert.deepEqual([rest.length, review.kind, review.reason, review.user_id, review.location_id, review.details.record.data], [0, 'held', 'session_ended', staffId, ids.storeA, recs[0].data]);
  assert.ok(!review.details.sent_by);
  assert.equal((await one(`SELECT changed_by FROM invex.audit_logs WHERE table_name = 'stock_reviews' AND record_id = $1`, [review.id])).changed_by, staffId);

  const last = await handover(s.headers, []);
  assert.deepEqual([last.status, cleared(last), last.body.results], [200, true, []]);
});

test('handing over ends when the device says it is done', async (ctx) => {
  ctx.mock.method(console, 'error', () => {});
  const ended = async () => {
    const s = await cookieFor(staffId);
    await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE id = $1', [s.id]);
    return s;
  };
  const over = async (s) => {
    const rec = used([], later);
    const r = await handover(s.headers, [rec], { more: true });
    assert.deepEqual([r.status, r.body.code, await reviewsOf(rec.id)], [401, 'SESSION_EXPIRED', []]);
    assert.equal((await t.call(null, 'POST', '/auth/refresh', undefined, s.headers)).body.code, 'SESSION_EXPIRED');
  };
  const s = await ended();
  assert.equal((await handover(s.headers, [used([], later)], { more: true })).status, 200);
  assert.equal((await handover(s.headers, [used([], later)])).status, 200);
  await over(s);

  // Not while the server still has to take one of them.
  const again = await ended();
  const rec = used([], later);
  const insert = ctx.mock.method(require('../../backend/models/reviewModel'), 'insert', async () => { throw new TypeError('no'); });
  const later1 = await handover(again.headers, [rec]);
  assert.deepEqual([later1.status, cleared(later1), later1.body.results], [200, false, [{ id: rec.id, status: 'refused', code: 'TRY_LATER' }]]);
  insert.mock.restore();
  assert.deepEqual((await handover(again.headers, [rec])).body.results, [{ id: rec.id, status: 'held' }]);
  await over(again);

  // And 14 days after the session ended.
  const old = await cookieFor(staffId);
  await t.db.query(`UPDATE invex.sessions SET ended_at = now() - INTERVAL '13 days 23 hours' WHERE id = $1`, [old.id]);
  assert.equal((await handover(old.headers, [], { more: true })).status, 200);
  await t.db.query(`UPDATE invex.sessions SET ended_at = now() - INTERVAL '14 days 1 minute' WHERE id = $1`, [old.id]);
  await over(old);
});

test('one ended session hands over at most 1,000 records; the same one sent again does not count', async () => {
  const s = await cookieFor(staffId);
  await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE id = $1', [s.id]);
  const many = (n) => Array.from({ length: n }, () => ({ id: randomUUID(), kind: 'stock_out', live: false }));
  const held = async () => (await one(`SELECT count(*)::int AS n FROM invex.stock_reviews WHERE reason = 'session_ended'`)).n;
  const before = await held();
  const first = many(200);
  for (let i = 0; i < 3; i += 1) assert.equal((await handover(s.headers, first, { more: true })).status, 200);
  const rest = await Promise.all(Array.from({ length: 8 }, () => handover(s.headers, many(200), { more: true })));
  assert.deepEqual(rest.map((r) => r.status).sort(), [200, 200, 200, 200, 401, 401, 401, 401]);
  assert.ok(rest.filter((r) => r.status === 401).every((r) => r.body.code === 'SESSION_EXPIRED'));
  assert.equal(await held() - before, 1000);
  assert.equal((await handover(s.headers, first, { more: true })).status, 401);
  // The records are not lost: whoever signs in next sends them.
  const left = used([], later);
  assert.deepEqual((await handover({}, [left], { from_user_id: staffId }, staff)).body.results, [{ id: left.id, status: 'held' }]);
});

test('somebody signed in hands over at most 1,000 records of others that no admin has decided yet', async () => {
  const id = await addUser(t.db, 'eager', 'staff', ids.storeA);
  const token = await signIn(t.db, id);
  const many = (records = Array.from({ length: 200 }, () => ({ id: randomUUID(), kind: 'stock_out', live: false }))) => handover({}, records, { from_user_id: staffId }, token);
  const first = Array.from({ length: 200 }, () => ({ id: randomUUID(), kind: 'stock_out', live: false }));
  // One of them has the number under which Invex would hold `late`, should that one's own number be taken. It is not.
  const sha256 = (text) => createHash('sha256').update(text).digest('hex');
  const late = { id: randomUUID(), kind: 'stock_out', live: false };
  first[0].id = sha256(JSON.stringify([{ user_id: staffId, device_id: null }, late.id, sha256(JSON.stringify(['stock_out', null, null, null]))]));
  assert.equal((await many(first)).status, 200);
  for (let i = 1; i < 5; i += 1) assert.equal((await many()).status, 200);
  const r = await many();
  assert.deepEqual([r.status, r.body.code], [429, 'TOO_MANY_HELD']);
  assert.match(r.body.message, /An admin decides them/);
  // What Invex has already may leave the device: the answer to it was lost before.
  const again = await many(first);
  assert.deepEqual([again.status, again.body.results?.every((x) => x.status === 'held' && x.duplicate)], [200, true]);
  // Known is the number with the same contents. Anything else would be held as a new one, so it counts.
  const waiting = async () => (await t.db.query("SELECT count(*)::int AS n FROM invex.stock_reviews WHERE status = 'waiting' AND details->>'sent_by' = $1", [String(id)])).rows[0].n;
  const changed = await many(first.map((x) => ({ ...x, data: { note: 'other contents' } })));
  assert.deepEqual([changed.status, await waiting()], [429, 1000]);
  assert.deepEqual([(await many([late])).status, await waiting()], [429, 1000]);
  // Also one that is held under another number, because its own belongs to something else.
  await t.db.query("UPDATE invex.stock_reviews SET status = 'refused', decided_at = now(), decided_by = $2 WHERE id = (SELECT max(id) FROM invex.stock_reviews WHERE details->>'sent_by' = $1)", [String(id), ids.admin]);
  const other = [{ ...first[1], data: { note: 'other contents' } }];
  assert.deepEqual([(await many(other)).status, await waiting()], [200, 1000]);
  assert.deepEqual([(await many(other)).status, await waiting()], [200, 1000]);
  assert.equal((await t.call(token, 'GET', '/auth/me')).status, 200); // still signed in, and their own records go on
  await t.db.query("UPDATE invex.stock_reviews SET status = 'refused', decided_at = now(), decided_by = $2 WHERE details->>'sent_by' = $1", [String(id), ids.admin]);
  assert.equal((await many()).status, 200);
});

test('a hand-over that failed because the database was away does not count', async (ctx) => {
  const reviewModel = require('../../backend/models/reviewModel');
  ctx.mock.method(console, 'error', () => {});
  const s = await cookieFor(staffId);
  await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE id = $1', [s.id]);
  const records = Array.from({ length: 200 }, () => ({ id: randomUUID(), kind: 'stock_out', live: false }));
  const insert = ctx.mock.method(reviewModel, 'insert', async () => { throw Object.assign(new Error('no'), { code: '57P01' }); });
  for (let i = 0; i < 6; i += 1) assert.equal((await handover(s.headers, records, { more: true })).status, 503);
  insert.mock.restore();
  assert.equal((await handover(s.headers, records)).status, 200);
});

test('handing over needs an ended session: no cookie, a made-up one and an expired one are refused', async () => {
  const expired = await cookieFor(staffId);
  await t.db.query(`UPDATE invex.sessions SET expires_at = now() - INTERVAL '1 day' WHERE id = $1`, [expired.id]);
  for (const [headers, code] of [[{}, 'NO_SESSION'], [{ Cookie: `invex_session=${'0'.repeat(64)}` }, 'NO_SESSION'], [expired.headers, 'SESSION_EXPIRED']]) {
    const r = await handover(headers, [used([], later)]);
    assert.deepEqual([r.status, r.body.code], [401, code]);
  }
  assert.equal((await handover({}, [], { from_user_id: staffId })).status, 401); // that one needs a signed-in person
  const s = await cookieFor(staffId);
  await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE id = $1', [s.id]);
  assert.equal((await handover(s.headers, 'x')).status, 400);
  const many = await handover(s.headers, Array.from({ length: 201 }, () => used([], later)));
  assert.deepEqual([many.status, many.body.code, cleared(many)], [413, 'TOO_LARGE', false]);
  // The cookie of an ended session opens nothing else.
  for (const [method, url] of [['POST', '/sync'], ['GET', '/sync/snapshot'], ['GET', '/reviews']]) {
    assert.equal((await t.call(null, method, url, method === 'POST' ? { records: [] } : undefined, s.headers)).status, 401);
  }
});

test('signing out makes a copy of the cookie worthless, also for handing over', async () => {
  const s = await cookieFor(staffId);
  const out = await t.call(null, 'POST', '/auth/logout', undefined, s.headers);
  assert.deepEqual(out.headers.getSetCookie().map((c) => /Path=([^;]+)/.exec(c)[1]), ['/api', '/api/auth']);
  const r = await handover(s.headers, [used([], later)]);
  assert.deepEqual([r.status, r.body.code], [401, 'SESSION_EXPIRED']);
});

test('records another person left on the device are held for that person, with who sent them', async () => {
  const id = await product([['L1', day(30), 5]]);
  const other = await signIn(t.db, await addUser(t.db, 'ben', 'staff', ids.storeB));
  const rec = used([{ product_id: id, quantity: 2 }], later);
  const done = used([{ product_id: id, quantity: 1 }], later);
  await save(done);
  const r = await handover({}, [rec, done], { from_user_id: staffId }, other);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.results, [{ id: rec.id, status: 'held' }, { id: done.id, status: 'saved', duplicate: true }]);
  const [review] = await reviewsOf(rec.id);
  assert.deepEqual([review.user_id, review.reason, review.details.sent_by_name], [staffId, 'left_on_device', 'ben']);
  assert.equal(await stock(id), 4);
  const { rows: trail } = await t.db.query("SELECT new_data FROM invex.audit_logs WHERE table_name = 'stock_reviews' AND record_id = $1", [review.id]);
  assert.equal(trail.length, 1);
  assert.ok(trail[0].new_data.details.sent_by_name && !('record' in trail[0].new_data.details));
  const applied = await t.call(await signIn(t.db, ids.admin), 'POST', `/reviews/${review.id}/decide`, { action: 'apply' });
  assert.equal(applied.status, 200, applied.text);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const log = await one("SELECT user_id, details::jsonb AS details FROM invex.activity_logs WHERE action = 'CREATE_OUT_ORDER' ORDER BY id DESC LIMIT 1");
  assert.deepEqual([log.user_id, log.details.sent_by, log.details.applied_by], [staffId, 'ben', ids.admin]);
  for (const from_user_id of [999999, 'x', {}, -1]) {
    const bad = await handover({}, [used([], later)], { from_user_id }, other);
    assert.deepEqual([bad.status, bad.body.code], [400, 'INVALID_PERSON']);
  }
});

test('an account Invex does not know: an admin hands its records in, and they keep the name they were made under', async () => {
  const id = await product([['L1', day(30), 9]]);
  const unknown = 900_000 + n;
  const boss = await signIn(t.db, ids.admin);
  const send = (records, token, from_user_id = unknown) => handover({}, records, { from_user_id }, token);
  const rec = used([{ product_id: id, quantity: 2 }, { product_id: unknown, quantity: 1 }], { ...later, made_as: 'Dan' });

  const no = await send([rec], staff);
  assert.deepEqual([no.status, no.body.code], [400, 'INVALID_PERSON']);
  assert.match(no.body.message, /An admin has to sign in on this device/);
  assert.equal((await reviewsOf(rec.id)).length, 0);

  const r = await send([rec], boss);
  assert.deepEqual([r.status, r.body.results], [200, [{ id: rec.id, status: 'held' }]]);
  assert.equal(await stock(id), 9);
  const listed = async () => (await t.call(boss, 'GET', '/reviews?limit=200')).body.data.filter((x) => x.submission_id === rec.id);
  const [review] = await listed();
  assert.deepEqual([review.made_by, review.details.sent_by_name, review.status], ['Dan (not confirmed)', 'manager', 'waiting']);
  // The answer was lost, and another admin signs in: it leaves the device, and is held once.
  const second = await signIn(t.db, await addUser(t.db, `boss${n}`, 'admin'));
  assert.deepEqual((await send([rec], second)).body.results, [{ id: rec.id, status: 'held', duplicate: true }]);
  assert.equal((await reviewsOf(rec.id)).length, 1);
  // It is not one of the admin's own records.
  const own = async () => (await t.call(boss, 'GET', `/reviews?kind=held&status=waiting&limit=200&user_id=${ids.admin}`)).body.data.map((x) => x.submission_id);
  assert.equal((await own()).includes(rec.id), false);
  const all = await t.call(boss, 'POST', '/reviews/refuse-held', { user_id: ids.admin, up_to: review.id, note: 'No' });
  assert.equal(all.status, 200, all.text);
  assert.equal((await listed())[0].status, 'waiting');

  // Applied in part: the record, its rest and the activity log name them as well.
  const applied = await t.call(boss, 'POST', `/reviews/${review.id}/decide`, { action: 'apply' });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(await stock(id), 7);
  assert.deepEqual([...new Set((await listed()).map((x) => x.made_by))], ['Dan (not confirmed)']);
  assert.equal((await listed()).filter((x) => x.kind === 'held' && x.status === 'waiting').length, 1);
  const row = (await t.call(boss, 'GET', '/records?kind=stock_out&limit=200')).body.data.find((x) => x.id === String(applied.body.result.record.id));
  assert.deepEqual([row.by, row.sent_by], ['Dan (not confirmed)', 'manager']);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const log = await one("SELECT details::jsonb AS details FROM invex.activity_logs WHERE action = 'CREATE_OUT_ORDER' ORDER BY id DESC LIMIT 1");
  assert.deepEqual([log.details.made_as, log.details.sent_by], ['Dan', 'manager']);

  // From an app that kept no name yet: its number.
  const old = used([{ product_id: id, quantity: 1 }], later);
  assert.equal((await send([old], boss)).status, 200);
  assert.equal((await one('SELECT details FROM invex.stock_reviews WHERE submission_id = $1', [old.id])).details.made_as, `Account ${unknown}`);
  // A name that is no text, or endless.
  for (const [made_as, expected] of [[{ x: 1 }, `Account ${unknown}`], ['  ', `Account ${unknown}`], ['x'.repeat(5000), 'x'.repeat(100)]]) {
    const odd = used([{ product_id: id, quantity: 1 }], { ...later, made_as });
    assert.equal((await send([odd], boss)).status, 200);
    assert.equal((await one('SELECT details FROM invex.stock_reviews WHERE submission_id = $1', [odd.id])).details.made_as, expected);
  }
  // Whoever Invex knows is named by Invex, whatever the device says.
  const known = used([{ product_id: id, quantity: 1 }], { ...later, made_as: 'Dan' });
  assert.equal((await send([known], boss, staffId)).status, 200);
  const [theirs] = await reviewsOf(known.id);
  assert.deepEqual([theirs.user_id, theirs.details.made_as], [staffId, undefined]);
  // A count is not the admin's own either: far off, it waits, also when the same admin hands it in and applies it.
  const before = await stock(id);
  const counted = record('count', { items: [{ product_id: id, counted: before + 90 }] }, { ...later, made_as: 'Dan' });
  assert.equal((await send([counted], boss)).status, 200);
  const put = await t.call(boss, 'POST', `/reviews/${(await reviewsOf(counted.id))[0].id}/decide`, { action: 'apply' });
  assert.equal(put.status, 200, put.text);
  assert.deepEqual([put.body.result.record.items[0].status, put.body.result.reviews, await stock(id)], ['waiting', ['count_difference'], before]);
  // Nor in a record that somebody sends themselves: they still see what of it waits.
  const mine = used([{ product_id: id, quantity: 500 }], { ...later, made_as: 'Dan' });
  await save(mine);
  const shown = (await t.call(staff, 'GET', '/reviews?limit=200')).body.data.find((x) => x.submission_id === mine.id);
  assert.deepEqual([shown.made_by, shown.details.made_as], ['ana', undefined]);
});

// ---- the records list ----

test('the orders list shows what was recorded, without money', async () => {
  const id = await product([['L1', day(10), 2], ['L2', day(20), 1]]);
  const r = await save(record('stock_out', { reason: 'other', note: 'Training', items: [{ product_id: id, quantity: 5 }] }, { ...later, made_at: ago(2 * HOUR) }));
  const list = await t.call(staff, 'GET', '/orders');
  const row = list.body.data.find((o) => o.id === r.record.id);
  assert.deepEqual([row.order_type, row.reason, row.notes, row.saved_offline, row.source_location_name, row.created_by, row.item_count, row.total_quantity, row.total_short],
    ['OUT', 'other', 'Training', true, 'Store A', 'ana', 1, 3, 2]);
  assert.ok(Date.parse(row.created_at) - Date.parse(row.made_at) > HOUR);
  const items = [{ product_id: id, product_name: `ITEM${n}`, sku: `ITEM${n}`, quantity: 2, short: 0, lot: 'L1', expiry: day(10) },
    { product_id: id, product_name: `ITEM${n}`, sku: `ITEM${n}`, quantity: 1, short: 2, lot: 'L2', expiry: day(20) }];
  assert.deepEqual(row.items, items);
  const detail = await t.call(staff, 'GET', `/orders/${r.record.id}`);
  assert.deepEqual(detail.body.data.items, items);
  for (const { text } of [list, detail]) assert.doesNotMatch(text, /price|amount|supplier/);
  assert.equal((await t.call(admin, 'POST', '/orders', { order_type: 'OUT' })).status, 404);
});

// ---- the app itself ----

const dist = path.join(__dirname, '../../frontend/dist');
test('the page is always checked for a new version; built files with a hash are kept', { skip: !existsSync(dist) && 'the frontend is not built' }, async () => {
  for (const url of ['/', '/stock/out']) assert.equal((await t.page(url)).headers.get('cache-control'), 'no-cache', url);
  const [file] = readdirSync(path.join(dist, 'assets'));
  assert.match((await t.page(`/assets/${file}`)).headers.get('cache-control'), /immutable/, file);
  assert.equal((await t.page('/sw-that-is-not-there.js')).status, 404);
});
