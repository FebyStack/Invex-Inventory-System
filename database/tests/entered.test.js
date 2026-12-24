// The same thing entered twice, as two records with their own numbers: by one person who was not sure, or by two on devices without a
// connection. It is looked at before anything is taken from the stock. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, signIn, setStock } = require('./setup');
const { start, noDoubles } = require('./api');

let t;
let ids;
let ana;
let ben;
let admin;
let device; // the app's own check
const one = async (sql, params) => (await t.db.query(sql, params)).rows[0];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const day = (n) => new Date(Date.now() + n * 24 * HOUR).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

before(async () => {
  t = await start();
  noDoubles(true);
  ids = t.ids;
  ana = await signIn(t.db, await addUser(t.db, 'ana', 'staff', ids.storeA));
  ben = await signIn(t.db, await addUser(t.db, 'ben', 'staff', ids.storeA));
  admin = await signIn(t.db, ids.admin);
  device = await import('../../frontend/src/lib/offline/entered.ts');
});
after(() => t.stop());

let n = 0;
const product = async (stock = 20, tracked = false) => {
  n += 1;
  const { id } = await one(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
    VALUES ($1, $1, (SELECT min(id) FROM invex.categories), 1, $2) RETURNING id`, [`THING${n}`, tracked]);
  if (stock) await setStock(t.db, id, ids.storeA, stock);
  return id;
};
const stock = async (id, site = ids.storeA) => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, site]))?.quantity ?? 0;
// `again` as every app of today sends it.
const record = (kind, data, made, extra) => ({ id: randomUUID(), kind, location_id: ids.storeA, made_at: ago(made), live: false, again: [], data, ...extra });
const out = (items, made = 0, extra, reason = 'used') => record('stock_out', { reason, items: items.map(([product_id, quantity, more]) => ({ product_id, quantity, ...more })) }, made, extra);
const into = (items, made = 0, extra) => record('stock_in', { items: items.map(([product_id, quantity, more]) => ({ product_id, quantity, ...more })) }, made, extra);
const sending = (items, made = 0, extra) => record('transfer_send', { to_location_id: ids.storeB, items: items.map(([product_id, quantity]) => ({ product_id, quantity })) }, made, extra);
const live = { live: true };
const send = async (who, ...records) => {
  const r = await t.call(who, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records });
  assert.equal(r.status, 200, r.text);
  return r.body.results;
};
const save = async (who, rec) => (await send(who, rec))[0];
const ordersOf = async (id) => (await t.db.query('SELECT DISTINCT order_id FROM invex.order_items WHERE product_id = $1', [id])).rows.map((r) => `order:${r.order_id}`);
const held = async (rec) => (await t.db.query(`SELECT * FROM invex.stock_reviews WHERE submission_id = $1 AND kind = 'held' ORDER BY id`, [rec.id])).rows;
const decide = (review, action, more) => t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action, ...more });

/** The device asks the same question as the server, about what both know. */
const asksHere = (rec, waiting = [], recent = []) => device.enteredBefore(
  { snapshot: { site: { id: ids.storeA }, products: [], recent }, waiting: waiting.map((r) => ({ record: r })) }, rec.kind, ids.storeA, rec.data, rec.again).length > 0;

// ---- made without a connection, sent later ----

test('one person enters the same twice without a connection: it is taken once, and an admin sees the second one', async () => {
  const id = await product();
  const [first, second] = [out([[id, 3]], 20 * MINUTE), out([[id, 3]], 15 * MINUTE)];
  const results = await send(ana, first, second);
  assert.deepEqual(results.map((r) => [r.status, r.code]), [['saved', undefined], ['held', 'MAYBE_TWICE']]);
  assert.equal(await stock(id), 17);
  const [review] = await held(second);
  assert.equal(review.reason, 'maybe_twice');
  assert.match(review.details.items[0].message, /^ana recorded the same on .+, \d\d:\d\d\. If it is the same one, refuse this\./i);
  // Sent again: the first answer.
  assert.equal((await save(ana, second)).duplicate, true);
  assert.equal((await held(second)).length, 1);

  assert.equal((await decide(review, 'refuse', { note: 'The same' })).status, 200);
  assert.equal(await stock(id), 17);
});

test('two people on two devices take the same: once, whoever is first, also when both send at the same moment', async () => {
  for (let i = 0; i < 8; i += 1) {
    const id = await product();
    const results = await Promise.all([send(ana, out([[id, 2]], 30 * MINUTE)), send(ben, out([[id, 2]], 25 * MINUTE))]);
    assert.deepEqual(results.map(([r]) => r.status).sort(), ['held', 'saved']);
    assert.equal(await stock(id), 18);
  }
});

test('one that arrives late is compared with what somebody recorded after it', async () => {
  const id = await product();
  assert.equal((await save(ben, out([[id, 4]], 5 * MINUTE))).status, 'saved');
  assert.equal((await save(ana, out([[id, 4]], 50 * MINUTE))).status, 'held');
  assert.equal(await stock(id), 16);
});

test('only the items that may be there twice wait, all lines of them', async () => {
  const [a, b] = [await product(0, true), await product()];
  await setStock(t.db, a, ids.storeA, 20);
  await t.db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, 'L1', $3, 10), ($1, $2, 'L2', $4, 10)`,
    [a, ids.storeA, day(50), day(90)]);
  assert.equal((await save(ana, out([[a, 5]], 20 * MINUTE))).status, 'saved');
  // 2 + 3 of the same product, on two lines, and something else.
  const rec = out([[a, 2, { lot: 'L1', expiry: day(50) }], [b, 1], [a, 3, { lot: 'L2', expiry: day(90) }]], 10 * MINUTE);
  const r = await save(ben, rec);
  assert.equal(r.status, 'review');
  assert.deepEqual(r.left_out.map((l) => [l.item, l.code]), [[0, 'MAYBE_TWICE'], [2, 'MAYBE_TWICE']]);
  assert.deepEqual([await stock(a), await stock(b)], [15, 19]);
  const [review] = await held(rec);
  assert.deepEqual(review.details.items.map((i) => i.quantity), [2, 3]);
  // It was another one after all.
  assert.equal((await decide(review, 'apply')).status, 200);
  assert.deepEqual([await stock(a), await stock(b)], [10, 19]);
});

test('stock in and a sending are looked at too, and what waits to be written off', async () => {
  const id = await product();
  assert.deepEqual((await send(ana, into([[id, 10]], 20 * MINUTE), into([[id, 10]], 10 * MINUTE))).map((r) => r.status), ['saved', 'held']);
  assert.equal(await stock(id), 30);
  assert.deepEqual((await send(ana, sending([[id, 6]], 20 * MINUTE), sending([[id, 6]], 10 * MINUTE))).map((r) => r.status), ['saved', 'held']);
  assert.equal(await stock(id), 24);
  assert.deepEqual((await send(ana, out([[id, 2]], 20 * MINUTE, {}, 'damaged'), out([[id, 2]], 10 * MINUTE, {}, 'damaged'))).map((r) => [r.status, r.reviews]),
    [['review', ['write_off']], ['held', ['held']]]);
  // The same pieces once as damaged, once as used.
  assert.equal((await save(ben, out([[id, 2]], 5 * MINUTE))).status, 'held');
  assert.equal(await stock(id), 24);
});

test('a box with a label and loose pieces of the same product: the loose ones come in once', async () => {
  const id = await product(0);
  const labels = await t.call(admin, 'POST', '/labels', { product_id: id, count: 1, pieces: 10 });
  assert.equal(labels.status, 201, labels.text);
  const [{ code }] = [labels.body.data].flat();
  const list = () => [[id, 10, { label_code: code }], [id, 5]];
  const first = into(list(), 5);
  assert.equal((await save(ana, first)).status, 'saved');
  assert.equal(await stock(id), 15);
  const again = into(list());
  assert.equal(asksHere(again, [first]), true);
  await save(ben, again);
  assert.equal(await stock(id), 15);
  assert.equal((await held(again))[0].reason, 'maybe_twice');
});

test('a box that waits for an admin keeps its expiry date: another date is another box', async () => {
  const id = await product(0, true);
  const dated = (expiry, made) => into([[id, 5, { expiry }]], made);
  const first = await save(ana, dated('2031-01-31', 9));
  assert.equal((await save(ben, dated('2031-01-31', 6))).status, 'held');
  await t.db.query('UPDATE invex.orders SET is_deleted = TRUE WHERE id = $1', [first.record.id]); // only the one that waits is left
  assert.equal((await save(ana, dated('2031-01-31', 3))).code, 'MAYBE_TWICE');
  assert.equal((await save(ana, dated('2032-01-31', 2))).status, 'saved');
});

test('what is not the same is saved', async () => {
  const id = await product(100);
  const other = await product(100);
  assert.equal((await save(ana, out([[id, 3]], 90 * MINUTE))).status, 'saved');
  for (const [rec, why] of [
    [out([[id, 4]], 80 * MINUTE), 'another number'],
    [out([[other, 3]], 80 * MINUTE), 'another product'],
    [into([[id, 3]], 80 * MINUTE), 'stock in'],
    [sending([[id, 3]], 80 * MINUTE), 'a sending'],
    [out([[id, 3]], 0), 'more than an hour later'],
  ]) assert.equal((await save(ben, rec)).status, 'saved', why);
});

test('two boxes with their own expiry dates came in; without a date it may be the same box', async () => {
  const id = await product(0, true);
  const box = (expiry, made) => into([[id, 5, { lot: expiry, expiry }]], made);
  assert.deepEqual((await send(ana, box(day(100), 30 * MINUTE), box(day(200), 20 * MINUTE), box(day(100), 10 * MINUTE))).map((r) => r.status), ['saved', 'saved', 'held']);
  assert.equal(await stock(id), 10);
});

test('a whole list again hours later may be the same, one item of it is not', async () => {
  const [a, b] = [await product(), await product()];
  assert.equal((await save(ana, out([[a, 1], [b, 2]], 6 * HOUR))).status, 'saved');
  assert.equal((await save(ben, out([[a, 1]], 2 * HOUR))).status, 'saved');
  assert.equal((await save(ben, out([[a, 1], [b, 2]], 4 * HOUR))).status, 'held');
  assert.equal((await save(ben, out([[a, 1], [b, 2]], 20 * HOUR))).status, 'saved');
  assert.deepEqual([await stock(a), await stock(b)], [17, 16]);
});

test('what was undone or refused is not there any more', async () => {
  const id = await product();
  const { record: { undo } } = await save(ana, out([[id, 3]], 0, live));
  assert.equal((await t.call(ana, 'POST', `/records/${undo.kind}/${undo.id}/undo`, {})).status, 200);
  assert.equal((await save(ana, out([[id, 3]], 0))).status, 'saved');
  assert.equal(await stock(id), 17);

  const damaged = out([[id, 1]], 20 * MINUTE, {}, 'damaged');
  await save(ana, damaged);
  const { id: review } = await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1', [damaged.id]);
  assert.equal((await decide({ id: review }, 'refuse', { note: 'It is fine' })).status, 200);
  assert.equal((await save(ana, out([[id, 1]], 10 * MINUTE))).status, 'saved');
});

test('one that waits for an admin already is known too', async () => {
  const id = await product();
  const [first, second, third] = [30, 20, 10].map((m) => out([[id, 3]], m * MINUTE));
  assert.deepEqual((await send(ana, first, second, third)).map((r) => r.status), ['saved', 'held', 'held']);
  const [two] = await held(second);
  // The admin did not see the third one with this one.
  const r = await decide(two, 'apply');
  assert.deepEqual([r.status, r.body.code, r.body.twice.map((other) => other.id)], [409, 'MAYBE_TWICE', [third.id]]);
  assert.equal(await stock(id), 17);
  const applied = await decide(two, 'apply', { again: r.body.twice.map((other) => other.id) });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(await stock(id), 14);
});

// ---- somebody at the screen is asked ----

test('an admin applies one that waits: what came since waits once more, and then it is applied', async () => {
  const [a, c] = [await product(), await product()];
  await save(ana, out([[a, 3], [c, 4]], 9));
  const both = out([[a, 3], [c, 4]], 6);
  assert.equal((await save(ben, both)).status, 'held');
  const newer = await save(ana, out([[c, 4]], 3, { again: [both.id, ...(await ordersOf(c))] }));
  assert.equal(newer.status, 'saved', JSON.stringify(newer));

  // Of several items only that one waits.
  assert.equal((await decide((await held(both))[0], 'apply')).status, 200);
  assert.deepEqual([await stock(a), await stock(c)], [14, 12]);
  const rest = (await held(both)).find((r) => r.status === 'waiting');
  assert.deepEqual(rest.details.items.map((l) => [l.product_id, l.twice]), [[c, [`order:${newer.record.id}`]]]);
  assert.equal((await decide(rest, 'apply')).status, 200);
  assert.equal(await stock(c), 8);

  // The only item: the admin is told, and applies it once more.
  const single = out([[c, 2]], 2);
  const known = await save(ana, out([[c, 2]], 4));
  assert.deepEqual([known.status, (await save(ben, single)).status], ['saved', 'held']);
  const later = await save(ana, out([[c, 2]], 1, { again: [single.id, ...(await ordersOf(c))] }));
  assert.equal(later.status, 'saved', JSON.stringify(later));
  const [review] = await held(single);
  const no = await decide(review, 'apply');
  assert.deepEqual([no.status, no.body.code, await stock(c)], [409, 'MAYBE_TWICE', 4]);
  assert.equal((await decide(review, 'apply', { again: no.body.twice.map((r) => r.id) })).status, 200);
  assert.equal(await stock(c), 2);
});

test('with a connection it is refused with what is there already, and saved when it is another one', async () => {
  const id = await product();
  assert.equal((await save(ana, out([[id, 3]], 5 * MINUTE))).status, 'saved');
  const rec = out([[id, 3]], 0, live);
  const r = await save(ben, rec);
  assert.deepEqual([r.status, r.code, r.twice.length, r.twice[0].by.toLowerCase(), r.twice[0].lines], ['refused', 'MAYBE_TWICE', 1, 'ana', [0]]);
  assert.deepEqual(r.twice[0].items.map((i) => [i.product_id, i.name, i.quantity]), [[id, `THING${n}`, 3]]);
  assert.equal(await stock(id), 17);
  assert.deepEqual(await held(rec), []);
  assert.equal((await save(ben, { ...rec, again: [r.twice[0].id] })).status, 'saved');
  assert.equal(await stock(id), 14);
  // That was said about one of them.
  assert.equal((await save(ben, out([[id, 3]], 0, { ...live, again: [r.twice[0].id] }))).code, 'MAYBE_TWICE');
});

test('without a connection somebody said that it is another one: nobody is asked again', async () => {
  const id = await product();
  const first = out([[id, 3]], 20 * MINUTE);
  const second = out([[id, 3]], 10 * MINUTE, { again: [first.id] }); // the device knows it by its own number
  assert.deepEqual((await send(ana, first, second)).map((r) => r.status), ['saved', 'saved']);
  assert.equal(await stock(id), 14);
  // Also when the first one is not in the stock yet.
  const [a, b] = [out([[id, 2]], 20 * MINUTE, {}, 'damaged')].flatMap((rec) => [rec, out([[id, 2]], 10 * MINUTE, { again: [rec.id] }, 'damaged')]);
  assert.deepEqual((await send(ana, a, b)).map((r) => r.reviews), [['write_off'], ['write_off']]);
});

test('an app from before this cannot ask, so what it sends with a connection is saved; what it sends later waits', async () => {
  const id = await product();
  const old = (made, extra) => { return out([[id, 1]], made, { again: undefined, ...extra }); };
  assert.equal((await save(ana, old(0, live))).status, 'saved');
  assert.equal((await save(ana, old(0, live))).status, 'saved');
  assert.equal((await save(ana, old(10 * MINUTE))).status, 'held');
  assert.equal(await stock(id), 18);
});

test('odd values for what somebody saw change nothing', async () => {
  const id = await product();
  assert.equal((await save(ana, out([[id, 3]], 5 * MINUTE))).status, 'saved');
  for (const again of [null, 'x', {}, [null, 1, {}, ['a']], ['order:1; DROP', 'x'.repeat(5000)]]) {
    assert.equal((await save(ana, out([[id, 3]], MINUTE, { again }))).status, 'held');
  }
  assert.equal(await stock(id), 17);
});

test('what others are told is what somebody said, not how many there were', async () => {
  const id = await product(0, true);
  await setStock(t.db, id, ids.storeA, 7);
  await t.db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, 'L1', $3, 4), ($1, $2, 'L2', $4, 3)`,
    [id, ids.storeA, day(50), day(90)]);
  await save(ana, out([[id, 5]], 30 * MINUTE));
  await save(ana, sending([[id, 9]], 25 * MINUTE)); // 2 were left
  await save(ana, out([[id, 8]], 20 * MINUTE)); // none
  const { recent } = (await t.call(ben, 'GET', '/sync/snapshot')).body;
  assert.deepEqual(recent.flatMap((r) => r.items.filter((i) => i.product_id === id)),
    [8, 9, 5].map((quantity) => ({ product_id: id, name: `THING${n}`, quantity, label_code: [], expiry: [] })));
  assert.equal((await save(ben, sending([[id, 9]], 15 * MINUTE))).status, 'held');
});

test('nothing of another site is compared or told', async () => {
  const id = await product();
  await setStock(t.db, id, ids.storeB, 20);
  const cara = await signIn(t.db, await addUser(t.db, 'cara', 'staff', ids.storeB));
  assert.equal((await save(ana, out([[id, 3]], 5 * MINUTE))).status, 'saved');
  assert.equal((await save(cara, out([[id, 3]], MINUTE, { location_id: ids.storeB }))).status, 'saved');
  const names = async (who) => (await t.call(who, 'GET', '/sync/snapshot')).body.recent.map((r) => r.by.toLowerCase());
  assert.ok(!(await names(cara)).includes('ana'));
  assert.ok(!(await names(ana)).includes('cara'));
});

test('a long list of answers in a record does not push out what the admin says', async () => {
  const id = await product();
  const junk = Array.from({ length: 600 }, () => randomUUID());
  await save(ana, out([[id, 3]], 20 * MINUTE));
  const second = out([[id, 3]], 15 * MINUTE, { again: junk });
  assert.equal((await save(ben, second)).code, 'MAYBE_TWICE');
  const [review] = await held(second);
  // Recorded since: the review does not name it, so the admin is asked, and answers with more than one record may hold.
  assert.equal((await save(ana, out([[id, 3]], 10 * MINUTE, { again: [...await ordersOf(id), second.id] }))).status, 'saved');
  const asked = await decide(review, 'apply');
  assert.equal(asked.body.code, 'MAYBE_TWICE');
  assert.equal((await decide(review, 'apply', { again: [...junk, ...asked.body.twice.map((r) => r.id)] })).status, 200);
  assert.equal(await stock(id), 11);
  assert.equal(review.details.record.again.length, 100);
});

test('only what can be the id of a record is kept as an answer', async () => {
  const id = await product();
  await save(ana, out([[id, 3]], 20 * MINUTE));
  const real = ['order:1', 'transfer:2', randomUUID(), 'a'.repeat(64)];
  const second = out([[id, 3]], 15 * MINUTE, { again: ['x', 7, null, 'order:', 'order:1 ', ...real] });
  assert.equal((await save(ben, second)).status, 'held');
  assert.deepEqual((await held(second))[0].details.record.again, real);
});

// ---- the device itself ----

test('what somebody may not record at a site says nothing there, and is still compared when an admin applies it', async () => {
  const id = await product();
  const dora = await signIn(t.db, await addUser(t.db, 'dora', 'staff', ids.storeB));
  const forbidden = out([[id, 3]], 5);
  assert.equal((await save(dora, forbidden)).code, 'LOCATION_FORBIDDEN');
  const recent = (await t.call(ana, 'GET', '/sync/snapshot')).body.recent;
  assert.ok(!recent.some((r) => r.id === forbidden.id));
  assert.equal((await save(ana, out([[id, 3]], 2))).status, 'saved');
  const [review] = await held(forbidden);
  assert.equal((await decide(review, 'apply')).body.code, 'MAYBE_TWICE');
  assert.equal(await stock(id), 17);
});

test('the device finds the same as the server, from what waits on it and from what the site recorded', async () => {
  const id = await product();
  const { recent } = (await t.call(ana, 'GET', '/sync/snapshot')).body;
  const mine = out([[id, 3]], 10 * MINUTE);
  assert.equal(asksHere(out([[id, 3]]), [], recent), false);
  assert.equal(asksHere(out([[id, 3]]), [mine], recent), true);
  assert.equal(asksHere(out([[id, 3]], 0, { again: [mine.id] }), [mine], recent), false);
  assert.equal(asksHere(out([[id, 2]]), [mine], recent), false);
  assert.equal((await save(ben, mine)).status, 'saved');
  const now = (await t.call(ana, 'GET', '/sync/snapshot')).body.recent;
  assert.equal(asksHere(out([[id, 3]]), [], now), true);
  const { id: known } = now.find((r) => r.items.some((i) => i.product_id === id));
  assert.equal(asksHere(out([[id, 3]], 0, { again: [known] }), [], now), false);
  assert.equal(asksHere(out([[id, 3]])), false, 'a stock from an older Invex knows nothing');
});

test('both checks give the same answer for many lists', () => {
  const { sameAs } = require('../../backend/services/entered');
  let seed = 7;
  const pick = (values) => { seed = (seed * 1103515245 + 12345) % 2147483648; return values[seed % values.length]; };
  const list = (i) => ({ id: String(i), kind: pick(['stock_in', 'stock_out', 'transfer_send']), to: pick([1, 2]), by: null, made_at: ago(pick([0, 30, 59, 61, 300, 719, 721, 900]) * MINUTE + 1000 * i),
    items: Array.from({ length: pick([1, 2, 3]) }, () => ({ product_id: pick([1, 2]), quantity: pick([1, 2]), label_code: pick([null, null, 'A', 'B']), expiry: pick([null, '2027-01-01', '2027-02-01']) })) });
  let found = 0;
  for (let i = 0; i < 3000; i += 1) {
    const [a, others] = [list(i), [list(1), list(2)]];
    const here = device.sameAs(a, others);
    found += here.length;
    assert.deepEqual(here, sameAs(a, others));
  }
  assert.ok(found > 100);
});
