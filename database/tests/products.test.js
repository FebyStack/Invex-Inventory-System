// A product with its two photos, barcodes, strength and controlled switch. Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { correct, addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');
const { jpeg, side, photos } = require('./photos');

const EAN = '4800000000019'; // Dermavex 250 mg
const GTIN = `0${EAN}`;
const OTHER = '4800000000026';
let t;
let tokens;
let category_id;
let n = 0;

before(async () => {
  t = await start();
  tokens = {
    admin: await signIn(t.db, t.ids.admin), super_admin: await signIn(t.db, t.ids.user),
    staff: await signIn(t.db, await addUser(t.db, 'staff-a', 'staff', t.ids.storeA)),
  };
  category_id = (await t.db.query('SELECT id FROM invex.categories LIMIT 1')).rows[0].id;
});
after(() => t.stop());
beforeEach(async () => { await t.db.query("UPDATE invex.products SET is_deleted = TRUE WHERE NOT is_deleted AND name NOT IN ('WIDGET', 'GADGET', 'EMPTY')"); });
beforeEach(async () => { tokens.admin = await signIn(t.db, await addUser(t.db, `admin-${n += 1}`, 'admin', null)); }); // one person may import 30 times a minute

const post = (body, headers, token = tokens.admin) => t.call(token, 'POST', '/products', { name: `Dermavex ${n += 1}`, category_id, photos: photos(), ...body }, headers);
const put = (id, body, token = tokens.admin) => t.call(token, 'PUT', `/products/${id}`, body);
const get = async (id) => (await t.call(tokens.admin, 'GET', `/products/${id}`)).body.data;
const made = async (body) => { const r = await post(body); assert.equal(r.status, 201, r.text); return r.body.data; };
const photo = (id, name, token = tokens.admin, headers = {}) => t.page(`/api/products/${id}/photos/${name}`, { headers: { Authorization: `Bearer ${token}`, ...headers } });
const bytes = async (res) => Buffer.from(await res.arrayBuffer());
const count = async (table) => (await t.db.query(`SELECT count(*)::int AS n FROM invex.${table}`)).rows[0].n;
const refused = (r, status, code, extra = {}) => {
  assert.deepEqual([r.status, r.body.code, r.body.success], [status, code, false], r.text);
  assert.ok(r.body.message);
  for (const [key, value] of Object.entries(extra)) assert.deepEqual(r.body[key], value, key);
};

test('a new product keeps everything that was sent; what was left out gets safe values', async () => {
  const full = {
    name: ' Dermavex ', strength: ' 250 mg', form: 'capsule', maker: 'Harbor Pharma', unit_price: 12.5, unit_of_measure: 'box',
    track_expiry: false, is_controlled: true, notes: 'Keep cool', front_text: 'Dermavex 250 mg', back_text: 'Lot DV-22',
    barcodes: [{ code: EAN, pack_size: 10 }, { code: 'SHELF 4' }],
  };
  const { id, ...data } = await made(full);
  const { front_text, back_text, barcodes, ...kept } = full;
  for (const [key, value] of Object.entries({ ...kept, name: 'Dermavex', strength: '250 mg', unit_price: '12.50', has_photos: true })) assert.deepEqual(data[key], value, key);
  assert.deepEqual(data.barcodes.map(({ code, pack_size }) => ({ code, pack_size })), [{ code: GTIN, pack_size: 10 }, { code: 'SHELF 4', pack_size: null }]);
  assert.match(data.photo_version, /^\d+$/);
  assert.equal('front_text' in data, false);
  assert.deepEqual((await t.db.query('SELECT front_text, back_text FROM invex.products WHERE id = $1', [id])).rows, [{ front_text, back_text }]);
  assert.deepEqual(await get(id), { id, ...data });
  const row = (await t.call(tokens.staff, 'GET', '/products')).body.data.find((p) => p.id === id);
  assert.equal(row, undefined); // staff see what was ever at their site
  const listed = (await t.call(tokens.admin, 'GET', '/products')).body.data.find((p) => p.id === id);
  for (const key of ['strength', 'form', 'maker', 'is_controlled', 'track_expiry', 'has_photos', 'photo_version']) assert.deepEqual(listed[key], data[key], key);

  const least = await made({ name: 'Gauze', strength: '  ' });
  for (const [key, value] of Object.entries({ strength: null, form: null, maker: null, is_controlled: false, track_expiry: true, unit_price: '0.00', barcodes: [] })) {
    assert.deepEqual(least[key], value, key);
  }
});

test('without both photos nothing is saved', async () => {
  const before = [await count('products'), await count('product_photos')];
  const { front, back } = photos();
  for (const wrong of [undefined, null, {}, { front }, { back }, { front, back: null }, 'front', []]) refused(await post({ photos: wrong }), 400, 'PHOTOS_REQUIRED', { message: 'Add a photo of the front and the back.' });
  for (const wrong of [{ image: back.image }, { thumb: back.thumb }, { image: back.image, thumb: jpeg({ width: 321 }).toString('base64') }, { image: 'aGVsbG8gd29ybGQ=', thumb: back.thumb }, 'x', 5]) {
    refused(await post({ photos: { front, back: wrong } }), 400, 'INVALID_PHOTO', { side: 'back' });
  }
  assert.deepEqual([await count('products'), await count('product_photos')], before);
});

test('fields that are not right are a 400 with a message, for a new product and a change', async () => {
  const { id } = await made();
  const wrong = [
    { name: 5 }, { strength: 'x'.repeat(61) }, { form: 'x'.repeat(61) }, { maker: 'x'.repeat(101) }, { notes: 'x'.repeat(2001) }, { front_text: 'x'.repeat(2001) },
    { back_text: ['x'] }, { track_expiry: 'yes' }, { is_controlled: 1 }, { is_controlled: null }, { unit_price: 'free' }, { name: '  ' }, { name: null }, { category_id: null },
  ];
  for (const change of wrong) for (const r of [await post(change), await put(id, change)]) assert.equal(r.status, 400, `${JSON.stringify(change).slice(0, 60)} ${r.text}`);
  const codes = [{ code: '' }, { code: 5 }, {}, null, { code: 'x'.repeat(101) }, { code: 'A', pack_size: 0 }, { code: 'A', pack_size: 1.5 }, { code: 'A', pack_size: '5' }, { code: 'A', pack_size: 100001 }];
  for (const code of codes) for (const r of [await post({ barcodes: [{ code: 'OK' }, code] }), await put(id, { barcodes: [{ code: 'OK' }, code] })]) refused(r, 400, 'INVALID_BARCODE', { item: 1 });
  for (const barcodes of ['A', { code: 'A' }, Array(21).fill({ code: 'A' }), [{ code: EAN, pack_size: 5 }, { code: GTIN, pack_size: 6 }]]) refused(await post({ barcodes }), 400, 'INVALID_BARCODE');
  assert.equal(await count('product_barcodes'), 0);
});

test('the same product twice is refused, however it is spelled; another strength, form or maker is another product', async () => {
  const same = { name: 'Co-Dermavex', strength: '250 mg', form: 'capsule', maker: 'Harbor Pharma, Inc.' };
  const first = await made(same);
  for (const other of [{}, { name: 'CO DERMAVEX', strength: '0.25 g', maker: 'harbor pharma inc' }, { strength: '250MG', form: 'Capsule ' }]) {
    refused(await post({ ...same, ...other }), 409, 'SAME_PRODUCT', { product_id: first.id, name: 'Co-Dermavex', strength: '250 mg' });
  }
  for (const other of [{ strength: '500 mg' }, { strength: '250' }, { strength: '2.5 mg' }, { strength: null }, { form: 'tablet' }, { maker: null }]) await made({ ...same, ...other });
  refused(await post({ ...same, strength: undefined }), 409, 'SAME_PRODUCT');

  const second = await made({ ...same, strength: '125 mg' });
  refused(await put(second.id, { strength: '250 mg' }), 409, 'SAME_PRODUCT', { product_id: first.id });
  assert.equal((await get(second.id)).strength, '125 mg');
  assert.equal((await t.call(tokens.admin, 'DELETE', `/products/${first.id}`)).status, 200);
  assert.equal((await put(second.id, { strength: '250 mg' })).status, 200); // the deleted one is no longer in the way
});

test('products that already were the same can still be edited', async () => {
  const add = async (sku) => (await t.db.query(`INSERT INTO invex.products (name, sku, category_id) VALUES ('Twin', $1, $2) RETURNING id`, [sku, category_id])).rows[0].id;
  const [one] = [await add('T-1'), await add('T-2')];
  assert.equal((await put(one, { name: 'TWIN', notes: 'x' })).status, 200);
  assert.equal((await put(one, { name: 'Twin 2' })).status, 200);
  refused(await put(one, { name: 'twin' }), 409, 'SAME_PRODUCT');
});

test('one barcode belongs to one product, in every form it can be sent', async () => {
  const first = await made({ name: 'Dermavex', strength: '250 mg', barcodes: [{ code: EAN }] });
  const owner = { product_id: first.id, name: 'Dermavex', strength: '250 mg', barcode: GTIN, item: 1 };
  const second = await made({ barcodes: [{ code: OTHER }] });
  for (const code of [EAN, GTIN, ` ${EAN} `, `]d201${GTIN}1728033110DV22`, `(01)${GTIN}(10)DV22`, `https://id.gs1.org/01/${GTIN}`]) {
    refused(await post({ barcodes: [{ code: 'NEW' }, { code }] }), 409, 'BARCODE_TAKEN', owner);
    refused(await put(second.id, { barcodes: [{ code: OTHER }, { code }] }), 409, 'BARCODE_TAKEN', owner);
  }
  assert.deepEqual((await get(second.id)).barcodes.map((b) => b.code), [`0${OTHER}`]);
  // Twice in one list is once, with the pack size that was given.
  assert.deepEqual((await made({ barcodes: [{ code: 'P1' }, { code: 'P1', pack_size: 4 }, { code: 'P1', pack_size: null }] })).barcodes.map((b) => [b.code, b.pack_size]), [['P1', 4]]);
  await t.call(tokens.admin, 'DELETE', `/products/${first.id}`);
  assert.equal((await put(second.id, { barcodes: [{ code: EAN }] })).status, 200); // free again
});

test('a barcode is on a second product only when an admin says that both have it', async () => {
  const first = await made({ name: 'Dermavex', strength: '250 mg', barcodes: [{ code: EAN, pack_size: 10 }] });
  const strong = (more) => ({ name: 'Dermavex', strength: '500 mg', barcodes: [{ code: EAN, pack_size: 30, ...more }] });
  for (const shared of [undefined, false]) refused(await post(strong({ shared })), 409, 'BARCODE_TAKEN', { product_id: first.id, strength: '250 mg' });
  refused(await post(strong({ shared: 'yes' })), 400, 'INVALID_BARCODE', { item: 0 });
  const second = await made(strong({ shared: true }));
  const packs = async (p) => (await get(p.id)).barcodes.map((b) => [b.code, b.pack_size]);
  assert.deepEqual([await packs(first), await packs(second)], [[[GTIN, 10]], [[GTIN, 30]]]); // each its own amount inside
  assert.deepEqual((await get(first.id)).shared_barcodes, [{ code: GTIN, id: second.id, name: 'Dermavex', strength: '500 mg' }]);
  assert.deepEqual((await get(second.id)).shared_barcodes, [{ code: GTIN, id: first.id, name: 'Dermavex', strength: '250 mg' }]);

  assert.equal((await put(second.id, { barcodes: [{ code: EAN }, { code: 'MORE' }] })).status, 200); // was said once
  const third = { name: 'Dermavex', strength: '1 g', barcodes: [{ code: EAN }] };
  const r = await post(third);
  refused(r, 409, 'BARCODE_TAKEN');
  assert.match(r.body.message, /Dermavex 250 mg and Dermavex 500 mg/);
  assert.equal((await put(second.id, { barcodes: [] })).status, 200);
  assert.deepEqual([await packs(first), (await get(first.id)).shared_barcodes], [[[GTIN, 10]], []]);
  refused(await put(second.id, { barcodes: [{ code: EAN }] }), 409, 'BARCODE_TAKEN'); // taken off: asked again
  assert.equal((await t.call(tokens.staff, 'PUT', `/products/${second.id}`, { barcodes: [{ code: EAN, shared: true }] })).status, 403);
});

test('at the same moment only one gets the barcode, and only one the product', async () => {
  const codes = await Promise.all([1, 2, 3, 4].map(() => post({ barcodes: [{ code: EAN }] })));
  assert.deepEqual(codes.map((r) => r.body.code ?? r.status).sort(), [201, 'BARCODE_TAKEN', 'BARCODE_TAKEN', 'BARCODE_TAKEN']);
  const [a, b] = [await made(), await made()];
  const moved = await Promise.all([a, b].map((p) => put(p.id, { barcodes: [{ code: OTHER }] })));
  assert.deepEqual(moved.map((r) => r.body.code ?? r.status).sort(), [200, 'BARCODE_TAKEN']);
  const same = await Promise.all([1, 2, 3, 4].map(() => post({ name: 'Midacalm', strength: '5 mg/5 mL' })));
  assert.deepEqual(same.map((r) => r.body.code ?? r.status).sort(), [201, 'SAME_PRODUCT', 'SAME_PRODUCT', 'SAME_PRODUCT']);
});

test('a change touches only what was sent', async () => {
  const p = await made({ strength: '250 mg', maker: 'Harbor Pharma', notes: 'x', is_controlled: true, barcodes: [{ code: EAN, pack_size: 10 }, { code: OTHER }] });
  const renamed = (await put(p.id, { name: 'Dermavex New' })).body.data;
  assert.deepEqual(renamed, { ...p, name: 'Dermavex New' });
  const cleared = (await put(p.id, { maker: '', notes: null, is_controlled: false })).body.data;
  assert.deepEqual(cleared, { ...renamed, maker: null, notes: null, is_controlled: false });
  assert.deepEqual((await put(p.id, {})).body.data, cleared);
  assert.equal((await put(999999, { name: 'x' })).status, 404);

  const codes = async (barcodes) => (await put(p.id, { barcodes })).body.data.barcodes;
  const [first] = p.barcodes;
  assert.deepEqual(await codes([{ code: EAN }, { code: 'NEW', pack_size: 2 }]).then((list) => list.map((b) => [b.code, b.pack_size])), [[GTIN, 10], ['NEW', 2]]);
  assert.equal((await codes([{ code: EAN, pack_size: 12 }]))[0].pack_size, 12);
  assert.deepEqual(await codes([{ code: EAN, pack_size: null }]), [{ ...first, pack_size: null }]); // the same row, asked again
  assert.deepEqual(await codes([]), []);
});

test('a photo can be replaced one side at a time, and its version changes', async () => {
  const p = await made({ photos: photos('OLD') });
  const old = await photo(p.id, 'back');
  const r = await put(p.id, { photos: { front: side('NEW') }, front_text: 'new words' });
  assert.equal(r.status, 200, r.text);
  assert.notEqual(r.body.data.photo_version, p.photo_version);
  assert.deepEqual(await bytes(await photo(p.id, 'front')), Buffer.from(side('NEW').image, 'base64'));
  const back = await photo(p.id, 'back');
  assert.deepEqual([await bytes(back), back.headers.get('etag')], [Buffer.from(photos('OLD').back.image, 'base64'), old.headers.get('etag')]);
  refused(await put(p.id, { photos: { back: { image: side().image } } }), 400, 'INVALID_PHOTO', { side: 'back' });
  // An imported product has none yet; one side alone is not enough.
  const one = await put(t.ids.widget, { photos: { front: side() } });
  assert.deepEqual([one.body.data.has_photos, typeof one.body.data.photo_version], [false, 'string']);
  assert.equal((await put(t.ids.widget, { photos: { back: side() } })).body.data.has_photos, true);
});

test('photos are shown to everyone who is signed in with a site, as pictures and nothing else', async () => {
  const p = await made({ photos: photos('SHOWN') });
  for (const token of Object.values(tokens)) {
    for (const name of ['front', 'back']) {
      for (const [query, key] of [['', 'image'], ['?size=thumb', 'thumb']]) {
        const res = await photo(p.id, name + query, token);
        assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('x-content-type-options'), res.headers.get('cache-control')],
          [200, 'image/jpeg', 'nosniff', 'private, no-cache']);
        assert.deepEqual(await bytes(res), Buffer.from(photos('SHOWN')[name][key], 'base64'));
      }
    }
  }
  const lost = await signIn(t.db, await addUser(t.db, 'staff-lost', 'staff'));
  assert.equal((await photo(p.id, 'front', 'nonsense')).status, 401);
  assert.equal((await photo(p.id, 'front', lost)).status, 403);
  const etags = await Promise.all(['front', 'back', 'front?size=thumb'].map(async (name) => (await photo(p.id, name)).headers.get('etag')));
  assert.equal(new Set(etags).size, 3);
  const again = await photo(p.id, 'front', tokens.staff, { 'If-None-Match': etags[0] });
  assert.deepEqual([again.status, (await bytes(again)).length], [304, 0]);
  assert.equal((await photo(p.id, 'front', tokens.staff, { 'If-None-Match': etags[1] })).status, 200);
  for (const [id, name] of [[p.id, 'top'], [t.ids.gadget, 'front'], [999999, 'front']]) assert.equal((await photo(id, name)).status, 404, `${id} ${name}`);
  await t.call(tokens.admin, 'DELETE', `/products/${p.id}`);
  assert.equal((await photo(p.id, 'front')).status, 404);
});

test('how many are in a pack: staff answer once, an admin may correct it', async () => {
  const p = await made({ barcodes: [{ code: EAN }] });
  const [{ id }] = p.barcodes;
  const answer = (pack_size, token = tokens.staff, product = p.id) => t.call(token, 'PUT', `/products/${product}/barcodes/${id}/pack-size`, { pack_size });
  for (const wrong of [0, -1, 1.5, 'ten', null, undefined, 100001]) assert.equal((await answer(wrong)).status, 400, String(wrong));
  refused(await answer(5, tokens.super_admin), 403, 'NOT_ALLOWED');
  assert.equal((await answer(5, tokens.staff, t.ids.gadget)).status, 404);
  const race = await Promise.all([answer(10), answer(20)]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const { data } = race.find((r) => r.status === 200).body;
  assert.deepEqual(data, { id, code: GTIN, pack_size: data.pack_size });
  assert.equal((await answer(data.pack_size)).status, 200); // the same answer again
  refused(await answer(7), 409, 'PACK_SIZE_SET', { pack_size: data.pack_size });
  assert.equal((await answer(7, tokens.admin)).body.data.pack_size, 7);
  assert.equal((await get(p.id)).barcodes[0].pack_size, 7);
  const trail = (await t.db.query(`SELECT count(*)::int AS n FROM invex.audit_logs WHERE table_name = 'product_barcodes' AND action = 'UPDATE' AND record_id = $1`, [id])).rows[0].n;
  assert.equal(trail, 2);
  // What staff answered waits for an admin; until then the product stays.
  const gone = () => t.call(tokens.admin, 'DELETE', `/products/${p.id}`);
  refused(await gone(), 409, 'PRODUCT_IN_USE');
  const review = (await t.db.query('SELECT id FROM invex.stock_reviews WHERE product_id = $1', [p.id])).rows[0].id;
  assert.equal((await t.call(tokens.admin, 'POST', `/reviews/${review}/decide`, { action: 'checked' })).status, 200);
  assert.equal((await gone()).status, 200);
  assert.equal((await answer(7, tokens.admin)).status, 404);
});

test('only an admin may send photos, and nothing large is read for anyone else', async () => {
  const big = { front: { image: jpeg({ bytes: 1_400_000 }).toString('base64'), thumb: side().thumb } };
  big.back = big.front;
  const p = await made({ photos: big });
  for (const [token, status] of [[tokens.staff, 403], [tokens.super_admin, 403], ['nonsense', 401]]) {
    assert.equal((await post({ photos: big }, {}, token)).status, status);
    assert.equal((await put(p.id, { photos: big }, token)).status, status);
  }
  refused(await post({ notes: 'x'.repeat(6_300_000) }), 413, 'TOO_LARGE');
  // Every other route keeps its small limit.
  const wide = { note: 'x'.repeat(150_000) };
  for (const [method, url] of [['POST', '/transfers/request'], ['POST', '/scan/code'], ['PUT', `/products/${p.id}/barcodes/1/pack-size`], ['POST', '/categories']]) {
    refused(await t.call(tokens.admin, method, url, wide), 413, 'TOO_LARGE');
  }
});

test('sending the form twice saves one product, and the photos are only where they belong', async () => {
  const key = { 'Idempotency-Key': randomUUID() };
  const body = { name: 'Lidoplex', strength: '5%', photos: photos('KEEP-MARK-4417c0'), barcodes: [{ code: EAN }] };
  const [one, two] = await Promise.all([post(body, key), post(body, key)]);
  assert.deepEqual([one.status, two.status].sort(), [200, 201]);
  assert.deepEqual((one.status === 200 ? one : two).body, { success: true, duplicate: true, message: 'Already saved.' });
  refused(await post({ ...body, name: 'Lidoplex 2' }, key), 409, 'ALREADY_SAVED');
  assert.equal((await t.db.query(`SELECT 1 FROM invex.products WHERE name LIKE 'Lidoplex%'`)).rows.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 100)); // the activity log is written after the answer
  const { rows: columns } = await t.db.query(
    `SELECT table_name, column_name, udt_name FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
      WHERE table_schema = 'invex' AND table_type = 'BASE TABLE' AND udt_name ~ '(text|char|json|bytea)'`);
  const inside = Buffer.from('KEEP-MARK-4417c0');
  const shapes = ['KEEP-MARK-4417c0', ...[0, 1, 2].map((from) => inside.subarray(from, from + 12).toString('base64'))];
  const found = new Set();
  for (const { table_name, column_name, udt_name } of columns) {
    const has = udt_name === 'bytea' ? `position(convert_to(m, 'UTF8') IN "${column_name}") > 0` : `position(m IN "${column_name}"::text) > 0`;
    if ((await t.db.query(`SELECT 1 FROM invex.${table_name}, unnest($1::text[]) m WHERE ${has} LIMIT 1`, [shapes])).rows.length) found.add(`${table_name}.${column_name}`);
  }
  assert.deepEqual([...found].sort(), ['product_photos.image', 'product_photos.thumb']);
});

test('the largest form is checked for a repeat in a blink', async () => {
  const { submitOnce } = require('../../backend/middleware/submitOnce');
  const body = { photos: { front: { image: 'A'.repeat(3_000_000) }, back: { image: 'B'.repeat(3_000_000) } } };
  const started = performance.now();
  await new Promise((resolve) => submitOnce({ method: 'POST', originalUrl: '/', user: { id: 1 }, body, get: () => 'k'.repeat(20) }, {}, resolve));
  assert.ok(performance.now() - started < 150, `${performance.now() - started} ms`);
});

test('the activity log says which fields changed, never their contents', async () => {
  const p = await made();
  await put(p.id, { notes: 'SECRET-NOTE', photos: { front: side() }, 'made-up field': 1 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const { rows } = await t.db.query(`SELECT details FROM invex.activity_logs WHERE action = 'UPDATE_PRODUCT' AND entity_id = $1`, [p.id]);
  assert.deepEqual(rows.map((r) => JSON.parse(r.details)), [{ updatedFields: ['notes', 'photos'] }]);
});

test('search finds a product by name with strength, maker, code or any form of its barcode', async () => {
  const a = await made({ name: 'Dermavex', strength: '250 mg', maker: 'Harbor Pharma', barcodes: [{ code: EAN }] });
  const b = await made({ name: 'Dermavex', strength: '500 mg', maker: 'Summit Labs' });
  const c = await made({ name: 'Lidoplex', strength: '5%', sku: 'LIDO_5' });
  const search = async (text) => (await t.call(tokens.admin, 'GET', `/products?search=${encodeURIComponent(text)}`)).body.data.map((p) => p.id).sort((x, y) => x - y);
  for (const [text, found] of [
    ['dermavex', [a, b]], ['Dermavex 250', [a]], ['250mg', [a]], ['250 MG', [a]], ['summit', [b]], [EAN, [a]], [GTIN, [a]], [`]d201${GTIN}10X`, [a]],
    ['4800000', []], ['5%', [c]], ['%', [c]], ['lido_', [c]], ['_', [c]], ['\\', []], [` ${c.sku} `, [c]],
  ]) assert.deepEqual(await search(text), found.map((p) => p.id), text);
});

test('a device gets strength, form, maker, the controlled switch, photo version and barcodes', async () => {
  const p = await made({ name: 'Midacalm', strength: '5 mg/5 mL', form: 'ampoule', maker: 'Summit Labs', is_controlled: true, barcodes: [{ code: EAN, pack_size: 1 }, { code: OTHER }] });
  const first = await t.call(tokens.staff, 'GET', '/sync/snapshot');
  const { products } = first.body;
  const mine = products.find((x) => x.id === p.id);
  for (const key of ['name', 'strength', 'form', 'maker', 'is_controlled', 'photo_version', 'barcodes']) assert.deepEqual(mine[key], p[key], key);
  const plain = products.find((x) => x.id === t.ids.empty);
  assert.deepEqual([plain.strength, plain.is_controlled, plain.photo_version, plain.barcodes], [null, false, null, []]);
  await put(p.id, { photos: { front: side('X') } });
  assert.notEqual((await t.call(tokens.staff, 'GET', '/sync/snapshot')).headers.get('etag'), first.headers.get('etag'));
});

test('an imported row goes to a product only when the strength agrees too', async () => {
  const { storeA } = t.ids;
  const p250 = await made({ name: 'Dermavex', strength: '250 mg', track_expiry: false });
  const row = (more) => ({ name: 'dermavex', unit_price: 3, initial_quantity: 5, category_id, location_id: storeA, ...more });
  const commit = (...rows) => t.call(tokens.admin, 'POST', '/import/products/commit', { rows });
  const r = await commit(row({ strength: '250MG' }), row({ strength: '500 mg' }), row());
  assert.equal(r.status, 201, r.text);
  const [same, stronger, none] = r.body.data.map((x) => x.id);
  assert.equal(same, p250.id);
  assert.equal(new Set([same, stronger, none]).size, 3);
  const fresh = await get(stronger);
  assert.deepEqual([fresh.strength, fresh.track_expiry, fresh.has_photos, fresh.photo_version, Number(fresh.total_stock)], ['500 mg', false, false, null, 5]);
  assert.equal((await commit(row({ strength: 'x'.repeat(61) }))).status, 400);
  await made({ name: 'Dermavex', strength: '250 mg', maker: 'Summit Labs' });
  const unclear = await commit(row({ name: 'Other' }), row({ strength: '250 mg' }));
  assert.deepEqual([unclear.status, unclear.body.errors], [400, [{ row: 2, errors: ['name "Dermavex 250 mg" is in Products more than once, and Invex cannot tell them apart. Take this row out of the file and use Stock in.'] }]], unclear.text);
  assert.equal((await t.db.query(`SELECT 1 FROM invex.products WHERE name = 'Other'`)).rows.length, 0);
  const file = new FormData();
  file.append('file', new Blob(['name,strength,initial_quantity,unit_of_measure,low_level,fill_level,unit_price\nDermavex,250 mg,1,pcs,3,9,2\n']), 'p.csv');
  const parsed = await (await t.page('/api/import/products', { method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}` }, body: file })).json();
  assert.equal(parsed.data?.[0].strength, '250 mg', JSON.stringify(parsed));
  assert.ok(parsed.fields.includes('strength'));
});

test('where only a name is shown, two strengths can be told apart', async () => {
  const { storeA, storeB } = t.ids;
  const p = await made({ name: 'Dermavex', strength: '250 mg', levels: [{ location_id: storeA, low_level: 50, fill_level: 60 }] });
  const label = 'Dermavex 250 mg';
  await setStock(t.db, p.id, storeA, 10);
  const ok = async (method, url, body) => { const r = await t.call(tokens.admin, method, url, body); assert.ok(r.status < 300, `${url} ${r.text}`); return r; };
  const soon = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  const { results: [{ record }] } = (await ok('POST', '/sync', { device_time: new Date().toISOString(), records: [{ id: randomUUID(), kind: 'stock_in', location_id: storeA,
    made_at: new Date().toISOString(), live: true, data: { items: [{ product_id: p.id, quantity: 5, lot: 'L1', expiry: soon }] } }] })).body;
  assert.equal(record.items[0].name, label);
  await ok('POST', '/transfers/request', { from_location_id: storeA, to_location_id: storeB, items: [{ product_id: p.id, quantity: 2 }] });
  await correct(t.db, { product_id: p.id, location_id: storeA, adjustment_type: 'DECREASE', quantity_change: 1, user_id: t.ids.admin });
  await t.db.query(`INSERT INTO invex.stock_reviews (kind, location_id, product_id, user_id) VALUES ('write_off', $1, $2, $3)`, [storeA, p.id, t.ids.admin]);
  assert.equal((await t.call(tokens.super_admin, 'POST', '/notifications/scan')).status, 200);
  for (const url of ['/orders', '/adjustments', '/transfers', '/batches', '/batches/expiring', '/reviews', '/reports/low-stock', '/reports/expiring',
    '/reports/movement-log', '/dashboard/urgent-batches', '/export/stock-report', '/export/movement-log', '/locations/inventory-matrix', '/notifications', '/forecast']) {
    const r = await ok('GET', url);
    assert.ok(r.text.includes(label), `${url}: ${r.text.slice(0, 300)}`);
  }
  assert.match((await ok('GET', '/export/products')).text, /,Dermavex,250 mg,/); // two columns, as the import reads them

  await made({ name: 'Dermavex', strength: '500 mg' });
  const askModel = require('../../backend/models/askModel');
  const names = async (text) => (await askModel.findProducts(text, null)).map((x) => x.name);
  assert.deepEqual(await names('dermavex'), [label, 'Dermavex 500 mg']); // so Ask asks which one
  assert.deepEqual(await names('Dermavex 500'), ['Dermavex 500 mg']);
  assert.deepEqual((await names('dermavxe')).sort(), [label, 'Dermavex 500 mg']);
  const { rows } = await t.db.query('SELECT invex.fn_product_label($1, $2) AS label', ['n'.repeat(100), '10 mg/5 mL']);
  assert.deepEqual([rows[0].label.length, rows[0].label.slice(-13)], [100, 'nn 10 mg/5 mL']); // the strength is never cut
});

test('an exported name never runs as a formula in a spreadsheet, and numbers stay numbers', async () => {
  const { toCSV } = require('../../backend/src/utils/csvHelper');
  for (const name of ['=1+1', '+1', '-1+2', '@SUM(A1)', '\t=1', '＝1+1', '＋1', '－1+2', '＠SUM(A1)', '\n=1', '\r=1', '\t＝1']) {
    assert.equal(toCSV([{ name }]), `name\r\n"'${name}"`);
  }
  assert.equal(toCSV([{ name: '=1+\n1' }]), `name\r\n"'=1+\n1"`);
  assert.equal(toCSV([{ name: 'Gauze', change: -5 }]).split('\r\n')[1], 'Gauze,-5');
  await t.db.query("UPDATE invex.products SET name = '=HYPERLINK(1)' WHERE id = $1", [t.ids.widget]);
  assert.match((await t.call(tokens.admin, 'GET', '/export/products')).text, /"'=HYPERLINK\(1\)"/);
});

test('imported pieces are always in a lot, or in a product that keeps none', async () => {
  const { storeA } = t.ids;
  const commit = (...rows) => t.call(tokens.admin, 'POST', '/import/products/commit', {
    rows: rows.map((r) => ({ unit_price: 3, initial_quantity: 5, category_id, location_id: storeA, ...r })) });
  const r = await commit({ name: 'Undated' }, { name: 'Dated', expiry_date: '2030-01-31' }, { name: 'No pieces yet', initial_quantity: 0 });
  assert.equal(r.status, 201, r.text);
  const tracked = [];
  for (const { id } of r.body.data) tracked.push((await get(id)).track_expiry);
  assert.deepEqual(tracked, [false, true, true]);
  for (const name of ['Dated', 'No pieces yet']) {
    const again = await commit({ name: 'Another' }, { name });
    assert.deepEqual([again.status, again.body.errors], [400, [{ row: 2, errors: [`expiry_date is missing: ${name} needs one`] }]]);
  }
  assert.equal((await commit({ name: 'Undated' })).status, 201);
  assert.equal((await t.db.query('SELECT count(*)::int AS n FROM invex.vw_batch_drift')).rows[0].n, 0);
});

test('an Excel file is read as it looks: 5%, dates, formulas and links', async () => {
  const ExcelJS = require('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Data');
  sheet.addRow(['name', 'strength', 'initial_quantity', 'unit_price', 'expiry_date']);
  const row = sheet.addRow([{ text: 'Lidoplex', hyperlink: 'https://example.test' }, 0.05, { formula: '2+3', result: 5 }, 2, new Date('2030-01-31T00:00:00Z')]);
  row.getCell(2).numFmt = '0%';
  sheet.addRow(['Vitavex', 0.125, 1, 2, '2030-02-28']).getCell(2).numFmt = '0.0%';
  const file = new FormData();
  file.append('file', new Blob([await book.xlsx.writeBuffer()]), 'p.xlsx');
  const { data } = await (await t.page('/api/import/products', { method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}` }, body: file })).json();
  assert.deepEqual(data.map((r) => [r.name, r.strength, r.initial_quantity, r.expiry_date, r.errors]),
    [['Lidoplex', '5%', 5, '2030-01-31', []], ['Vitavex', '12.5%', 1, '2030-02-28', []]]);
});

const upload = async (text, name = 'p.csv') => {
  const file = new FormData();
  file.append('file', new Blob([text]), name);
  return (await t.page('/api/import/products', { method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}` }, body: file })).json();
};
const commit = (rows, more) => t.call(tokens.admin, 'POST', '/import/products/commit', { rows: rows.map((r) => ({ category_id, location_id: t.ids.storeA, ...r })), ...more });
const piecesOf = async (name) => (await t.db.query('SELECT COALESCE(SUM(s.quantity), 0)::int AS n FROM invex.products p JOIN invex.product_stock s ON s.product_id = p.id WHERE p.name = $1', [name])).rows[0].n;

test('a file has dates as year-month-day only; any other is named with its row, before and at the import', async () => {
  const dates = ['03/04/2027', '31/12/2027', '2027-02-30', '2026', '5', '03/27', 'soon', '2027-3-4', '1999-01-01'];
  const { success, data } = await upload(`name,unit_price,expiry_date\nRight,1,2027-12-31\n\nNone,1,\n${dates.map((d) => `Wrong,1,${d}\n`).join('')}`);
  assert.equal(success, true);
  assert.deepEqual(data.slice(0, 2).map((r) => [r.row, r.expiry_date, r.errors]), [[2, '2027-12-31', []], [4, null, []]], 'an empty line keeps its number');
  data.slice(2).forEach((r, i) => assert.deepEqual([r.row, r.expiry_date, r.errors],
    [5 + i, dates[i], [`expiry_date "${dates[i]}" is not read. Write it as year-month-day, like 2027-12-31.`]]));
  for (const row of data.slice(2)) {
    const r = await commit([data[0], row]);
    assert.deepEqual([r.status, r.body.errors], [400, [{ row: 2, errors: row.errors }]], r.text);
  }
  assert.equal(await piecesOf('Right'), 0);
});

test('text in a file stays as it is written; a number is only digits', async () => {
  const { data } = await upload('Name , strength,unit_of_measure,initial_quantity,unit_price\n00123,0.50,1e3 box,7,0.50\n1e3,,pcs,1e3,1\ntrue,,pcs,0x10,2\nx,,pcs,1,abc\n');
  assert.deepEqual(data.map((r) => [r.name, r.strength, r.unit_of_measure]), [['00123', '0.50', '1e3 box'], ['1e3', null, 'pcs'], ['true', null, 'pcs'], ['x', null, 'pcs']]);
  assert.deepEqual([data[0].initial_quantity, data[0].unit_price, data[0].errors], [7, 0.5, []]);
  assert.deepEqual(data.slice(1).map((r) => [r.initial_quantity, r.unit_price, r.errors]), [
    ['1e3', 1, ['initial_quantity "1e3" must be a whole number, 0 or more']],
    ['0x10', 2, ['initial_quantity "0x10" must be a whole number, 0 or more']],
    [1, 'abc', ['unit_price "abc" must be a number, 0 or more']]]);
  assert.equal((await commit([data[1]])).status, 400, 'and is refused when nobody changed it');
});

test('a column that is not read is named', async () => {
  const { unknown } = await upload('name,quantity,unit_price,Batch\nGauze roll,5,1,B1\n');
  assert.deepEqual(unknown, ['quantity', 'Batch']);
  assert.deepEqual((await upload('NAME,unit_price,reorder_level\nGauze roll,1,3\n')).unknown, []);
  assert.deepEqual((await upload('name,unit_price,\nGauze roll,1,\nGauze, big,1,\n')).unknown, ['(no name)']);
});

test('a past date, a row twice and a file twice need a yes', async () => {
  const file = 'name,strength,initial_quantity,unit_price,expiry_date\nTwicex,5 mg,3,1,2030-01-31\nTWICEX,5MG,4,1,2030-01-31\nTwicex,10 mg,1,1,2030-01-31\nTwicex,5 mg,1,1,2020-01-31\nPlainex,,2,1,\nPlainex,,2,1,\n';
  const first = await upload(file);
  assert.deepEqual(first.warnings, ['Row 5: the expiry date 2020-01-31 has passed.', 'Rows 2 and 3: the same product with the same expiry date.', 'Rows 6 and 7: the same product twice.']);
  const rows = first.data.filter((r) => r.row !== 5);
  const without = await commit(rows, { file: first.file });
  assert.deepEqual([without.status, without.body.code, without.body.warnings], [409, 'CHECK_ROWS', first.warnings.slice(1)], without.text);
  const half = await commit(rows, { file: first.file, checked: [first.warnings[1]] });
  assert.deepEqual([half.status, half.body.warnings], [409, first.warnings.slice(1)]);
  const past = await commit([first.data[3]]);
  assert.deepEqual([past.status, past.body.warnings], [409, [first.warnings[0]]]);
  assert.deepEqual([await piecesOf('Twicex'), await piecesOf('Plainex')], [0, 0]);

  // The same row for another site is no mistake.
  const sites = await commit([{ ...rows[0], name: 'Sitex' }, { ...rows[1], name: 'Sitex', location_id: t.ids.storeB }]);
  assert.equal(sites.status, 201, sites.text);

  const yes = await commit(rows, { file: first.file, checked: first.warnings });
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual([await piecesOf('Twicex'), await piecesOf('Plainex')], [8, 4]);
  assert.equal((await t.db.query('SELECT count(*)::int AS n FROM invex.vw_batch_drift')).rows[0].n, 0);

  const again = await upload(file);
  assert.match(again.warnings[0], /^This file was imported already, on 20\d\d-\d\d-\d\d\. Its pieces are added again\.$/);
  const refused = await commit(rows, { file: again.file, checked: first.warnings });
  assert.deepEqual([refused.status, refused.body.warnings], [409, [again.warnings[0], ...first.warnings.slice(1)]]);
  assert.equal((await commit(rows, { file: again.file, checked: again.warnings })).status, 201);
  assert.equal(await piecesOf('Twicex'), 16);

  // Another date is another lot.
  const other = await commit([{ ...rows[0], expiry_date: '2031-01-31' }]);
  assert.equal(other.status, 201, other.text);
  const lots = (await t.db.query('SELECT expiry_date::text AS d, quantity::int AS n FROM invex.product_batches WHERE product_id = $1 AND quantity > 0 ORDER BY 1', [other.body.data[0].id])).rows;
  assert.deepEqual(lots.map((l) => [l.d, l.n]), [['2030-01-31', 14], ['2031-01-31', 3]]);
});

test('a row holds at most as many pieces as a record', async () => {
  const { data } = await upload('name,initial_quantity,unit_price\nMany,100001,1\nMost,100000,1\n');
  assert.deepEqual(data.map((r) => r.errors), [['initial_quantity can be at most 100000'], []]);
  assert.equal((await commit([data[0]])).status, 400);
  assert.equal((await commit([data[1]])).status, 201);
});

test('what an export puts in front of a text is taken off again', async () => {
  const { toCSV } = require('../../backend/src/utils/csvHelper');
  const wide = await upload(toCSV([{ name: '＝Wide', strength: '－5', unit_price: 1 }]));
  assert.deepEqual(wide.data.map((r) => [r.name, r.strength]), [['＝Wide', '－5']]);
  const made = await commit([{ name: '=Alpha', strength: '-5', unit_price: 1 }]);
  assert.equal(made.status, 201, made.text);
  const { data } = await upload(toCSV([{ name: '=Alpha', strength: '-5', unit_price: 1 }, { name: "'Quoted'", strength: '', unit_price: 1 }]));
  assert.deepEqual(data.map((r) => [r.name, r.strength]), [['=Alpha', '-5'], ["'Quoted'", null]]);
  assert.equal((await commit([data[0]])).body.data[0].id, made.body.data[0].id);
});

test('a CSV file says that it is UTF-8, which Excel does not guess, and can be imported again', async () => {
  const made = await commit([{ name: 'Piña ñ 😀', unit_price: 1 }]);
  assert.equal(made.status, 201, made.text);
  for (const file of ['products', 'stock-report', 'movement-log', 'forecast', 'records', 'transfers']) {
    const res = await t.page(`/api/export/${file}`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.toString('hex', 0, 3), 'efbbbf', file);
    assert.notEqual(bytes.toString('hex', 3, 6), 'efbbbf', file);
    if (file !== 'products') continue;
    assert.ok(bytes.includes('Piña ñ 😀'));
    // The mark is no part of the name of the first column.
    const text = `\ufeffname,unit_price\nPiña ñ 😀,1\n`;
    const { data } = await upload(Buffer.from(text));
    assert.deepEqual(data.map((r) => [r.name, r.errors]), [['Piña ñ 😀', []]]);
  }
});

test('a large Excel file is written row by row, and the server answers others meanwhile', async () => {
  const ExcelJS = require('exceljs');
  const { toExcel } = require('../../backend/src/utils/excelHelper');
  let turns = 0; let open = true;
  const turn = () => { turns += 1; if (open) setImmediate(turn); };
  setImmediate(turn);
  let read = 0; let most = 0;
  function* rows() {
    for (let i = 0; i < 5000; i += 1) { read = turns; most = Math.max(most, i); yield { Nr: i, Text: `Ñ ${i}`, On: new Date('2026-01-02T03:04:05Z'), None: null }; }
  }
  const file = await toExcel(rows(), ['Nr', 'Text', 'On', 'None']);
  open = false;
  assert.ok(read >= 10, `${read} turns for others while it read ${most} rows`);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(file);
  const [sheet] = book.worksheets;
  assert.deepEqual([sheet.name, sheet.rowCount, sheet.getRow(1).values.slice(1)], ['Data', 5001, ['Nr', 'Text', 'On', 'None']]);
  assert.deepEqual([sheet.getCell('A5001').value, sheet.getCell('B5001').value, sheet.getCell('C5001').value], [4999, 'Ñ 4999', new Date('2026-01-02T03:04:05Z')]);
  assert.equal(sheet.getColumn(1).width, 20);
});

const lines = (n) => `name,initial_quantity,unit_price\n${Array.from({ length: n }, (_, i) => `Lineful item number ${i},1,1`).join('\n')}\n`;
test('a file that is read is not too long to be saved; one that is longer says so at once', async () => {
  const { data, file } = await upload(lines(2000));
  assert.equal(data.length, 2000);
  const read = await commit([...data.slice(1), { ...data[0], name: 'x'.repeat(101) }], { file });
  assert.deepEqual([read.status, read.body.errors], [400, [{ row: 2000, errors: ['name can have at most 100 characters'] }]], 'read to the last row');

  const long = await upload(lines(2001));
  assert.deepEqual([long.success, long.data], [false, undefined]);
  assert.match(long.message, /has 2001 rows.*at most 2000 at a time.*Split it/);
  const straight = await commit([...data, data[0]]);
  assert.deepEqual([straight.status, straight.body.message], [400, long.message]);
});

test('only somebody who may import can send that much', async () => {
  const rows = Array.from({ length: 2000 }, () => ({ name: 'x'.repeat(100) }));
  assert.equal((await t.call(null, 'POST', '/import/products/commit', { rows })).status, 401);
  assert.equal((await t.call(tokens.staff, 'POST', '/import/products/commit', { rows })).status, 403);
});

/** The workbook with something changed in its first sheet. */
const repack = async (book, from, to) => {
  const zip = await require(require.resolve('jszip', { paths: [require.resolve('exceljs')] })).loadAsync(book);
  const sheet = 'xl/worksheets/sheet1.xml';
  zip.file(sheet, (await zip.file(sheet).async('string')).replace(from, to));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
};
const workbook = async (fill) => {
  const ExcelJS = require('exceljs');
  const book = new ExcelJS.Workbook();
  fill(book.addWorksheet('Data'));
  return Buffer.from(await book.xlsx.writeBuffer());
};
test('a formula in an Excel file is its result; without one, or with an error, the cell is named', async () => {
  const { data } = await upload(await workbook((sheet) => {
    sheet.addRow(['name', 'strength', 'initial_quantity', 'unit_price', 'expiry_date']);
    sheet.addRow([{ formula: 'A9&"x"', result: 'Formulax' }, { formula: 'B9', result: 0.05 }, { formula: '2*3', result: 6 }, 2, { formula: 'E9', result: new Date('2030-01-31T00:00:00Z') }]);
    sheet.addRow([{ formula: 'A9' }, { formula: 'B9', result: { error: '#N/A' } }, { formula: 'C9' }, { error: '#REF!' }, { formula: 'E9' }]);
  }), 'p.xlsx');
  assert.deepEqual([data[0].name, data[0].strength, data[0].initial_quantity, data[0].expiry_date, data[0].errors], ['Formulax', '0.05', 6, '2030-01-31', []]);
  assert.deepEqual(data[1].errors.map((e) => e.split(' ').slice(0, 2)), [['name', '"#FORMULA!"'], ['strength', '"#N/A"'],
    ['initial_quantity', '"#FORMULA!"'], ['unit_price', '"#REF!"'], ['expiry_date', '"#FORMULA!"']]);
  assert.equal((await commit([data[1]])).status, 400, 'not saved as it is');
});

test('a small Excel file that grows without end is refused, and the server goes on', async () => {
  const two = (more) => workbook((s) => { s.addRow(['name', 'unit_price']); s.addRow(['Item', 1]); more(s); });
  const grown = await two((s) => s.addRow(['x'.repeat(30e6), 1]));
  assert.ok(grown.length < 1e6);
  const merged = await repack(await two((s) => s.mergeCells('A3:B4')), 'A3:B4', 'A3:XFD1048576');
  for (const book of [grown, merged]) assert.match((await upload(book, 'p.xlsx')).message, /too large to read.*new file/);

  const rule = await repack(await two((s) => { s.getCell('A2').dataValidation = { type: 'whole', operator: 'greaterThan', formulae: [0] }; }), 'sqref="A2"', 'sqref="A1:XFD1048576"');
  assert.deepEqual((await upload(rule, 'p.xlsx')).data.map((r) => r.name), ['Item'], 'a rule for the whole sheet is nothing to read');
  assert.equal((await upload(Buffer.from('no workbook'), 'p.xlsx')).success, false);

  // A file whose list of contents says something else than what is in it is no Excel file: nothing in it is unpacked unseen.
  const plain = await two(() => {});
  const end = plain.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  const changed = (at, bytes) => { const copy = Buffer.from(plain); copy.set(bytes, end + at); return copy; };
  assert.equal((await upload(plain, 'p.xlsx')).success, true);
  const list = plain.readUInt32LE(end + 16);
  const method = Buffer.from(plain); method.writeUInt16LE(12, list + 10);
  for (const [what, file] of [['another way of packing', method], ['list elsewhere', changed(16, [255, 255, 255, 255])], ['fewer entries', changed(8, [1, 0, 1, 0])], ['no entries', changed(8, [0, 0, 0, 0])],
    ['something in front', Buffer.concat([Buffer.alloc(64), plain])], ['something between', Buffer.concat([plain.subarray(0, end), Buffer.alloc(9), plain.subarray(end)])]]) {
    assert.match((await upload(file, 'p.xlsx')).error, /not an Excel file/, what);
  }
});

test('a wide file, one of long texts and one of many rows are refused without work', async () => {
  const wide = Array.from({ length: 60 }, (_, i) => `c${i}`).join(',');
  assert.match((await upload(`name,${wide}\nGauze,1\n`)).error, /more than 50 columns/);
  const started = process.cpuUsage(); // the work, not the time: another program may keep the computer busy
  assert.match((await upload(`name${',c'.repeat(2_000_000)}\nGauze,1\n`)).error, /more than 50 columns/);
  const long = await upload(`name,unit_price,${'z'.repeat(200_000)}\n${'Gauze,1,1\n'.repeat(2000)}`);
  assert.deepEqual([long.data.length, long.unknown[0].length], [2000, 200]);
  assert.match((await upload(`name,unit_price\n${'\n'.repeat(2_000_000)}`)).message, /file is empty/);
  const { data, warnings } = await upload(`name,strength,unit_price\nLong,${'0'.repeat(200_000)}1,1\n${'x'.repeat(200_000)},,1\n`);
  assert.deepEqual([data.map((r) => r.errors.length), warnings, data[1].name.length], [[1, 1], [], 200]);
  assert.match((await upload(`name,unit_price\n${'a,1\n'.repeat(60_000)}`)).message, /The file has 60000 rows/);
  const { user, system } = process.cpuUsage(started);
  assert.ok(user + system < 3e6, `${user + system} µs of work`);
});

test('a file in an older Windows format or in UTF-16 is read with its accents; the older one is said', async () => {
  const { id } = await made({ name: 'Señor', track_expiry: false });
  const text = 'name,strength,initial_quantity,unit_price\nSeñor,,4,1\nCrème “Été”,5 µg,1,1\n';
  const windows = Buffer.from(text.replace('“', '\x93').replace('”', '\x94'), 'latin1');
  const wide = Buffer.from(`\ufeff${text.replaceAll(',', '\t')}`, 'utf16le'); // "Unicode text" of Excel
  for (const [file, note] of [[windows, 'This file was saved in an older format. Check names with accents.'], [wide, null], [Buffer.from(wide).swap16(), null],
    [Buffer.from(text), null], [Buffer.from(`\ufeff${text}`), null]]) {
    const read = await upload(file);
    assert.deepEqual([read.note, read.unknown, read.data?.map((r) => [r.name, r.strength, r.initial_quantity])], [note, [], [['Señor', null, 4], ['Crème “Été”', '5 µg', 1]]], read.message);
  }
  const { data } = await upload(windows);
  assert.equal((await commit([data[0]])).body.data[0].id, id);
});

test('a file without products or column names in the right place says what is wrong with it', async () => {
  const ExcelJS = require('exceljs');
  const says = async (fill) => {
    const book = new ExcelJS.Workbook();
    fill(book.addWorksheet('First'), book.addWorksheet('Second'));
    return (await upload(await book.xlsx.writeBuffer(), 'p.xlsx')).message;
  };
  const rows = (sheet) => sheet.addRows([['name', 'unit_price'], ['Gauze', 1]]);
  assert.equal(await says((first, second) => rows(second)), 'The first sheet is empty. Put the products on the first sheet.');
  assert.equal(await says((first, second) => { first.addRow(['name', 'unit_price']); rows(second); }), 'The first sheet is empty. Put the products on the first sheet.');
  assert.equal(await says(() => {}), 'The uploaded file is empty');
  assert.match(await says((first) => { first.addRow([]); rows(first); }), /^The first row must hold the column names\. Invex reads name, /);
  for (const text of ['Gauze,5,1\n', 'Gauze,5,1\nTape,2,1\n', '\nname,unit_price\nGauze,1\n']) {
    assert.match((await upload(text)).message, /^The first row must hold the column names\. Invex reads name, /);
  }
  for (const text of ['', '\n\n', 'name,unit_price\n']) assert.equal((await upload(text)).message, 'The uploaded file is empty');
});

test('a long file asks the database no more often than a short one', async () => {
  const { query } = Client.prototype;
  const asked = async (rows) => {
    let n = 0;
    Client.prototype.query = function count(...args) { n += 1; return query.apply(this, args); };
    try { const r = await commit(rows); assert.equal(r.status, 201, r.text); } finally { Client.prototype.query = query; }
    return n;
  };
  await made({ name: 'Longish 4' });
  const rows = (from, to) => Array.from({ length: to - from }, (_, i) => ({ name: `Longish ${from + i}`, unit_price: 1, initial_quantity: 2, low_level: 1, fill_level: 2, expiry_date: '2030-01-31' }));
  const short = await asked(rows(0, 8));
  assert.ok(await asked(rows(5, 300)) <= short + 5, 'the scan for alerts may fall in between');
  const { rows: [{ n, codes, pieces }] } = await t.db.query(`SELECT count(*)::int AS n, count(DISTINCT sku)::int AS codes, (SELECT sum(b.quantity)::int FROM invex.product_batches b JOIN invex.active_products p ON p.id = b.product_id WHERE p.name LIKE 'Longish %') AS pieces
    FROM invex.active_products WHERE name LIKE 'Longish %'`);
  assert.deepEqual([n, codes, pieces], [300, 300, 606]);
});

test('a product that is in a file more than once takes its rows one after the other', async () => {
  const { id } = await made({ name: 'Orderly', track_expiry: false, unit_price: 9 });
  const row = (more) => ({ name: 'Orderly', unit_price: 1, initial_quantity: 5, ...more });
  const rows = [row(), row({ unit_price: 2, initial_quantity: 3, expiry_date: '2030-01-31', low_level: 2, fill_level: 4 }), row({ name: 'ORDERLY', unit_price: 3, initial_quantity: 0, expiry_date: '2031-01-31' }),
    row({ name: 'Later', initial_quantity: 1 }), row({ name: 'later ', initial_quantity: 2, unit_price: 7, expiry_date: '2030-01-31' }), row({ location_id: t.ids.storeB, unit_price: 4, expiry_date: '2030-01-31' })];
  const done = await commit(rows);
  assert.equal(done.status, 201, done.text);
  assert.deepEqual(done.body.data.map((p) => p.id === id), [true, true, true, false, false, true]);
  const lots = (product) => t.db.query(`SELECT location_id = $2 AS here, expiry_date::text AS date, quantity::int AS n FROM invex.product_batches WHERE product_id = $1 ORDER BY 1 DESC, 2 NULLS FIRST`, [product, t.ids.storeA]).then((r) => r.rows.map(Object.values));
  assert.deepEqual([await lots(id), await piecesOf('Orderly')], [[], 13]);
  assert.deepEqual(await lots(done.body.data[3].id), [[true, null, 1], [true, '2030-01-31', 2]]);
  const { rows: prices } = await t.db.query('SELECT unit_price::int AS price, track_expiry FROM invex.products WHERE id = ANY($1) ORDER BY id', [[id, done.body.data[3].id]]);
  assert.deepEqual(prices, [{ price: 9, track_expiry: false }, { price: 7, track_expiry: true }]);
  const { rows: [level] } = await t.db.query('SELECT low_level, fill_level FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, t.ids.storeA]);
  assert.deepEqual(level, { low_level: 0, fill_level: 0 }, 'as before');
  const back = await commit([row({ name: 'Later', expiry_date: '2030-01-31' }), row({ name: 'Later' })]);
  assert.deepEqual(back.body.errors, [{ row: 2, errors: ['expiry_date is missing: Later needs one'] }], back.text);
  assert.equal((await t.db.query('SELECT count(*)::int AS n FROM invex.vw_batch_drift')).rows[0].n, 0);
});

test('an import finds a product as the product form does, however its name is written, and says so first', async () => {
  const { id } = await made({ name: 'Vitamin C Señor', strength: '5 mg', track_expiry: false });
  const spelled = ['Vitamin  C Señor', 'Vitamin-C Señor', 'vitamin c senor'];
  refused(await post({ name: spelled[1], strength: '5MG' }), 409, 'SAME_PRODUCT');
  const file = `name,strength,initial_quantity,unit_price\nVitamin C Señor,5mg,1,1\n${spelled.map((name) => `${name},5 MG,1,1\n`).join('')}Vitamin-C Señor,10 mg,1,1\nVitamin C Señor,10mg,1,1\n`;
  const { data, warnings } = await upload(file);
  assert.deepEqual(data.map((r) => r.errors), Array(6).fill([]));
  const said = [...spelled.map((name, i) => `Row ${i + 3}: "${name} 5 MG" is added to "Vitamin C Señor 5 mg", which is in Products already.`), 'Row 7: "Vitamin C Señor 10mg" is added to "Vitamin-C Señor 10 mg" of row 6.',
    'Rows 2, 3, 4 and 5: the same product twice.', 'Rows 6 and 7: the same product twice.'];
  assert.deepEqual(warnings, said);
  const asked = await commit(data);
  assert.deepEqual([asked.status, asked.body.code, asked.body.warnings], [409, 'CHECK_ROWS', said]);
  assert.equal(await piecesOf('Vitamin C Señor'), 0);
  const done = await commit(data, { checked: warnings });
  assert.equal(done.status, 201, done.text);
  const ids = done.body.data.map((p) => p.id);
  assert.deepEqual([ids.slice(0, 4), ids[4] === id, ids[4] === ids[5]], [[id, id, id, id], false, true]);
  assert.deepEqual([(await get(id)).name, await piecesOf('Vitamin C Señor'), await piecesOf('Vitamin-C Señor')], ['Vitamin C Señor', 4, 2]);
});

test('a row that can be several products is one to correct; the one that is written the same is meant', async () => {
  const [a, b] = [await made({ name: 'Zinc-Plus', maker: 'Harbor Pharma', track_expiry: false }), await made({ name: 'Zinc Plus', track_expiry: false })];
  const { data, warnings } = await upload('name,initial_quantity,unit_price\nZincPlus,1,1\nzinc plus ,1,1\nZINC-PLUS,1,1\n');
  const wrong = 'name "ZincPlus" can be "Zinc-Plus" or "Zinc Plus". Write it like the one you mean.';
  assert.deepEqual([data.map((r) => r.errors), warnings], [[[wrong], [], []], []]);
  const no = await commit(data);
  assert.deepEqual([no.status, no.body.errors], [400, [{ row: 1, errors: [wrong] }]], no.text);
  const yes = await commit([{ ...data[0], name: 'Zinc-Plus', initial_quantity: 0 }, ...data.slice(1)], { checked: ['Rows 2 and 4: the same product twice.'] });
  assert.deepEqual([yes.status, yes.body.data?.map((p) => p.id)], [201, [a.id, b.id, a.id]], yes.text);
});

test('two products with the same name are said at once, however the row is written', async () => {
  for (const maker of ['Harbor Pharma', 'Summit Labs']) await made({ name: 'Zinc-Plus', strength: '5%', maker, track_expiry: false });
  const twice = (name) => `name "${name}" is in Products more than once, and Invex cannot tell them apart. Take this row out of the file and use Stock in.`;
  assert.deepEqual((await upload('name,strength,unit_price\nZincPlus,5%,1\nzinc-plus,5 %,1\n')).data.map((r) => r.errors), [[twice('Zinc-Plus 5%')], [twice('Zinc-Plus 5%')]]);
  await made({ name: 'Zinc Plus', strength: '5%', track_expiry: false });
  assert.deepEqual((await upload('name,strength,unit_price\nZincPlus,5%,1\n')).data[0].errors, ['name "ZincPlus 5%" can be "Zinc-Plus 5%" or "Zinc Plus 5%". Write it like the one you mean.']);
});

test('an import only adds pieces to a product that exists: all else stays, and the check knows what', async () => {
  const { storeA, storeB } = t.ids;
  const { id } = await made({ name: 'Steady', unit_of_measure: 'mL', unit_price: 10, track_expiry: false, levels: [{ location_id: storeA, low_level: 5, fill_level: 20 }] });
  const all = async () => (await t.db.query(`SELECT p.unit_price, p.unit_of_measure, p.track_expiry, p.category_id, p.supplier_id, p.strength,
    (SELECT json_agg(json_build_array(low_level, fill_level) ORDER BY location_id) FROM invex.product_stock WHERE product_id = p.id) AS levels FROM invex.products p WHERE id = $1`, [id])).rows[0];
  await setStock(t.db, id, storeB, 1);
  const before = await all();
  const { data } = await upload('name,initial_quantity,unit_of_measure,low_level,fill_level,unit_price,expiry_date\nSteady,50,box,900,1000,999.50,2030-01-31\nSteady,0,,,,10,\nBrand new,0,,,,1,\n');
  assert.deepEqual(data.map((r) => r.unit_of_measure), ['box', 'mL', 'pcs'], 'no unit in the file: the one that is there');
  const { unit_price, unit_of_measure, track_expiry, levels } = data[0].product;
  assert.deepEqual([unit_price, unit_of_measure, track_expiry, levels], [10, 'mL', false, { low: { [storeA]: 5, [storeB]: 0 }, fill: { [storeA]: 20, [storeB]: 0 } }]);
  const done = await commit([data[0], { ...data[0], location_id: storeB }]);
  assert.equal(done.status, 201, done.text);
  assert.deepEqual([await all(), await piecesOf('Steady')], [before, 101]);
  assert.equal((await t.db.query('SELECT count(*)::int AS n FROM invex.vw_batch_drift')).rows[0].n, 0);
});

test('a category in use says how many products it has', async () => {
  const { rows: [{ id }] } = await t.db.query("INSERT INTO invex.categories (name) VALUES ('Counted') RETURNING id");
  for (const said of [/: 1 product is currently/, /: 2 products are currently/]) {
    await made({ category_id: id });
    assert.match((await t.call(tokens.admin, 'DELETE', `/categories/${id}`)).body.message, said);
  }
});

test('a product that was deleted while an import looked for it is not filled', async () => {
  const { id } = await made({ name: 'Goner', track_expiry: false });
  await t.db.query('BEGIN');
  await t.db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [id]);
  const waits = commit([{ name: 'Goner', unit_price: 1, initial_quantity: 1 }]);
  await new Promise((done) => setTimeout(done, 300));
  await t.db.query('COMMIT');
  const r = await waits;
  assert.deepEqual([r.status, r.body.message], [409, 'A product of this file was deleted just now. Nothing was imported. Press Import again.'], r.text);
});

test('the order of the rows does not decide whether a file is accepted', async () => {
  let n = 0;
  const lots = async (id) => (await t.db.query(`SELECT expiry_date::text AS date, quantity::int AS n FROM invex.product_batches WHERE product_id = $1 AND quantity > 0 ORDER BY 1 NULLS FIRST`, [id])).rows.map(Object.values);
  const import_ = async (rows, both) => {
    n += 1;
    const name = `Order ${n}`;
    if (both) await made({ name, ...both });
    const r = await commit(rows.map((row) => ({ name, unit_price: 1, ...row })), { checked: ['Rows 1 and 2: the same product twice.'] });
    assert.equal(r.status, 201, r.text);
    const { id } = r.body.data[0];
    return [(await get(id)).track_expiry, await piecesOf(name), await lots(id)];
  };
  const [none, some, dated] = [{ initial_quantity: 0 }, { initial_quantity: 5 }, { initial_quantity: 3, expiry_date: '2030-01-31' }];
  for (const known of [undefined, { track_expiry: false }]) {
    for (const [rows, is] of [[[none, some], [false, 5, []]], [[dated, some], [true, 8, [[null, 5], ['2030-01-31', 3]]]], [[none, dated], [true, 3, [['2030-01-31', 3]]]]]) {
      const [tracked, lines] = known ? [false, []] : [is[0], is[2]]; // one that exists stays without lots
      assert.deepEqual(await import_(rows, known), [tracked, is[1], lines]);
      assert.deepEqual(await import_([...rows].reverse(), known), [tracked, is[1], lines], 'the other way round');
    }
  }
  assert.equal((await import_([none, none]))[0], true, 'nobody knows yet');
  assert.equal((await t.db.query('SELECT count(*)::int AS n FROM invex.vw_batch_drift')).rows[0].n, 0);
});

test('one broken letter in a file does not change the others: its row is one to correct', async () => {
  const text = 'name,strength,initial_quantity,unit_price\nSeñor,,4,1\nCrème,5 µg,1,1\nNiño,,1,1\n';
  const bytes = Buffer.from(text);
  const broken = Buffer.concat([bytes.subarray(0, bytes.indexOf('è')), Buffer.from([0xe8]), bytes.subarray(bytes.indexOf('è') + 2)]);
  const { note, data } = await upload(broken);
  const wrong = 'name "Cr\ufffdme" has a letter that cannot be read. Type it again.';
  assert.deepEqual([note, data.map((r) => [r.name, r.strength, r.errors])], [null, [['Señor', null, []], ['Cr\ufffdme', '5 µg', [wrong]], ['Niño', null, []]]]);
  const kept = await commit(data);
  assert.deepEqual([kept.status, kept.body.errors], [400, [{ row: 2, errors: [wrong] }]]);
  assert.equal((await commit([data[0], { ...data[1], name: 'Crème' }, data[2]])).status, 201);
  for (const field of ['strength', 'unit_of_measure']) assert.match((await commit([{ name: 'Fine', unit_price: 1, [field]: 'm\ufffd' }])).body.errors[0].errors.join(), /cannot be read/, field);
  // One accent, and not of UTF-8: that is how the older format looks.
  const older = await upload(Buffer.from('name,unit_price\nSeñor,1\n', 'latin1'));
  assert.deepEqual([older.data[0].name, older.note], ['Señor', 'This file was saved in an older format. Check names with accents.']);
});

test('two columns with one name are refused, with their names', async () => {
  const ExcelJS = require('exceljs');
  const says = (names) => `These columns are the same: ${names}. Keep one of them, then upload the file again.`;
  for (const [head, names] of [['Name,unit_price,name', 'Name, name'], ['name,initial_quantity,unit_price, initial_quantity ', 'initial_quantity, initial_quantity'], ['name,Batch,unit_price,BATCH', 'Batch, BATCH'],
    ['name,unit_price,reorder_level,low_level', 'reorder_level, low_level']]) {
    assert.equal((await upload(`${head}\nGauze,1,2,3\n`)).message, says(names));
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Data').addRows([head.split(','), ['Gauze', 1, 2, 3]]);
    assert.equal((await upload(await book.xlsx.writeBuffer(), 'p.xlsx')).message, says(names));
  }
  assert.equal((await upload('name,unit_price,,\nGauze,1,,\n')).success, true, 'columns without a name');
});

test('an import counts products, not rows', async () => {
  const row = (name, more) => ({ name, unit_price: 1, initial_quantity: 1, ...more });
  const one = await commit([row('Counted 1')]);
  assert.equal(one.body.message, 'Successfully imported 1 product.');
  const { body } = await commit([row('Counted 1'), row('Counted 2', { expiry_date: '2030-01-31' }), row('Counted 2', { expiry_date: '2031-01-31' }), row('Counted 2', { expiry_date: '2032-01-31' })]);
  assert.deepEqual([body.message, body.data.length], ['Successfully imported 2 products from 4 rows.', 4]);
  const { details } = (await t.db.query(`SELECT details FROM invex.activity_logs WHERE action = 'IMPORT_PRODUCTS' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.deepEqual(JSON.parse(details), { count: 2, rows: 4, message: 'Imported 2 products from 4 rows via file' });
});

test('what was wrong in a row is no longer said once it is changed, one by one or for all', async () => {
  const { PICK, stillWrong } = await import('../../frontend/src/lib/importRows.ts');
  const row = { name: 'Gauze', low_level: 5, fill_level: 1, location_id: '', category_id: '', supplier_id: '' };
  const left = (errors, change) => stillWrong({ 0: errors, 2: [PICK] }, [row, row, row], [{ ...row, ...change }, row, row]);
  const levels = 'fill_level must be at least low_level';
  assert.deepEqual(left([PICK, levels], { location_id: '1', category_id: '2' }), { 0: [levels], 2: [PICK] });
  assert.deepEqual(left([PICK], { location_id: '1', category_id: '2' }), { 2: [PICK] });
  assert.deepEqual(left([PICK], { location_id: '1' }), { 0: [PICK], 2: [PICK] }, 'one of the two is still missing');
  assert.deepEqual(left([levels, 'name is required'], { low_level: '1' }), { 0: ['name is required'], 2: [PICK] });
  const site = 'location_id is required and must reference an active site';
  assert.deepEqual([left([site], { location_id: '1' }), left([site], { supplier_id: '1' })], [{ 2: [PICK] }, { 0: [site], 2: [PICK] }]);
  assert.deepEqual(stillWrong({ 0: [PICK], 1: [PICK] }, [row, row], [row, row].map((r) => ({ ...r, location_id: '1', category_id: '2' }))), {});
});

test('the review of an import says for each row that the product exists and to how many the pieces are added', async () => {
  const { whatHappens } = await import('../../frontend/src/lib/importRows.ts');
  const gauze = { id: 7, stock: { 1: 100, 2: null } };
  const row = (product, initial_quantity, location_id, more) => ({ name: 'Gauze', strength: null, initial_quantity, location_id, product, ...more });
  const says = (...rows) => whatHappens(rows, rows);
  assert.deepEqual(says(row(gauze, 5, '1'), row(gauze, '1', '1'), row(gauze, 5, '')),
    ['In Products already: 5 pieces are added to 100.', 'In Products already: 1 piece is added to 105.', 'In Products already: 5 pieces are added to it.']);
  assert.deepEqual(says(row(gauze, 5, '2'), row(gauze, 5, '3')), ['In Products already: 5 pieces are added to what is there.', 'In Products already: 5 pieces are added to 0.'], 'no number before it is counted');
  assert.deepEqual(says(row(gauze, 0, '1'), row(gauze, 'five', '1'), row(null, 5, '1')), ['In Products already: no pieces are added.', 'In Products already: no pieces are added.', 'New product.']);
  const changed = 'If Invex has a product with this name, the pieces are added to it.';
  assert.deepEqual(whatHappens([row(null, 5, '1', { name: 'Gauze 2' }), row(gauze, 5, '1', { strength: '5 cm' }), row(gauze, 5, '1', { strength: '' })], [row(null, 5, ''), row(gauze, 5, ''), row(gauze, 5, '')]),
    [changed, changed, 'In Products already: 5 pieces are added to 100.'], 'compared with Products again when it is imported');
});

test('the review of an import says which other values of a row are not used', async () => {
  const { whatStays } = await import('../../frontend/src/lib/importRows.ts');
  const product = { id: 7, stock: { 1: 100 }, unit_price: 10, unit_of_measure: 'pcs', track_expiry: false, levels: { low: { 1: 5, 2: 0 }, fill: { 1: 20, 2: 0 } } };
  const row = { name: 'Gloves', strength: null, initial_quantity: 5, location_id: '1', product, unit_price: 10, unit_of_measure: 'pcs', low_level: null, fill_level: null, expiry_date: null };
  const says = (more) => whatStays({ ...row, ...more }, row);
  assert.deepEqual([says(), says({ unit_price: '10.00', low_level: 5, fill_level: '20' }), says({ unit_of_measure: '' }), says({ unit_of_measure: 'PCS' })], ['', '', '', '']);
  assert.equal(says({ unit_price: 999.5, unit_of_measure: 'box', low_level: 900, fill_level: 1000 }),
    'Stays as it is in Products: price 10.00 (file: 999.50), unit pcs (file: box), low level 5 (file: 900), fill up to 20 (file: 1000).');
  assert.equal(says({ low_level: 1, fill_level: 2, location_id: '2' }), 'Stays as it is in Products: low level 0 (file: 1), fill up to 0 (file: 2).');
  assert.equal(says({ low_level: 1, fill_level: 2, location_id: '3' }), 'Stays as it is in Products: low level 0 (file: 1), fill up to 0 (file: 2).');
  assert.equal(says({ low_level: 1, fill_level: 2, location_id: '' }), '', 'the levels are those of a site');
  assert.equal(says({ expiry_date: '2030-01-31' }), 'Invex keeps no expiry dates of this product, so the date is not saved.');
  assert.equal(says({ unit_price: 11, expiry_date: '2030-01-31' }), 'Stays as it is in Products: price 10.00 (file: 11.00). Invex keeps no expiry dates of this product, so the date is not saved.');
  assert.deepEqual([says({ unit_price: 11, name: 'Gloves L' }), whatStays({ ...row, product: null, unit_price: 11 }, row)], ['', '']);
});

test('a file that is downloaded can be opened, whatever characters a name has', async () => {
  const ExcelJS = require('exceljs');
  const odd = 'A\u000bB\uFFFEC\uFFFFD\u0001E\ud800F\nG';
  await t.db.query('UPDATE invex.products SET name = $1 WHERE id = $2', [odd.replace('\ud800', ''), t.ids.gadget]);
  for (const url of ['products', 'stock-report', 'forecast']) {
    const book = new ExcelJS.Workbook();
    const res = await t.page(`/api/export/${url}?format=xlsx`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
    await book.xlsx.load(await res.arrayBuffer());
    const cells = [];
    book.worksheets[0].eachRow((row) => row.eachCell((cell) => cells.push(cell.value)));
    assert.ok(cells.some((v) => /^ABCDEF\nG/.test(v)), url);
    const csv = (await t.call(tokens.admin, 'GET', `/export/${url}`)).text;
    assert.match(csv, /ABCDEF\nG/, url);
    assert.doesNotMatch(csv, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/, url);
  }
  // Without it, what comes first in the cell is a formula again.
  await t.db.query("UPDATE invex.products SET name = E'\\x01=1+1' WHERE id = $1", [t.ids.gadget]);
  assert.match((await t.call(tokens.admin, 'GET', '/export/products')).text, /"'=1\+1"/);
});
