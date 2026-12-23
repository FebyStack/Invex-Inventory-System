// A record that comes late is saved as far as it can be. Only the items that cannot be saved wait for an admin, in one review
// that names them; the admin saves them later, with what was missing, or refuses them.
// Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout } = require('node:timers/promises');
const { addUser, connect, signIn, setStock } = require('./setup');
const { start } = require('./api');

let t;
let ids;
let staff; // tokens
let admin;
let staffId;
let n = 0;

const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const day = (d) => new Date(Date.now() + d * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

before(async () => {
  t = await start();
  ids = t.ids;
  staffId = await addUser(t.db, 'ana', 'staff', ids.storeA);
  staff = await signIn(t.db, staffId);
  admin = await signIn(t.db, ids.admin);
});
after(() => t.stop());
afterEach(async () => {
  assert.deepEqual(await rows(`SELECT p.name, s.quantity, COALESCE(sum(b.quantity), 0)::int AS lots
      FROM invex.product_stock s JOIN invex.products p ON p.id = s.product_id AND p.track_expiry
      LEFT JOIN invex.product_batches b ON b.product_id = s.product_id AND b.location_id = s.location_id AND NOT b.is_deleted
     GROUP BY s.location_id, 1, 2 HAVING s.quantity <> COALESCE(sum(b.quantity), 0) OR s.quantity < 0`), []);
});

/** A product with `quantity` pieces at Store A in lot L1. */
const product = async (quantity, expiry = day(30)) => {
  n += 1;
  const { id } = await one(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
      VALUES ($1, $1, (SELECT min(id) FROM invex.categories), 12.5, TRUE) RETURNING id`, [`ITEM${n}`]);
  if (quantity) {
    await setStock(t.db, id, ids.storeA, quantity);
    await t.db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, 'L1', $3, $4)`, [id, ids.storeA, expiry, quantity]);
  }
  return id;
};
const remove = (id) => t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [id]);
const stock = async (id) => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, ids.storeA]))?.quantity ?? 0;
const reviewsOf = (recordId) => rows('SELECT * FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id', [recordId]);
const later = (kind, items, data) => ({ id: randomUUID(), kind, location_id: ids.storeA, made_at: new Date().toISOString(), live: false,
  data: { ...(kind === 'stock_out' && { reason: 'used' }), items, ...data } });
const send = async (rec, token = staff) => {
  const r = await t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: [rec] });
  assert.equal(r.status, 200, r.text);
  return r.body.results[0];
};
const decide = (id, action, more) => t.call(admin, 'POST', `/reviews/${id}/decide`, { action, ...more });

test('a late record is saved without the items that cannot be saved; one review names those', async () => {
  const [a, gone, b] = [await product(10), await product(10), await product(10)];
  await remove(gone);
  const rec = later('stock_out', [{ product_id: a, quantity: 2 }, { product_id: gone, quantity: 3 }, { product_id: b, quantity: 0 }, { product_id: b, quantity: 4 }]);
  const r = await send(rec);
  assert.deepEqual([r.status, r.reviews, r.record.items.map((i) => [i.product_id, i.quantity])], ['review', ['held'], [[a, 2], [b, 4]]]);
  assert.deepEqual(r.left_out.map((l) => [l.item, l.product_id, l.code]), [[1, gone, 'PRODUCT_NOT_FOUND'], [2, b, 'INVALID_RECORD']]);
  assert.ok(r.left_out.every((l) => l.message));
  assert.deepEqual([await stock(a), await stock(gone), await stock(b)], [8, 10, 6]);

  const [review, ...rest] = await reviewsOf(rec.id);
  assert.deepEqual([rest.length, review.kind, review.status, review.reason, review.order_id], [0, 'held', 'waiting', 'product_not_found', r.record.id]);
  assert.deepEqual(review.details.items.map((i) => [i.product_id, i.quantity, i.code]), [[gone, 3, 'PRODUCT_NOT_FOUND'], [b, 0, 'INVALID_RECORD']]);
  assert.deepEqual(review.details.record.data.items, [rec.data.items[1], rec.data.items[2]]);

  assert.deepEqual(await send(rec), { ...r, duplicate: true });
  assert.deepEqual([await stock(a), (await reviewsOf(rec.id)).length], [8, 1]);
});

test('a record in which nothing can be saved is held whole, and one sent live is refused whole', async () => {
  const [a, gone] = [await product(10), await product(10)];
  await remove(gone);
  const rec = later('stock_out', [{ product_id: gone, quantity: 1 }, { product_id: gone, quantity: 2, lot: 'L1' }]);
  const r = await send(rec);
  assert.deepEqual([r.status, r.code, r.record], ['held', 'PRODUCT_NOT_FOUND', undefined]);
  const [review] = await reviewsOf(rec.id);
  assert.deepEqual([review.order_id, review.details.record.data.items.length, review.details.items.map((i) => i.code)], [null, 2, ['PRODUCT_NOT_FOUND', 'PRODUCT_NOT_FOUND']]);

  const live = await send({ ...later('stock_out', [{ product_id: a, quantity: 1 }, { product_id: gone, quantity: 1 }]), live: true });
  assert.deepEqual([live.status, live.code, live.item, await stock(a)], ['refused', 'PRODUCT_NOT_FOUND', 1, 10]);
});

test('a delivery without an expiry date: the rest is saved, the admin fills in the date', async () => {
  const [a, b, c] = [await product(0), await product(0), await product(0)];
  const rec = later('stock_in', [{ product_id: a, quantity: 5 }, { product_id: b, quantity: 6, lot: 'B1', expiry: day(90) }, { product_id: c, quantity: 7, lot: 'C1' }]);
  const r = await send(rec);
  assert.deepEqual([r.status, r.left_out.map((l) => [l.item, l.code])], ['review', [[0, 'EXPIRY_REQUIRED'], [2, 'EXPIRY_REQUIRED']]]);
  assert.deepEqual([await stock(a), await stock(b), await stock(c)], [0, 6, 0]);
  const [held] = await reviewsOf(rec.id);

  const none = await decide(held.id, 'apply');
  assert.deepEqual([none.status, none.body.code, none.body.left_out.map((l) => l.item)], [409, 'EXPIRY_REQUIRED', [0, 1]]);
  for (const items of ['x', [null], [{ item: 1, expiry: '2027-02-30' }], [{ item: -1, expiry: day(9) }], [{ item: 1 }]]) {
    assert.deepEqual(await decide(held.id, 'apply', { items }).then((x) => [x.status, x.body.code]), [400, 'INVALID_ITEMS'], JSON.stringify(items));
  }

  // One of the two dates: that one is saved, the other waits in a review of its own.
  const first = await decide(held.id, 'apply', { items: [{ item: 1, expiry: day(60) }] });
  assert.deepEqual([first.status, first.body.data.status, first.body.result.reviews], [200, 'approved', ['held']]);
  assert.deepEqual([await stock(a), await stock(c)], [0, 7]);
  assert.equal((await one(`SELECT expiry_date::text AS expiry FROM invex.product_batches WHERE product_id = $1 AND batch_no = 'C1'`, [c])).expiry, day(60));
  const [, next] = await reviewsOf(rec.id);
  assert.deepEqual([next.status, next.user_id, next.details.items.map((i) => i.product_id)], ['waiting', staffId, [a]]);
  const second = await decide(next.id, 'apply', { items: [{ item: 0, expiry: day(70) }] });
  assert.deepEqual([second.status, second.body.result.reviews, await stock(a)], [200, [], 5]);
  const { user_id } = await one('SELECT user_id FROM invex.orders WHERE id = $1', [second.body.result.record.id]);
  assert.equal(user_id, staffId);
});

test('a date that was sent is never changed by the one who decides', async () => {
  const [a, gone] = [await product(0), await product(0)];
  await remove(gone);
  const rec = later('stock_in', [{ product_id: a, quantity: 1, lot: 'A1', expiry: day(90) }, { product_id: gone, quantity: 1, lot: 'G1', expiry: day(80) }]);
  const r = await send(rec);
  assert.equal(r.left_out[0].product_id, gone);
  const [held] = await reviewsOf(rec.id);
  assert.equal((await decide(held.id, 'apply', { items: [{ item: 0, expiry: day(5) }] })).status, 200);
  assert.equal((await one('SELECT expiry_date::text AS expiry FROM invex.product_batches WHERE product_id = $1', [gone])).expiry, day(80));
});

test('an admin can save pieces of a product that was deleted since: the books show what was really moved', async () => {
  const [a, gone, never] = [await product(10), await product(10), await product(0)];
  await remove(gone);
  await remove(never);
  const rec = later('stock_out', [{ product_id: a, quantity: 1 }, { product_id: gone, quantity: 4 }, { product_id: never, quantity: 2 }]);
  const r = await send(rec);
  assert.deepEqual([await stock(a), await stock(gone)], [9, 10]);
  const [held] = await reviewsOf(rec.id);
  const done = await decide(held.id, 'apply');
  assert.deepEqual([done.status, done.body.result.reviews, done.body.result.record.items.map((i) => [i.product_id, i.quantity, i.short])],
    [200, ['short'], [[gone, 4, 0], [never, 2, 2]]], done.text);
  assert.deepEqual([await stock(gone), await stock(never)], [6, 0]);
  const lines = await rows('SELECT product_id, quantity, short_quantity AS short FROM invex.order_items WHERE order_id = $1 ORDER BY id', [done.body.result.record.id]);
  assert.deepEqual(lines, [{ product_id: gone, quantity: 4, short: 0 }, { product_id: never, quantity: 0, short: 2 }]);
  assert.notEqual(done.body.result.record.id, r.record.id);

  // A line for a deleted product is still refused everywhere else.
  const { id } = await one(`INSERT INTO invex.orders (order_type, source_location_id, user_id) VALUES ('OUT', $1, $2) RETURNING id`, [ids.storeA, ids.admin]);
  await assert.rejects(t.db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 1, 1)', [id, gone]), /soft-deleted/);
});

test('a product that is deleted while a record waits for its stock counts as deleted; an admin can still apply it', async () => {
  const [a, gone] = [await product(10), await product(10)];
  const other = await connect();
  /** Runs `work` while somebody else deletes the product, and lets them finish first. */
  const during = async (work) => {
    await t.db.query('UPDATE invex.products SET is_deleted = FALSE WHERE id = $1', [gone]);
    await other.query('BEGIN');
    await other.query('SELECT 1 FROM invex.product_stock WHERE product_id = $1 FOR UPDATE', [gone]);
    await other.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [gone]);
    const answer = work();
    while (!(await one(`SELECT 1 AS x FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`))) await setTimeout(10);
    await other.query('COMMIT');
    return answer;
  };
  try {
    const items = [{ product_id: a, quantity: 1 }, { product_id: gone, quantity: 2 }];
    const live = await during(() => send({ ...later('stock_out', items), live: true }));
    assert.deepEqual([live.status, live.code, live.item], ['refused', 'PRODUCT_NOT_FOUND', 1]);
    const rec = later('stock_out', items);
    const r = await during(() => send(rec));
    assert.deepEqual([r.status, r.left_out?.map((l) => l.code), await stock(a), await stock(gone)], ['review', ['PRODUCT_NOT_FOUND'], 9, 10]);
    const [held] = await reviewsOf(rec.id);
    assert.equal((await during(() => decide(held.id, 'apply'))).status, 200);
    assert.equal(await stock(gone), 8);
  } finally {
    await other.end();
  }
});

test('undoing a record that was partly saved puts its pieces back, and what was held of it no longer waits', async () => {
  const [a, gone] = [await product(10), await product(10)];
  await remove(gone);
  const items = [{ product_id: a, quantity: 2 }, { product_id: gone, quantity: 3 }];
  for (const reason of ['used', 'damaged']) {
    const rec = later('stock_out', items, { reason });
    const { record } = await send(rec);
    const undone = await t.call(staff, 'POST', `/records/${record.undo.kind}/${record.undo.id}/undo`, {});
    assert.equal(undone.status, 200, undone.text);
    const held = (await reviewsOf(rec.id)).find((v) => v.kind === 'held');
    assert.deepEqual([held.status, await stock(a), await stock(gone)], ['undone', 10, 10]);
    assert.equal((await decide(held.id, 'apply')).body.code, 'ALREADY_DECIDED');
  }

  // Saved by an admin first: that is a record of its own, and undoing one leaves the other.
  const rec = later('stock_out', items);
  const { record } = await send(rec);
  const second = await decide((await reviewsOf(rec.id))[0].id, 'apply');
  assert.deepEqual([await stock(a), await stock(gone)], [8, 7]);
  assert.equal((await t.call(admin, 'POST', `/records/stock_out/${record.id}/undo`, {})).status, 200);
  assert.deepEqual([await stock(a), await stock(gone)], [10, 7]);
  assert.equal((await t.call(admin, 'POST', `/records/stock_out/${second.body.result.record.id}/undo`, {})).status, 200);
  assert.deepEqual([await stock(a), await stock(gone)], [10, 10]);
});

test('the rest of a write-off joins the same write-off, and is undone with it', async () => {
  const [a, gone] = [await product(10), await product(10)];
  await remove(gone);
  const rec = later('stock_out', [{ product_id: a, quantity: 2 }, { product_id: gone, quantity: 3 }], { reason: 'damaged' });
  const { record } = await send(rec);
  const held = (await reviewsOf(rec.id)).find((v) => v.kind === 'held');
  assert.deepEqual((await decide(held.id, 'apply')).body.result.reviews, []);
  assert.deepEqual([await stock(a), await stock(gone)], [10, 7]);
  assert.equal((await t.call(admin, 'POST', `/records/write_off/${record.undo.id}/undo`, {})).status, 200);
  assert.deepEqual([await stock(a), await stock(gone)], [10, 10]);
});
