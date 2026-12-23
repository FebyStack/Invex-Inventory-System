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

  for (const items of ['x', [null], [{ item: 1, expiry: '2027-02-30' }], [{ item: -1, expiry: day(9) }], [{ item: 1 }]]) {
    assert.deepEqual(await decide(held.id, 'apply', { items }).then((x) => [x.status, x.body.code]), [400, 'INVALID_ITEMS'], JSON.stringify(items));
  }

  // One of the two dates: without one the pieces are in a lot that waits for it.
  const first = await decide(held.id, 'apply', { items: [{ item: 1, expiry: day(60) }] });
  assert.deepEqual([first.status, first.body.data.status, first.body.result.reviews], [200, 'approved', []]);
  assert.deepEqual([await stock(a), await stock(c)], [5, 7]);
  const undated = await one('SELECT batch_no, expiry_date, quantity FROM invex.product_batches WHERE product_id = $1', [a]);
  assert.deepEqual(undated, { batch_no: 'No date', expiry_date: null, quantity: 5 });
  assert.equal((await one(`SELECT expiry_date::text AS expiry FROM invex.product_batches WHERE product_id = $1 AND batch_no = 'C1'`, [c])).expiry, day(60));
  const { user_id } = await one('SELECT user_id FROM invex.orders WHERE id = $1', [first.body.result.record.id]);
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
  await assert.rejects(t.db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 1, 1)', [id, never]), /soft-deleted/);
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

test('what is held because it was too much, or came without an id, can still be applied', async () => {
  const id = await product(0);
  const box = (lot) => ({ product_id: id, quantity: 60_000, lot, expiry: day(80) });
  const many = later('stock_in', [box('M1'), box('M2')]);
  assert.deepEqual((await send(many)).left_out.map((l) => l.code), ['TOO_MANY_PIECES']);
  assert.equal((await decide((await reviewsOf(many.id))[0].id, 'apply')).status, 200);
  const { id: _, ...nameless } = later('stock_in', [{ ...box('M3'), quantity: 1 }]);
  assert.deepEqual(await send(nameless).then((r) => [r.status, r.code]), ['held', 'INVALID_ID']);
  const { id: held } = await one(`SELECT id FROM invex.stock_reviews WHERE reason = 'invalid_id'`);
  assert.equal((await decide(held, 'apply')).status, 200);
  assert.equal(await stock(id), 120_001);
});

// ---- a product that has pieces at a site is not deleted

const name = async (id) => (await one('SELECT name FROM invex.products WHERE id = $1', [id])).name;
const isGone = async (id) => (await one('SELECT is_deleted FROM invex.products WHERE id = $1', [id])).is_deleted;
const erase = (id) => t.call(admin, 'DELETE', `/products/${id}`);
const card = async (id) => (await t.call(admin, 'GET', '/reviews?limit=200')).body.data.find((r) => r.id === id);
const undo = (kind, id, token = admin) => t.call(token, 'POST', `/records/${kind}/${id}/undo`, {});

test('stock that came in late brings its deleted product back, and that is said before and after', async () => {
  const [gone, kept] = [await product(0), await product(0)];
  assert.equal((await erase(gone)).status, 200);
  const rec = later('stock_in', [{ product_id: gone, quantity: 4, lot: 'G1', expiry: day(80) }, { product_id: kept, quantity: 1, lot: 'K1', expiry: day(80) }]);
  await send(rec);
  const [held] = await reviewsOf(rec.id);
  assert.deepEqual((await card(held.id)).comes_back, [await name(gone)]);

  const done = await decide(held.id, 'apply');
  assert.equal(done.status, 200, done.text);
  assert.deepEqual([done.body.result.back, done.body.data.details.back, done.body.data.comes_back], [[await name(gone)], [await name(gone)], null]);
  assert.deepEqual([await isGone(gone), await stock(gone)], [false, 4]);
  assert.match((await decide(held.id, 'refuse')).body.message, / already applied this record\.$/);
  assert.equal((await t.call(staff, 'GET', `/products/${gone}`)).status, 200);
  const logged = await one(`SELECT user_id, entity_id, details::jsonb ->> 'name' AS name FROM invex.activity_logs WHERE action = 'RESTORE_PRODUCT' ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(logged, { user_id: ids.admin, entity_id: gone, name: await name(gone) });

  // Undoing it takes the pieces out and leaves the product, which can be deleted again.
  assert.equal((await undo('stock_in', done.body.result.record.id)).status, 200);
  assert.deepEqual([await isGone(gone), await stock(gone)], [false, 0]);
  assert.equal((await erase(gone)).status, 200);
});

test('a late record that leaves no pieces leaves its product deleted', async () => {
  for (const [reason, quantity, back] of [['used', 10, undefined], ['damaged', 10, undefined], ['used', 9, 1], ['damaged', 9, 1]]) {
    const gone = await product(10);
    await remove(gone);
    const rec = later('stock_out', [{ product_id: gone, quantity }], { reason });
    await send(rec);
    const [held] = await reviewsOf(rec.id);
    assert.equal((await card(held.id)).comes_back?.length, back, `${reason} ${quantity}`);
    const done = await decide(held.id, 'apply');
    assert.deepEqual([done.status, done.body.result?.back?.length, await isGone(gone), await stock(gone)], [200, back, !back, 10 - quantity], done.text);
  }
});

test('a deleted product does not come back next to another one of its name, or without its category; the other items are saved', async () => {
  const [a, gone, lost] = [await product(0), await product(0), await product(0)];
  const items = [a, gone, lost].map((product_id) => ({ product_id, quantity: 5, lot: 'X1', expiry: day(80) }));
  const { id: category } = await one(`INSERT INTO invex.categories (name) VALUES ('Old') RETURNING id`);
  await t.db.query('UPDATE invex.products SET category_id = $2 WHERE id = $1', [lost, category]);
  for (const id of [a, gone, lost]) assert.equal((await erase(id)).status, 200);
  assert.equal((await t.call(admin, 'DELETE', `/categories/${category}`)).status, 200);
  const twin = await product(0);
  const own = await name(twin);
  await t.db.query('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, ` ${(await name(gone)).toLowerCase()}`]);

  const rec = later('stock_in', items);
  assert.equal((await send(rec)).status, 'held');
  const [held] = await reviewsOf(rec.id);
  const done = await decide(held.id, 'apply');
  assert.deepEqual([done.status, done.body.result.back, done.body.result.left_out.map((l) => [l.item, l.product_id, l.code])],
    [200, [await name(a)], [[1, gone, 'PRODUCT_NAME_TAKEN'], [2, lost, 'CATEGORY_DELETED']]], done.text);
  assert.match(done.body.result.left_out[0].message, /another product has this name now.*count these pieces/);
  assert.match(done.body.result.left_out[1].message, /category Old.*count its pieces/);
  assert.deepEqual([await stock(a), await stock(gone), await stock(lost), await isGone(gone), await isGone(lost)], [5, 0, 0, true, true]);

  // Once the other one is called something else, it can come back.
  await t.db.query('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, own]);
  const [, rest] = await reviewsOf(rec.id);
  const again = await decide(rest.id, 'apply');
  assert.deepEqual([again.body.result.back, again.body.result.left_out.map((l) => l.code), await stock(gone)], [[await name(gone)], ['CATEGORY_DELETED'], 5]);
});

test('undoing a stock out brings its deleted product back, or is refused when that cannot be', async () => {
  const gone = await product(3);
  const rec = { ...later('stock_out', [{ product_id: gone, quantity: 3 }]), live: true };
  const { record } = await send(rec);
  assert.equal((await erase(gone)).status, 200);
  const twin = await product(0);
  await t.db.query('UPDATE invex.products SET name = $2 WHERE id = $1', [twin, await name(gone)]);
  const no = await undo('stock_out', record.id);
  assert.deepEqual([no.status, no.body.code, await stock(gone), await isGone(gone)], [409, 'PRODUCT_NAME_TAKEN', 0, true]);
  await remove(twin);
  const done = await undo('stock_out', record.id, staff);
  assert.deepEqual([done.status, done.body.data.status, done.body.data.back, await stock(gone), await isGone(gone)], [200, 'undone', [await name(gone)], 3, false], done.text);
});

// ---- what the list of records says about the rest

const line = async (kind, id, token = staff) => (await t.call(token, 'GET', '/records?limit=200')).body.data.find((r) => r.kind === kind && r.id === String(id));

test('the list of records names the items that were not saved, until an admin decided about them', async () => {
  const [a, b, gone] = [await product(10), await product(10), await product(0)];
  assert.equal((await erase(gone)).status, 200);
  const items = [{ product_id: a, quantity: 2 }, { product_id: gone, quantity: 3, lot: 'Z1' }, { product_id: b, quantity: 1 }];
  const missing = [{ name: await name(gone), quantity: 3, lot: 'Z1', label_code: null }];
  for (const reason of ['used', 'damaged']) {
    const rec = later('stock_out', items, { reason });
    const { record: { undo: what } } = await send(rec);
    const row = await line(what.kind, what.id);
    assert.deepEqual([row.not_saved, row.saved_later], [missing, []], reason);
    const held = (await reviewsOf(rec.id)).find((r) => r.kind === 'held');
    assert.equal((await decide(held.id, 'refuse', { note: 'Never there' })).status, 200);
    assert.deepEqual((await line(what.kind, what.id)).not_saved, []);
  }
  const whole = await send(later('stock_out', [{ product_id: a, quantity: 1 }]));
  assert.deepEqual((await line('stock_out', whole.record.id)).not_saved, []);
});

test('undoing a record says what an admin saved of it later: that stays, and has a line of its own', async () => {
  const [a, b, c] = [await product(0), await product(0), await product(0)];
  const box = (product_id, quantity, expiry) => ({ product_id, quantity, lot: 'R1', expiry });
  const rec = later('stock_in', [box(a, 5, day(80)), box(b, 7), box(c, 2)]);
  const { record: first } = await send(rec);
  const [held] = await reviewsOf(rec.id);
  await remove(c);
  const { id: category } = await one(`INSERT INTO invex.categories (name) VALUES ('Older') RETURNING id`);
  await t.db.query('UPDATE invex.products SET category_id = $2, is_deleted = FALSE WHERE id = $1', [c, category]);
  await remove(c);
  await t.db.query('UPDATE invex.categories SET is_deleted = TRUE WHERE id = $1', [category]);
  const { body: { result: second } } = await decide(held.id, 'apply', { items: [{ item: 0, expiry: day(80) }, { item: 1, expiry: day(80) }] });
  assert.equal(second.left_out.length, 1);

  const reference = (await line('stock_in', second.record.id)).reference_no;
  const rest = [{ kind: 'stock_in', id: String(second.record.id), reference_no: reference, items: [{ name: await name(b), quantity: 7 }] }];
  const row = await line('stock_in', first.id);
  assert.deepEqual([row.saved_later, row.not_saved.map((i) => i.name)], [rest, [await name(c)]]);
  assert.deepEqual((await line('stock_in', second.record.id)).saved_later, []);

  const done = await undo('stock_in', first.id, staff);
  assert.deepEqual([done.status, done.body.data.saved_later, await stock(a), await stock(b)], [200, rest, 0, 7], done.text);
  assert.deepEqual((await reviewsOf(rec.id)).map((r) => r.status), ['approved', 'undone']); // what still waited of it
  assert.equal((await undo('stock_in', second.record.id)).status, 200);
  assert.deepEqual([(await line('stock_in', first.id)).saved_later, await stock(b)], [[], 0]);
});
