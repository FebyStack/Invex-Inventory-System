// The list of things an admin has to look at: who sees it, who decides, and what a decision does to the stock.
// Run: pnpm test
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');

let t;
let ids;
let staff; // tokens
let admin;
let boss;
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
  boss = await signIn(t.db, ids.user);
});
after(() => t.stop());
afterEach(async () => {
  assert.deepEqual(await rows(`SELECT p.name, s.quantity, COALESCE(sum(b.quantity), 0)::int AS lots
      FROM invex.product_stock s JOIN invex.products p ON p.id = s.product_id AND p.track_expiry
      LEFT JOIN invex.product_batches b ON b.product_id = s.product_id AND b.location_id = s.location_id AND NOT b.is_deleted
     GROUP BY s.location_id, 1, 2 HAVING s.quantity <> COALESCE(sum(b.quantity), 0) OR s.quantity < 0`), []);
});

const product = async (lots, site = ids.storeA) => {
  n += 1;
  const { id } = await one(`INSERT INTO invex.products (name, sku, category_id, unit_price, track_expiry)
      VALUES ($1, $1, (SELECT min(id) FROM invex.categories), 12.5, TRUE) RETURNING id`, [`ITEM${n}`]);
  await setStock(t.db, id, site, lots.reduce((sum, lot) => sum + lot[2], 0));
  for (const [lot, expiry, quantity] of lots) {
    await t.db.query('INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, $5)', [id, site, lot, expiry, quantity]);
  }
  return id;
};
const stock = async (id, site = ids.storeA) => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, site]))?.quantity ?? 0;
const sync = async (data, extra, token = staff) => {
  const rec = { id: randomUUID(), kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: false, data, ...extra };
  const r = await t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: [rec] });
  assert.equal(r.status, 200, r.text);
  return r.body.results[0];
};
const out = (reason, id, quantity, item) => ({ reason, note: reason === 'other' ? 'Lost' : undefined, items: [{ product_id: id, quantity, ...item }] });
const reviewOf = async (result) => (await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id', [result.id])).id;
const list = async (token, query = '') => (await t.call(token, 'GET', `/reviews${query}`)).body;
const decide = (id, action, note, token = admin, headers) => t.call(token, 'POST', `/reviews/${id}/decide`, { action, note }, headers);

test('staff see only what they made; admins and the super admin see every site; the count follows', async () => {
  const id = await product([['L1', day(30), 2]]);
  const away = await product([['L1', day(30), 2]], ids.storeB);
  const other = await signIn(t.db, await addUser(t.db, 'ben', 'staff', ids.storeA));
  const mine = await sync(out('used', id, 5));
  await sync(out('used', id, 1), {}, other);
  await sync(out('used', away, 4), { location_id: ids.storeB }, admin);

  assert.deepEqual((await list(staff)).data.map((r) => r.made_by), ['ana']);
  assert.equal((await t.call(staff, 'GET', '/reviews/count')).body.data.waiting, 1);
  for (const token of [admin, boss]) {
    const all = await list(token);
    assert.deepEqual([all.total, all.data.map((r) => r.made_by)], [3, ['manager', 'ben', 'ana']]);
    assert.equal((await t.call(token, 'GET', '/reviews/count')).body.data.waiting, 3);
    assert.deepEqual((await list(token, `?location_id=${ids.storeB}`)).data.map((r) => r.location_name), ['Store B']);
  }
  assert.equal((await list(admin, '?limit=1&offset=1')).data[0].made_by, 'ben');
  assert.equal((await list(admin, '?kind=held')).total, 0);
  assert.equal((await list(admin, '?status=checked')).total, 0);
  for (const query of ['?limit=x', '?limit=-1', '?offset=1e99', '?status[]=waiting', '?kind[a]=b']) {
    assert.ok((await t.call(admin, 'GET', `/reviews${query}`)).status < 500, query);
  }

  const [row] = (await list(staff)).data;
  const { made_at, created_at, id: reviewId, order_id, reference_no, ...rest } = row;
  assert.ok(Date.parse(made_at) && Date.parse(created_at) && reviewId && /^OUT-/.test(reference_no));
  assert.equal(order_id, mine.record.id);
  assert.deepEqual(rest, { kind: 'short', status: 'waiting', location_id: ids.storeA, location_name: 'Store A', product_id: id,
    product_name: 'ITEM1', sku: 'ITEM1', unit_of_measure: 'pcs', lot: null, expiry: null, label_code: null, quantity: 3, reason: null, note: null,
    adjustment_id: null, transfer_id: null, transfer_status: null, from_location_id: null, from_location_name: null, pack_size: null, submission_id: mine.id, user_id: staffId, made_by: 'ana', device_id: null, device: null, decided_by: null, decided_by_name: null,
    decided_at: null, comes_back: null, count_assumed: false, decision_note: null, details: { asked: 5, had: 2 } });
});

test('only an admin decides, once, and with an action that fits', async () => {
  const id = await product([['L1', day(30), 2]]);
  const review = await reviewOf(await sync(out('used', id, 5)));
  for (const token of [staff, boss]) assert.deepEqual(await decide(review, 'checked', undefined, token).then((r) => [r.status, r.body.code]), [403, 'NOT_ALLOWED']);
  for (const action of ['approve', 'refuse', 'apply', '', undefined, null, 'constructor']) {
    assert.deepEqual(await decide(review, action).then((r) => [r.status, r.body.code]), [400, 'INVALID_ACTION'], String(action));
  }
  for (const bad of [999999, 'x', '1e1']) assert.equal((await decide(bad, 'checked')).status, 404);
  assert.equal((await decide(review, 'checked', 'x'.repeat(501))).status, 400);

  const all = await Promise.all([1, 2, 3].map(() => decide(review, 'checked', ' Counted: 0 ')));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 409, 409]);
  assert.deepEqual(all.filter((r) => r.status === 409).map(({ body }) => [body.code, body.message]), Array(2).fill(['ALREADY_DECIDED', 'You already marked this as checked. Note: Counted: 0']));
  const { data } = all.find((r) => r.status === 200).body;
  assert.deepEqual([data.status, data.decided_by, data.decided_by_name, data.decision_note], ['checked', ids.admin, 'manager', 'Counted: 0']);
  assert.ok(Date.parse(data.decided_at));
  const { changed_by } = await one(`SELECT changed_by FROM invex.audit_logs WHERE table_name = 'stock_reviews' AND record_id = $1 AND action = 'UPDATE'`, [review]);
  assert.equal(changed_by, ids.admin);
});

test('who comes second hears who decided and what, whatever kind it is and whatever they pressed', async () => {
  const second = await signIn(t.db, await addUser(t.db, 'Second Admin', 'admin'));
  const late = async (review, action, note) => {
    const { status, body } = await decide(review, action, note, second);
    assert.deepEqual([status, body.code], [409, 'ALREADY_DECIDED']);
    return body.message;
  };
  const id = await product([['L1', day(30), 20]]);
  const writeOff = async () => reviewOf(await sync(out('damaged', id, 1, { lot: 'L1' })));
  const refused = await writeOff();
  await decide(refused, 'refuse', 'They are fine');
  assert.equal(await late(refused, 'approve'), 'manager already refused this write-off. Reason: They are fine');
  assert.equal(await stock(id), 20);
  const approved = await writeOff();
  await decide(approved, 'approve');
  assert.equal(await late(approved, 'refuse', 'x'), 'manager already approved this write-off.');
  const short = await reviewOf(await sync(out('used', await product([['L1', day(30), 2]]), 5)));
  await decide(short, 'checked');
  assert.equal(await late(short, 'checked'), 'manager already marked this as checked.');

  // Taken back in Records meanwhile.
  const sent = await sync(out('damaged', id, 1, { lot: 'L1' }));
  const gone = await reviewOf(sent);
  assert.equal((await t.call(admin, 'POST', `/records/write_off/${sent.id}/undo`, { reason: 'Typed wrong' })).status, 200);
  assert.equal(await late(gone, 'approve'), 'manager already undid this record. Reason: Typed wrong');
});

test('approving a write-off takes the pieces from that lot, once; refusing leaves them', async () => {
  const id = await product([['L1', day(30), 5], ['L2', day(40), 5]]);
  const damaged = await reviewOf(await sync(out('damaged', id, 2, { lot: 'L2' })));
  const all = await Promise.all([1, 2, 3].map(() => decide(damaged, 'approve')));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(await stock(id), 8);
  assert.equal((await one(`SELECT quantity FROM invex.product_batches WHERE product_id = $1 AND batch_no = 'L2'`, [id])).quantity, 3);
  const { data } = all.find((r) => r.status === 200).body;
  const adjustment = await one('SELECT a.*, r.code FROM invex.stock_adjustments a JOIN invex.reason_codes r ON r.id = a.reason_code_id WHERE a.id = $1', [data.adjustment_id]);
  assert.deepEqual([data.status, adjustment.quantity_change, adjustment.code, adjustment.user_id], ['approved', 2, 'DAMAGED', ids.admin]);

  const second = await reviewOf(await sync(out('damaged', id, 5, { lot: 'L1' })));
  assert.equal((await decide(second, 'refuse', 'They are fine')).body.data.status, 'refused');
  assert.equal(await stock(id), 8);
  assert.equal((await sync(out('damaged', id, 5, { lot: 'L1' }))).record.items[0].short, 0); // free again
});

test('approving pieces that are gone is refused, and the review stays', async () => {
  const id = await product([['L1', day(30), 5]]);
  const review = await reviewOf(await sync(out('damaged', id, 4)));
  await sync(out('used', id, 2));
  const r = await decide(review, 'approve');
  assert.deepEqual([r.status, r.body.code], [409, 'NOT_ENOUGH']);
  assert.equal(await stock(id), 3);
  assert.equal((await list(staff)).data.find((v) => v.id === review).status, 'waiting');
  assert.equal((await decide(review, 'refuse')).status, 200);
});

test('a write-off still works when the reason was taken off the list, or the product was deleted', async () => {
  const id = await product([['L1', day(-3), 5]]);
  const review = await reviewOf(await sync(out('expired', id, 5)));
  await t.db.query(`UPDATE invex.reason_codes SET is_deleted = TRUE WHERE code = 'EXPIRED'`);
  await t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [id]);
  assert.equal((await decide(review, 'approve')).status, 200);
  assert.equal(await stock(id), 0);
});

test('applying a held record: on the admin\'s authority, in the name of the person who made it', async () => {
  const id = await product([['L1', day(30), 5]], ids.storeB);
  const result = await sync(out('used', id, 7), { location_id: ids.storeB });
  assert.deepEqual([result.status, result.code], ['held', 'LOCATION_FORBIDDEN']);
  const review = await reviewOf(result);
  const [row] = (await list(admin, '?kind=held')).data;
  assert.deepEqual([row.id, row.reason, row.location_name, row.details], [review, 'location_forbidden', 'Store B',
    { kind: 'stock_out', reason: 'used', items: [{ product_id: id, name: `ITEM${n}`, quantity: 7, lot: null }], message: 'You can only work at your own site.' }]);
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [staffId]);

  const all = await Promise.all([1, 2, 3].map(() => decide(review, 'apply')));
  await t.db.query('UPDATE invex.users SET disabled_at = NULL WHERE id = $1', [staffId]);
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 409, 409]);
  const { data, result: applied } = all.find((r) => r.status === 200).body;
  assert.deepEqual([data.status, data.order_id, applied.reviews, applied.record.items[0].short], ['approved', applied.record.id, ['short'], 2]);
  assert.equal(await stock(id, ids.storeB), 0);
  const order = await one('SELECT user_id, saved_offline FROM invex.orders WHERE id = $1', [applied.record.id]);
  assert.deepEqual(order, { user_id: staffId, saved_offline: true });
  const short = (await list(admin, '?kind=short')).data[0];
  assert.deepEqual([short.made_by, short.quantity, short.submission_id], ['ana', 2, result.id]);
  const { changed_by } = await one(`SELECT changed_by FROM invex.audit_logs WHERE table_name = 'orders' AND record_id = $1 ORDER BY id LIMIT 1`, [applied.record.id]);
  assert.equal(changed_by, ids.admin); // the one who did it
  // The device asking again still gets its first answer, and nothing moves.
  const again = await t.call(staff, 'POST', '/sync', { device_time: new Date().toISOString(), records: [(await one('SELECT details FROM invex.stock_reviews WHERE id = $1', [review])).details.record] });
  assert.deepEqual([again.body.results[0].status, again.body.results[0].duplicate], ['held', true]);
  assert.equal(await stock(id, ids.storeB), 0);
});

test('applying held damaged pieces writes them off at once: the admin is looking at them', async () => {
  const id = await product([['L1', day(30), 5]], ids.storeB);
  const r = await decide(await reviewOf(await sync(out('damaged', id, 2), { location_id: ids.storeB })), 'apply');
  assert.deepEqual([r.status, r.body.result.reviews], [200, []]);
  assert.equal(await stock(id, ids.storeB), 3);
});

test('a held record that still cannot be applied stays; refusing it needs a reason', async () => {
  const id = await product([['L1', day(30), 5]]);
  const review = await reviewOf(await sync({ items: [{ product_id: 999999, quantity: 1 }] }, { kind: 'stock_in' }));
  const tried = await decide(review, 'apply');
  assert.deepEqual([tried.status, tried.body.code], [409, 'PRODUCT_NOT_FOUND']);

  for (const note of [undefined, '', '   ']) assert.deepEqual(await decide(review, 'refuse', note).then((r) => [r.status, r.body.code]), [400, 'NOTE_REQUIRED']);
  assert.equal((await decide(review, 'refuse', 'Entered twice')).body.data.status, 'refused');
  assert.equal(await stock(id), 5);

  for (const junk of [null, { reason: 'used' }, 'x']) {
    const bad = await decide(await reviewOf(await sync(junk, { kind: 'no_such_kind', location_id: 'x' })), 'apply');
    assert.deepEqual([bad.status, bad.body.code], [400, 'UNKNOWN_KIND']);
  }
});

test('an admin refuses all held records of one person or one device at once, as far as they saw them', async () => {
  const id = await product([['L1', day(30), 5]]);
  const cyId = await addUser(t.db, 'cy', 'staff', ids.storeA);
  const cy = await signIn(t.db, cyId);
  const { id: device } = await one(`INSERT INTO invex.devices (name, location_id, created_by) VALUES ('Desk iPad', $1, $2) RETURNING id`, [ids.storeA, ids.admin]);
  const bad = { kind: 'no_such_kind' };
  const [mine, short] = [await reviewOf(await sync({}, bad)), await reviewOf(await sync(out('used', id, 9), {}, cy))];
  const theirs = [];
  for (let i = 0; i < 3; i += 1) theirs.push(await reviewOf(await sync({}, bad, cy)));
  const devices = (await rows(`INSERT INTO invex.stock_reviews (kind, location_id, device_id) VALUES ('held', $1, $2), ('person', $1, $2) RETURNING id`, [ids.storeA, device])).map((r) => r.id);
  const status = async (...reviews) => (await rows('SELECT status FROM invex.stock_reviews WHERE id = ANY($1) ORDER BY id', [reviews])).map((r) => r.status);
  const refuse = (body, token = admin) => t.call(token, 'POST', '/reviews/refuse-held', body);

  // What the screen asks first: how many, and up to which one.
  const seen = await list(admin, `?status=waiting&kind=held&user_id=${cyId}&limit=1`);
  assert.deepEqual([seen.total, seen.data[0].id], [3, theirs[2]]);
  assert.equal((await list(admin, `?status=waiting&kind=held&device_id=${device}`)).total, 1);
  assert.equal((await list(staff, `?user_id=${cyId}`)).data.some((r) => r.user_id !== staffId), false, 'staff still see only their own');

  for (const [body, code] of [[{ user_id: cyId, up_to: theirs[1] }, 'NOTE_REQUIRED'], [{ user_id: cyId, up_to: theirs[1], note: ' ' }, 'NOTE_REQUIRED'],
    [{ user_id: cyId, up_to: theirs[1], note: 'x'.repeat(501) }, 'INVALID_NOTE'], [{ up_to: theirs[1], note: 'x' }, 'INVALID_REQUEST'],
    [{ user_id: cyId, device_id: device, up_to: 1, note: 'x' }, 'INVALID_REQUEST'], [{ user_id: cyId, note: 'x' }, 'INVALID_REQUEST']]) {
    const r = await refuse(body);
    assert.deepEqual([r.status, r.body.code], [400, code], JSON.stringify(body));
  }
  for (const token of [staff, boss]) assert.equal((await refuse({ user_id: cyId, up_to: theirs[1], note: 'x' }, token)).status, 403);

  const both = await Promise.all([1, 2].map(() => refuse({ user_id: cyId, up_to: theirs[1], note: ' Made up ' })));
  assert.deepEqual(both.map((r) => r.body.data.refused).sort(), [0, 2]);
  assert.deepEqual(await status(...theirs, mine), ['waiting', 'refused', 'refused', 'waiting']);
  assert.deepEqual(await status(short), ['waiting'], 'what is saved already is not refused');
  assert.deepEqual(await one('SELECT decided_by, decision_note, decided_at IS NOT NULL AS at FROM invex.stock_reviews WHERE id = $1', [theirs[0]]), { decided_by: ids.admin, decision_note: 'Made up', at: true });
  assert.equal((await refuse({ device_id: device, up_to: devices[1], note: 'Made up' })).body.data.refused, 1);
  assert.deepEqual(await status(...devices), ['refused', 'waiting']);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.deepEqual((await rows(`SELECT user_id, details::jsonb AS details FROM invex.activity_logs WHERE action = 'REFUSE_HELD' ORDER BY id`)).map((r) => [r.user_id, r.details.refused]), [[ids.admin, 2], [ids.admin, 1]]);
});

test('the reply never holds what the device sent as it was sent', async () => {
  await sync({ items: [{ product_id: 1, quantity: 'SECRET', extra: 'SECRET' }], patient: 'SECRET' });
  assert.doesNotMatch(JSON.stringify(await list(admin)), /SECRET/);
});

test('a decision sent twice with the same key is made once', async () => {
  const id = await product([['L1', day(30), 5]]);
  const review = await reviewOf(await sync(out('damaged', id, 1)));
  const key = { 'Idempotency-Key': randomUUID() };
  assert.equal((await decide(review, 'approve', undefined, admin, key)).status, 200);
  const again = await decide(review, 'approve', undefined, admin, key);
  assert.deepEqual([again.status, again.body.duplicate], [200, true]);
  assert.equal(await stock(id), 4);
});
