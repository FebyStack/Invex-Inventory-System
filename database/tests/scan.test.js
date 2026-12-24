// Scanning with the + button: which product a barcode or a photo is, and that a scan leaves nothing behind.
// How a photo is matched to a product is in matching.test.js; the AI is a small server (ai.js), never Groq itself.
// Run: pnpm test
const { test, before, after, afterEach, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');
const { jpeg } = require('./photos');
const { fakeAi, says, saysBox, everyShape, findInDatabase } = require('./ai');
const { shareDevice, setPin } = require('./pins');
const config = require('../../backend/src/config/env');

let t;
let ids;
let ai;
let staff; // tokens
let admin;
let staffId;
const box = {}; // product ids

const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const photo = (options) => jpeg(options).toString('base64');
const byCode = (code, token = staff, more) => t.call(token, 'POST', '/scan/code', { code, location_id: ids.storeA, ...more });
const byPhoto = (token = staff, more) => t.call(token, 'POST', '/scan/photo', { photo: photo(), location_id: ids.storeA, ...more });

const add = async (name, strength, { controlled = false, code, pack = null } = {}) => {
  const { id } = await one(`INSERT INTO invex.products (name, strength, sku, category_id, is_controlled, track_expiry)
      VALUES ($1::varchar, $2::varchar, left($1 || COALESCE($2, ''), 50), (SELECT min(id) FROM invex.categories), $3, FALSE) RETURNING id`, [name, strength, controlled]);
  if (code) await t.db.query('INSERT INTO invex.product_barcodes (product_id, code, pack_size) VALUES ($1, $2, $3)', [id, code, pack]);
  await setStock(t.db, id, ids.storeA, 50);
  return id;
};

before(async () => {
  t = await start();
  ids = t.ids;
  ai = await fakeAi();
  staffId = await addUser(t.db, 'ana', 'staff', ids.storeA);
  staff = await signIn(t.db, staffId);
  admin = await signIn(t.db, ids.admin);
  box.d250 = await add('Dermavex', '250 mg', { code: '04800000000019', pack: 100 });
  box.d500 = await add('Dermavex', '500 mg', { code: '04800000000026' });
  box.controlled = await add('Somnor', '10 mg', { controlled: true, code: '04800000000033' });
});
after(async () => { ai.stop(); await t.stop(); });
beforeEach(async () => {
  ai.seen = [];
  config.groq.photoReadsPerDay = 100;
  await t.db.query('DELETE FROM invex.photo_reads');
});
afterEach(async () => {
  assert.deepEqual(await rows('SELECT 1 FROM invex.product_stock WHERE quantity < 0'), []);
});

// ---- by code

test('a known barcode gives the product as the snapshot has it, the pack, and what the code says about the lot', async () => {
  const r = await byCode('4800000000019');
  assert.equal(r.status, 200, r.text);
  const snapshot = (await t.call(staff, 'GET', '/sync/snapshot')).body.products.find((p) => p.id === box.d250);
  assert.deepEqual(r.body.product, snapshot);
  assert.equal(snapshot.on_hand, 50);
  assert.deepEqual({ ...r.body.barcode, id: 0 }, { id: 0, code: '04800000000019', pack_size: 100 });
  assert.deepEqual(r.body.lot, { lot: null, expiry: null });
  const gs1 = await byCode(']d201048000000000191728033110DV-22');
  assert.deepEqual([gs1.body.product.id, gs1.body.lot], [box.d250, { lot: 'DV-22', expiry: '2028-03-31' }]);
  assert.equal((await byCode('4800000000033')).body.product.id, box.controlled, 'a controlled product is found by its code');
  assert.equal(ai.seen.length, 0);
});

test('an unknown code is a 404 that gives the code back; no code is a 400', async () => {
  const r = await byCode('4800000000040');
  assert.deepEqual([r.status, r.body.code, r.body.barcode], [404, 'UNKNOWN_CODE', '04800000000040']);
  for (const code of [undefined, null, '', '   ', 5, 'x'.repeat(501)]) {
    const none = await byCode(code);
    assert.deepEqual([none.status, none.body.code], [400, 'INVALID_CODE'], String(code).slice(0, 20));
  }
  const gone = await add('Oldname', '1 mg', { code: 'OLD-1' });
  assert.equal((await byCode('OLD-1')).body.product.id, gone);
  await t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [gone]);
  assert.equal((await byCode('OLD-1')).body.code, 'UNKNOWN_CODE');
});

test('a scan stays at the own site, and needs one', async () => {
  assert.deepEqual((await byCode('4800000000019', staff, { location_id: ids.storeB })).body.code, 'LOCATION_FORBIDDEN');
  assert.deepEqual((await byPhoto(staff, { location_id: ids.storeB })).body.code, 'LOCATION_FORBIDDEN');
  assert.equal((await byCode('4800000000019', staff, { location_id: undefined })).status, 200);
  assert.deepEqual((await byCode('4800000000019', admin, { location_id: undefined })).body.code, 'INVALID_SITE');
  assert.deepEqual((await byCode('4800000000019', admin, { location_id: 999999 })).body.code, 'INVALID_SITE');
  assert.equal((await byCode('4800000000019', admin, { location_id: ids.storeB })).body.product.on_hand, 0);
  assert.equal(ai.seen.length, 0);
});

// ---- by photo

test('one photo is sent, and answers with a match, a choice or nothing, never with what else was read', async () => {
  const scan = async (answer) => { ai.answer = saysBox(answer); const r = await byPhoto(); assert.equal(r.status, 200, r.text); return r.body; };
  const read = { lot: 'DV-22', expiry: '2028-03-31' };
  assert.deepEqual(await scan({ name: 'DERMAVEX', strength: '250mg', maker: 'Harbor Pharma', ...read }), { success: true, result: 'match', product_id: box.d250, read });
  assert.equal(ai.seen[0].messages.at(-1).content.filter((p) => p.type === 'image_url').length, 1);
  assert.deepEqual(await scan({ name: 'Dermavex Plus', strength: '500 mg' }), { success: true, result: 'choose', product_ids: [box.d500], read: { lot: null, expiry: null } });
  assert.deepEqual(await scan({ name: 'Dermavex', ...read }), { success: true, result: 'none', reason: 'not_recognised' });
  assert.deepEqual(await scan({ name: 'Dermavex', strength: '25 mg' }), { success: true, result: 'none', reason: 'not_recognised' });
  assert.deepEqual(await scan({ name: 'Somnor', strength: '10 mg' }), { success: true, result: 'none', reason: 'needs_barcode' });
  assert.deepEqual(await scan({ barcode: '4800000000033' }), { success: true, result: 'none', reason: 'needs_barcode' });
  assert.deepEqual(await scan({ name: 'Dermavex', strength: '500 mg', barcode: '4800000000026' }), { success: true, result: 'match', product_id: box.d500, read: { lot: null, expiry: null } });
  assert.deepEqual(await scan({}), { success: true, result: 'none', reason: 'not_recognised' });
  assert.deepEqual((await rows('SELECT DISTINCT purpose, outcome, user_id FROM invex.photo_reads')), [{ purpose: 'scan', outcome: 'ok', user_id: staffId }]);
});

test('when the AI does not help, the answer says what to do instead, at once', async () => {
  for (const [answer, code] of [[says('limit', 429), 'AI_LIMIT'], [says('boom', 500), 'AI_UNAVAILABLE'], [says('{'), 'AI_UNAVAILABLE']]) {
    ai.answer = answer;
    const started = Date.now();
    const r = await byPhoto();
    assert.deepEqual([r.status, r.body.code], [503, code]);
    assert.match(r.body.message, /Scan the barcode or search by name\.$/);
    assert.ok(Date.now() - started < 1000);
  }
  assert.equal(ai.seen.length, 3, 'each photo is sent once');
  config.groq.photoReadsPerDay = 3;
  assert.equal((await byPhoto()).status, 503, 'one of the four did not count: it was refused');
  assert.equal((await byPhoto()).body.code, 'AI_LIMIT');
  assert.equal(ai.seen.length, 4);
});

test('a scan needs a photo, and only people who move stock may send one', async () => {
  for (const bad of [undefined, null, '', 'x', photo({ width: 1281 })]) {
    const r = await byPhoto(staff, { photo: bad });
    assert.deepEqual([r.status, r.body.code], [400, 'INVALID_PHOTO']);
  }
  const over = await byPhoto(staff, { photo: 'A'.repeat(3_300_000) });
  assert.deepEqual([over.status, over.body.code], [413, 'TOO_LARGE']);
  ai.answer = saysBox({});
  assert.equal((await byPhoto(staff, { photo: photo({ bytes: 1_400_000 }) })).status, 200);
  const boss = await signIn(t.db, ids.user);
  for (const [token, status] of [[boss, 403], [null, 401]]) {
    assert.equal((await byPhoto(token)).status, status);
    assert.equal((await byCode('4800000000019', token)).status, status);
  }
});

test('a shared device scans without a PIN', async () => {
  const ipad = await shareDevice(t, { name: 'Scan iPad' });
  ai.answer = saysBox({ name: 'Dermavex', strength: '250 mg' });
  assert.equal((await byPhoto(ipad.token)).body.product_id, box.d250);
  assert.equal((await byCode('4800000000019', ipad.token)).body.product.id, box.d250);
  assert.equal((await one('SELECT user_id FROM invex.photo_reads')).user_id, null);
});

test('a scanned photo and what was read from it leave no trace: not in the database, not in the console, not in an error', async () => {
  const marks = { image: 'SCAN-IMAGE-MARK-9e2b', meta: 'SCAN-META-MARK-41ac', answer: 'SCAN-ANSWER-MARK-d70f' };
  const shapes = everyShape(Object.values(marks));
  const lines = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) mock.method(console, method, (...args) => { lines.push(args.map(String).join(' ')); });
  const saved = [config.nodeEnv, process.env.NODE_ENV];
  config.nodeEnv = 'development'; // the talkative setting
  process.env.NODE_ENV = 'development';
  const replies = [];
  try {
    const more = { photo: photo({ mark: marks.image, meta: marks.meta }) };
    const read = { name: 'Dermavex', strength: '250 mg', maker: marks.answer, front_text: marks.answer, back_text: marks.answer };
    for (const answer of [saysBox(read), saysBox({ ...read, name: marks.answer }), says(`${marks.answer} {`), says(marks.answer, 500), says(marks.answer, 429), (res) => res.destroy()]) {
      ai.answer = answer;
      replies.push(await byPhoto(staff, more));
    }
    replies.push(await byPhoto(staff, { photo: `${more.photo}!` }));
    replies.push(await t.raw(staff, '/scan/photo', `{"photo": "${more.photo}", ${marks.image}`));
    // A record that is held keeps the fields of its kind and nothing that was put beside them.
    const { photo: picture } = more;
    const items = [{ product_id: 2_000_000_000, quantity: 1, lot: 'L1', photo: picture, code: { picture }, expiry: [picture] }];
    const strange = [record(items, { photo: picture }), record(items, {}, 'stock_in'), record(items, {}, 'count'), record(items, {}, picture), record([], { data: picture }), record([], { data: [picture] }),
      record(items, { data: { reason: 'used', items, photo: picture, note: { picture }, separate_delivery: { picture }, to_location_id: picture } }), picture, [picture]];
    for (const one of strange) {
      const { status, ...answer } = await save(one.id ? { ...one, live: false } : one);
      assert.ok(one.id ? status === 'held' : ['held', 'refused'].includes(status), JSON.stringify(answer).slice(0, 200));
    }
    const [{ details }] = (await t.db.query('SELECT details FROM invex.stock_reviews WHERE submission_id = $1', [strange[0].id])).rows;
    const { id, kind, location_id, made_at } = strange[0];
    assert.deepEqual(details.record, { id, kind, location_id, made_at, live: false, data: { reason: 'used', items: [{ product_id: 2_000_000_000, quantity: 1, lot: 'L1' }] } });
    // Several products agree: the choice is by id, not with their or the box's text.
    await new Promise((resolve) => setTimeout(resolve, 200)); // what is written after the answer
  } finally {
    [config.nodeEnv, process.env.NODE_ENV] = saved;
    mock.restoreAll();
  }
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 503, 503, 503, 503, 400, 400]);
  assert.equal(replies[0].body.result, 'match');
  for (const r of replies) for (const shape of shapes) assert.equal(r.text.includes(shape), false, r.text.slice(0, 200));
  assert.ok(lines.length > 0); // it was listening
  for (const shape of shapes) assert.equal(lines.some((line) => line.includes(shape)), false, `console: ${shape}`);
  assert.deepEqual(await findInDatabase(t.db, shapes), []);
});

// ---- the code in the record that follows

const record = (items, extra = {}, kind = 'stock_out') => ({ id: randomUUID(), kind, location_id: ids.storeA, made_at: new Date().toISOString(), live: true,
  data: { ...(kind === 'stock_out' && { reason: 'used' }), items }, ...extra });
const save = async (rec, token = staff) => {
  const r = await t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [rec] });
  assert.equal(r.status, 200, r.text);
  return r.body.results[0];
};

test('a controlled product leaves or arrives only with its own barcode', async () => {
  const item = (code) => [{ product_id: box.d250, quantity: 1 }, { product_id: box.controlled, quantity: 2, ...(code !== undefined && { code }) }];
  for (const kind of ['stock_out', 'stock_in']) {
    for (const code of [undefined, null, '4800000000019', '4800000000040', 'x']) {
      const r = await save(record(item(code), {}, kind));
      assert.deepEqual([r.status, r.code, r.item, r.product_id], ['refused', 'BARCODE_REQUIRED', 1, box.controlled], `${kind} ${code}`);
    }
    assert.equal((await save(record(item('4800000000033'), {}, kind))).status, 'saved');
    assert.equal((await save(record(item(']C10104800000000033'), {}, kind))).status, 'saved');
  }
  for (const reason of ['damaged', 'expired']) {
    const r = await save({ ...record([]), data: { reason, items: [{ product_id: box.controlled, quantity: 1 }] } });
    assert.equal(r.code, 'BARCODE_REQUIRED', reason);
  }
});

test('one saved without connection is kept, with a review', async () => {
  const later = record([{ product_id: box.controlled, quantity: 3 }, { product_id: box.d500, quantity: 1 }], { live: false });
  const r = await save(later);
  assert.deepEqual([r.status, r.reviews], ['review', ['no_barcode']], JSON.stringify(r));
  assert.deepEqual(await rows('SELECT kind, product_id, quantity FROM invex.stock_reviews WHERE submission_id = $1', [later.id]),
    [{ kind: 'no_barcode', product_id: box.controlled, quantity: 3 }]);
  const { id } = await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1', [later.id]);
  assert.equal((await t.call(admin, 'POST', `/reviews/${id}/decide`, { action: 'checked' })).status, 200);
  assert.equal((await save(record([{ product_id: box.controlled, quantity: 1, code: '4800000000033' }], { live: false }))).status, 'saved');
});

test('how many are in a pack is saved with the record, once, and never multiplies anything', async () => {
  const pack = async (id = box.d500) => (await one('SELECT pack_size FROM invex.product_barcodes WHERE product_id = $1', [id])).pack_size;
  const stock = async () => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [box.d500, ids.storeA])).quantity;
  const item = (more) => [{ product_id: box.d500, quantity: 1, code: '4800000000026', ...more }];
  for (const bad of [0, -1, 1.5, '10', 100001, {}]) assert.equal((await save(record(item({ pack_size: bad })))).code, 'INVALID_RECORD', String(bad));
  assert.equal((await save(record(item({ code: undefined, pack_size: 10 })))).code, 'INVALID_RECORD', 'of which pack?');
  const n = await stock();
  assert.equal((await save(record(item({ pack_size: 10 })))).status, 'saved');
  assert.deepEqual([await pack(), await stock()], [10, n - 1]);
  assert.equal((await save(record(item({ pack_size: 30 })))).status, 'saved', 'another answer does not stop the record');
  assert.equal(await pack(), 10);
  // The code of another product says nothing about how many are in this one.
  assert.deepEqual((await save(record([{ product_id: box.d500, quantity: 1, code: '4800000000033', pack_size: 7 }]))).reviews, ['other_product']);
  assert.equal(await pack(box.controlled), null);
  assert.deepEqual(await one(`SELECT changed_by FROM invex.audit_logs WHERE table_name = 'product_barcodes' AND action = 'UPDATE' ORDER BY id DESC LIMIT 1`), { changed_by: staffId });
  const text = record([{ product_id: box.d500, quantity: 1, code: 5 }]);
  assert.equal((await save(text)).code, 'INVALID_RECORD');
});

test('the code is only looked at, not kept', async () => {
  const code = `SERIAL-${randomUUID()}`;
  assert.equal((await save(record([{ product_id: box.d500, quantity: 1, code }]))).status, 'saved');
  assert.deepEqual(await findInDatabase(t.db, [code]), []);
});

// ---- one barcode on two products

test('a barcode that two products have: the answer names both, and a controlled one counts only when somebody chose it', async () => {
  const code = '04800000000057';
  const [mild, strong] = [await add('Calmora', '5 mg', { code, pack: 10 }), await add('Calmora', '10 mg', { code, controlled: true })];
  const r = await byCode(code);
  assert.deepEqual([r.status, r.body.product.id, r.body.barcode.pack_size, r.body.products.map((p) => p.id)], [200, mild, 10, [mild, strong]], r.text);
  assert.deepEqual((await byCode('4800000000019')).body.products.map((p) => p.id), [box.d250]);

  const item = (product_id, more) => [{ product_id, quantity: 1, code, ...more }];
  for (const kind of ['stock_in', 'stock_out']) {
    const no = await save(record(item(strong), {}, kind));
    assert.deepEqual([no.status, no.code, no.item, no.product_id], ['refused', 'BARCODE_REQUIRED', 0, strong], JSON.stringify(no));
    assert.match(no.message, /also on Calmora 5 mg/);
    assert.equal((await save(record(item(strong, { chosen: true }), {}, kind))).status, 'saved');
    assert.equal((await save(record(item(mild), {}, kind))).status, 'saved', 'not controlled: as before');
  }
  assert.deepEqual((await save(record(item(strong), { live: false }))).reviews, ['no_barcode']);
  assert.equal((await save(record(item(strong, { chosen: true }), { live: false }))).status, 'saved');
  assert.equal((await save(record(item(mild, { chosen: 'yes' })))).code, 'INVALID_RECORD');
  assert.equal((await save(record([{ product_id: box.controlled, quantity: 1, chosen: true }]))).code, 'BARCODE_REQUIRED', 'choosing is not scanning');

  // How many are inside belongs to the product that was chosen.
  assert.equal((await save(record(item(strong, { chosen: true, pack_size: 28 })))).status, 'saved');
  assert.deepEqual((await rows('SELECT pack_size FROM invex.product_barcodes WHERE code = $1 ORDER BY id', [code])).map((b) => b.pack_size), [10, 28]);

  // Undo puts back the product that was chosen.
  const stock = async () => (await one('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [strong, ids.storeA])).quantity;
  const before = await stock();
  const taken = await save(record(item(strong, { chosen: true })));
  assert.equal((await t.call(staff, 'POST', `/records/stock_out/${taken.record.undo.id}/undo`, {})).status, 200);
  assert.equal(await stock(), before);
});

test('a barcode that is on another product now: the record is saved, and an admin looks at which box it was', async () => {
  const code = '04800000000064';
  const [was, now] = [await add('Fexolan', '60 mg'), await add('Fexolan', '120 mg', { code })];
  const review = (r) => one('SELECT kind, product_id, quantity, details, order_id FROM invex.stock_reviews WHERE submission_id = $1', [r.id]);
  for (const live of [true, false]) for (const kind of ['stock_in', 'stock_out']) {
    const r = await save(record([{ product_id: was, quantity: 3, code }, { product_id: now, quantity: 1, code }], { live }, kind));
    assert.deepEqual([r.status, r.reviews], ['review', ['other_product']], JSON.stringify(r));
    const { order_id, ...found } = await review(r);
    assert.deepEqual(found, { kind: 'other_product', product_id: was, quantity: 3, details: { products: ['Fexolan 120 mg'] } });
    assert.ok(order_id);
  }
  // A controlled product: one review, and it says which product the code is of.
  const later = await save(record([{ product_id: box.controlled, quantity: 1, code }], { live: false }));
  assert.deepEqual(later.reviews, ['other_product']);
  assert.equal((await save(record([{ product_id: box.controlled, quantity: 1, code }]))).code, 'BARCODE_REQUIRED');
  // A code Invex does not know, or one that is on both, is nothing to look at.
  assert.equal((await save(record([{ product_id: was, quantity: 1, code: '4800000000071' }]))).status, 'saved');
  await t.db.query('INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, $2)', [was, code]);
  assert.equal((await save(record([{ product_id: was, quantity: 1, code }]))).status, 'saved');
});

test('how many are inside, said differently on two devices: the admin sees both, and who said what', async () => {
  const code = '04800000000095';
  const id = await add('Twonumber', '10 mg', { code });
  const other = await signIn(t.db, await addUser(t.db, 'bea', 'staff', ids.storeA));
  const waiting = async () => (await t.call(admin, 'GET', '/reviews?status=waiting&kind=pack_size')).body.data.filter((r) => r.product_id === id);
  const size = async () => (await one('SELECT pack_size FROM invex.product_barcodes WHERE product_id = $1', [id])).pack_size;
  const answer = (pack_size, token) => save(record([{ product_id: id, quantity: 1, code, pack_size }], { live: false }), token);
  const seen = (r) => [r.details.pack_size, r.made_by, r.details.others];
  await answer(30, staff);
  assert.equal((await answer(12, other)).status, 'saved');
  await answer(12, other); await answer(30, other); // said already
  assert.equal(await size(), 30, 'the first one stays');
  const [review, ...more] = await waiting();
  assert.deepEqual([more, seen(review)], [[], [30, 'ana', [{ pack_size: 12, made_by: 'bea' }]]]);

  // Decided already: another number is a question of its own.
  assert.equal((await t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action: 'checked', pack_size: 12 })).status, 200);
  await answer(12, staff);
  assert.deepEqual(await waiting(), []);
  await answer(30, staff);
  assert.deepEqual((await waiting()).map((r) => [r.details, r.made_by, r.pack_size]), [[{ barcode_id: review.details.barcode_id, code, pack_size: 30, saved: 12 }, 'ana', 12]]);
  assert.equal(await size(), 12);
});

test('how many are inside, said by staff: saved at once, and an admin sees it and can correct it', async () => {
  const code = '04800000000088';
  const id = await add('Loratex', '10 mg', { code });
  const barcode = async () => one('SELECT id, pack_size FROM invex.product_barcodes WHERE product_id = $1', [id]);
  const waiting = async () => (await t.call(admin, 'GET', '/reviews?status=waiting&kind=pack_size')).body.data.filter((r) => r.product_id === id);
  const answer = (pack_size, token = staff, kind) => save(record([{ product_id: id, quantity: 1, code, pack_size }], {}, kind), token);
  const decide = (review, body) => t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action: 'checked', ...body });
  const again = () => t.db.query('UPDATE invex.product_barcodes SET pack_size = NULL WHERE product_id = $1', [id]);

  const first = await answer(1);
  assert.equal(first.status, 'saved', 'nothing is wrong with the record itself');
  await answer(1); // the same again: nothing new to look at
  const [review, ...more] = await waiting();
  assert.deepEqual([more, review.product_name, review.details.pack_size, review.details.code, review.pack_size, review.made_by], [[], 'Loratex 10 mg', 1, code, 1, 'ana']);
  assert.equal((await t.call(staff, 'POST', `/records/stock_out/${first.record.undo.id}/undo`, {})).status, 200);
  assert.equal((await waiting()).length, 1, 'the number stays when the record is undone, so the question does too');

  for (const wrong of [0, 1.5, 'many', 100001]) assert.equal((await decide(review, { pack_size: wrong })).status, 400, String(wrong));
  assert.equal((await t.call(staff, 'POST', `/reviews/${review.id}/decide`, { action: 'checked', pack_size: 30 })).status, 403);
  const done = await decide(review, { pack_size: 30 });
  assert.deepEqual([done.status, done.body.data.status, done.body.data.pack_size, (await barcode()).pack_size], [200, 'checked', 30, 30], done.text);
  assert.equal((await decide(review, { pack_size: 10 })).body.code, 'ALREADY_DECIDED');
  assert.equal((await barcode()).pack_size, 30);

  // Right as it was; a number for another kind of review is refused.
  await again(); await answer(12, staff, 'stock_in');
  assert.equal((await decide((await waiting())[0])).status, 200);
  assert.equal((await barcode()).pack_size, 12);
  const odd = await save(record([{ product_id: box.controlled, quantity: 1 }], { live: false }));
  const { id: other } = await one('SELECT id FROM invex.stock_reviews WHERE submission_id = $1', [odd.id]);
  assert.equal((await decide({ id: other }, { pack_size: 3 })).status, 400);

  // The barcode was taken off the product: there is no number to correct any more.
  await again(); await answer(7);
  await t.db.query('DELETE FROM invex.product_barcodes WHERE product_id = $1', [id]);
  const [gone] = await waiting();
  assert.equal(gone.pack_size, null);
  assert.equal((await decide(gone, { pack_size: 8 })).status, 409);
  assert.equal((await decide(gone)).status, 200);

  // What an admin says needs no second look, and staff may also say it on the product itself.
  await t.db.query('INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, $2)', [id, code]);
  await answer(9, admin);
  assert.deepEqual(await waiting(), []);
  await again();
  assert.equal((await t.call(staff, 'PUT', `/products/${id}/barcodes/${(await barcode()).id}/pack-size`, { pack_size: 4 })).status, 200);
  assert.deepEqual((await waiting()).map((r) => [r.details.pack_size, r.location_name]), [[4, 'Store A']]);
});
