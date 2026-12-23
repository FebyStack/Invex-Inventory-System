// The restock list: what is on it, orders on their way, what a stock in does to them, suggestions, levels and opening hours.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, setLevels, setStock, signIn } = require('./setup');
const { start } = require('./api');
const { shareDevice } = require('./pins');
const { manilaToday, addDays } = require('../../backend/services/askTime');

const TODAY = manilaToday();
let t; let db; let ids; let tokens;

before(async () => {
  t = await start();
  ({ db, ids } = t);
  tokens = {
    admin: await signIn(db, ids.admin), boss: await signIn(db, ids.user), other: await signIn(db, await addUser(db, 'Second', 'admin')),
    staff: await signIn(db, await addUser(db, 'staff-a', 'staff', ids.storeA)),
  };
});
after(() => t.stop());
// Every test starts with 4 widgets at Store A, where 5 is low and 20 is full, and nothing else to order.
beforeEach(async () => {
  await db.query(`DELETE FROM invex.restock_receipts; DELETE FROM invex.restock_orders; UPDATE invex.product_batches SET quantity = 0;
    UPDATE invex.product_stock SET low_level = 0, fill_level = 0`);
  await setStock(db, ids.widget, ids.storeA, 4);
  await setLevels(db, ids.widget, 5, 20);
});

const ok = async (token, method, url, body, status = 200) => {
  const r = await t.call(token, method, url, body);
  assert.equal(r.status, status, `${method} ${url} ${r.text}`);
  return r.body;
};
const list = async (token = tokens.admin, query = '') => (await ok(token, 'GET', `/restock${query}`)).data;
const row = async () => (await list()).find((r) => r.product.id === ids.widget && r.location_id === ids.storeA);
const state = async () => { const r = await row(); return r && [r.state, r.usable ?? r.on_hand - r.expired, r.on_order, r.amount]; };
const ordering = (more = {}) => ({ product_id: ids.widget, location_id: ids.storeA, quantity: 10, expected_date: addDays(TODAY, 3), ...more });
const ordered = async (more, token = tokens.admin) => (await ok(token, 'POST', '/restock/ordered', ordering(more), 201)).data;
const orders = async () => (await db.query('SELECT quantity, received, status FROM invex.restock_orders ORDER BY id')).rows.map((o) => `${o.received}/${o.quantity} ${o.status}`);
const send = async (kind, data, more = {}) => {
  const { results: [r] } = await ok(tokens.admin, 'POST', '/sync', { device_time: new Date().toISOString(),
    records: [{ id: randomUUID(), kind, location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data, ...more }] });
  assert.ok(['saved', 'review'].includes(r.status), JSON.stringify(r));
  return r.record;
};
const stockIn = (quantity, more) => send('stock_in', { items: [{ product_id: ids.widget, quantity }] }, more);
const undo = (record) => ok(tokens.admin, 'POST', `/records/${record.kind}/${record.id}/undo`, {});

test('on the list: at or under the low level, up to the fill level', async () => {
  const [r] = await list();
  assert.deepEqual(r, {
    product: { id: ids.widget, name: 'WIDGET', strength: null, sku: 'WIDGET', unit_of_measure: r.product.unit_of_measure, photo_version: null },
    location_id: ids.storeA, location_name: 'Store A', low_level: 5, fill_level: 20, on_hand: 4, expired: 0, on_order: 0, amount: 16,
    state: 'to_order', order_id: null, ordered: null, received: null, expected_date: null, ordered_by: null, ordered_at: null, transfers: [],
  });
  await setStock(db, ids.widget, ids.storeA, 5);
  assert.deepEqual(await state(), ['to_order', 5, 0, 15]);
  await setStock(db, ids.widget, ids.storeA, 6);
  assert.equal(await row(), undefined);
  await setStock(db, ids.widget, ids.storeA, 0);
  await setLevels(db, ids.widget, 0, 20);
  assert.deepEqual(await state(), ['to_order', 0, 0, 20]);
  await setLevels(db, ids.widget, 0, 0);
  assert.equal(await row(), undefined, 'nothing to keep there');
});

test('expired pieces are not stock: only expired ones left means order everything', async () => {
  await setStock(db, ids.widget, ids.storeA, 10);
  const expires = (date) => db.query('UPDATE invex.product_batches SET quantity = 10, expiry_date = $2 WHERE id = $1', [ids.batch, date]);
  await expires(TODAY); // good until the end of its last day
  assert.equal(await row(), undefined);
  await expires(addDays(TODAY, -1));
  const r = await row();
  assert.deepEqual([r.on_hand, r.expired, r.amount], [10, 10, 20]);
});

test('each site on its own; staff and shared devices see theirs, a deleted product or site is gone', async () => {
  await setStock(db, ids.widget, ids.storeB, 1);
  await setLevels(db, ids.widget, 5, 20);
  const sites = async (token, query) => (await list(token, query)).map((r) => r.location_name);
  assert.deepEqual(await sites(tokens.admin), ['Store A', 'Store B']);
  assert.deepEqual(await sites(tokens.boss, `?location_id=${ids.storeB}`), ['Store B']);
  assert.deepEqual(await sites(tokens.staff), ['Store A']);
  assert.equal((await t.call(tokens.staff, 'GET', `/restock?location_id=${ids.storeB}`)).body.code, 'LOCATION_FORBIDDEN');
  assert.deepEqual(await sites((await shareDevice(t)).token), ['Store A']);

  await ordered();
  await db.query('UPDATE invex.locations SET is_deleted = TRUE WHERE id = $1', [ids.storeB]);
  assert.deepEqual(await sites(tokens.admin), ['Store A']);
  assert.equal((await t.call(tokens.admin, 'POST', '/restock/ordered', ordering({ location_id: ids.storeB }))).body.code, 'NOT_ON_LIST');
  await db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [ids.widget]);
  assert.deepEqual(await sites(tokens.admin), []);
  await db.query('UPDATE invex.products SET is_deleted = FALSE; UPDATE invex.locations SET is_deleted = FALSE');
  await setStock(db, ids.widget, ids.storeB, 0);
});

test('ordered: quiet until the day after the expected date, then late, and can be ordered again', async () => {
  const order = await ordered();
  assert.deepEqual(order, { id: order.id, product_id: ids.widget, location_id: ids.storeA, quantity: 10, received: 0, expected_date: addDays(TODAY, 3),
    ordered_at: order.ordered_at, status: 'open', closed_at: null });
  const r = await row();
  assert.deepEqual([r.state, r.on_order, r.amount, r.order_id, r.expected_date, r.ordered_by], ['ordered', 10, 6, order.id, addDays(TODAY, 3), 'manager']);

  const expect = (date) => db.query('UPDATE invex.restock_orders SET expected_date = $2 WHERE id = $1', [order.id, date]);
  await expect(TODAY);
  assert.equal((await row()).state, 'ordered');
  await expect(addDays(TODAY, -1));
  assert.deepEqual([(await row()).state, (await row()).amount], ['late', 6]);
  await ordered({ quantity: 6 });
  assert.deepEqual(await state(), ['ordered', 4, 16, 0]);
});

test('ordered is refused when it is not right, not needed, or already done', async () => {
  const post = async (more, token = tokens.admin) => { const r = await t.call(token, 'POST', '/restock/ordered', ordering(more)); return [r.status, r.body.code, r.body.message]; };
  for (const more of [{ quantity: 0 }, { quantity: -1 }, { quantity: 1.5 }, { quantity: 'x' }, { quantity: 2147483648 }, { quantity: undefined }, { expected_date: addDays(TODAY, -1) },
    { expected_date: '2026-02-30' }, { expected_date: undefined }, { expected_date: 5 }, { product_id: 'x' }, { product_id: undefined }, { location_id: undefined }]) {
    assert.equal((await post(more))[0], 400, JSON.stringify(more));
  }
  assert.deepEqual((await post({ product_id: 999999 }))[0], 404);
  assert.deepEqual((await post({ product_id: ids.gadget })).slice(0, 2), [409, 'NOT_ON_LIST']);
  assert.deepEqual((await post({}, tokens.staff)).slice(0, 2), [403, 'NOT_ALLOWED']);
  assert.deepEqual(await orders(), []);
  await ordered({ expected_date: TODAY });
  assert.deepEqual(await post({}, tokens.other), [409, 'ALREADY_ORDERED', 'Already marked as ordered by manager.']);
});

test('two admins press Ordered at the same moment: one order', async () => {
  const both = await Promise.all([tokens.admin, tokens.other].map((token) => t.call(token, 'POST', '/restock/ordered', ordering())));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.deepEqual(await orders(), ['0/10 open']);
});

test('an order that arrives in parts is filled oldest first, and undoing a delivery takes back exactly that', async () => {
  await setLevels(db, ids.widget, 30, 60);
  const first = await ordered({ quantity: 10 });
  await db.query('UPDATE invex.restock_orders SET expected_date = $2 WHERE id = $1', [first.id, addDays(TODAY, -1)]);
  await ordered({ quantity: 10 });
  await stockIn(4);
  assert.deepEqual([await orders(), await state()], [['4/10 open', '0/10 open'], ['ordered', 8, 16, 36]]);
  const second = await stockIn(8);
  assert.deepEqual([await orders(), await state()], [['10/10 arrived', '2/10 open'], ['ordered', 16, 8, 36]]);
  await undo(second);
  assert.deepEqual([await orders(), await state()], [['4/10 open', '0/10 open'], ['ordered', 8, 16, 36]]);
  await stockIn(17); // one more than was ordered
  assert.deepEqual([await orders(), await state()], [['10/10 arrived', '10/10 arrived'], ['to_order', 25, 0, 35]]);
});

test('an order stays open until all of it has come, also while the item is off the list', async () => {
  await setLevels(db, ids.widget, 10, 30);
  const order = await ordered({ quantity: 25 });
  const part = await stockIn(8);
  assert.deepEqual([await orders(), await row()], [['8/25 open'], undefined]);
  const { orders: open } = await ok(tokens.staff, 'GET', '/restock');
  assert.deepEqual(open, [{ id: order.id, product: { id: ids.widget, name: 'WIDGET', strength: null, sku: 'WIDGET', unit_of_measure: open[0].product.unit_of_measure, photo_version: null },
    location_id: ids.storeA, location_name: 'Store A', quantity: 25, received: 8, expected_date: addDays(TODAY, 3) }]);
  assert.deepEqual((await ok(tokens.boss, 'GET', `/restock?location_id=${ids.storeB}`)).orders, []);

  await send('stock_out', { reason: 'used', items: [{ product_id: ids.widget, quantity: 3 }] });
  assert.deepEqual(await state(), ['ordered', 9, 17, 4], 'what is still coming counts as ordered');
  assert.deepEqual([(await row()).ordered, (await row()).received], [25, 8]);
  await undo(part);
  assert.deepEqual([await orders(), await state()], [['0/25 open'], ['ordered', 1, 25, 4]]);
  await stockIn(25);
  assert.deepEqual([await orders(), (await ok(tokens.admin, 'GET', '/restock')).orders], [['25/25 arrived'], []]);
});

test('an order nobody hears of any more is over 14 days after its expected date', async () => {
  const { id } = await ordered();
  const expect = (days) => db.query('UPDATE invex.restock_orders SET expected_date = $2 WHERE id = $1', [id, addDays(TODAY, -days)]);
  const open = async () => (await ok(tokens.admin, 'GET', '/restock')).orders.length;
  await expect(13);
  assert.deepEqual([await state(), await open()], [['late', 4, 10, 6], 1]);
  await expect(14);
  assert.deepEqual([await state(), await open()], [['to_order', 4, 0, 16], 0]);
  assert.deepEqual((await ok(tokens.staff, 'GET', '/sync/snapshot')).restock_orders, []);
  await stockIn(1);
  assert.deepEqual(await orders(), ['0/10 open'], 'what comes now is not part of it');
});

test('a delivery that arrived before the order was placed does not fill it', async () => {
  await setLevels(db, ids.widget, 30, 60);
  await ordered();
  await stockIn(5, { live: false, made_at: new Date(Date.now() - 3600_000).toISOString() });
  assert.deepEqual([await orders(), await state()], [['0/10 open'], ['ordered', 9, 10, 41]]);
});

test('a delivery from before the order, sent after it, leaves the order open, however much came', async () => {
  await setStock(db, ids.widget, ids.storeA, 1);
  const { id } = await ordered({ quantity: 19 });
  await stockIn(19, { live: false, made_at: new Date(Date.now() - 60_000).toISOString() });
  assert.deepEqual([await orders(), await row(), (await db.query('SELECT 1 FROM invex.restock_receipts')).rowCount], [['0/19 open'], undefined, 0]);
  assert.deepEqual((await ok(tokens.staff, 'GET', '/restock')).orders.map((o) => [o.id, o.received]), [[id, 0]]);
  await send('stock_out', { reason: 'used', items: [{ product_id: ids.widget, quantity: 17 }] });
  assert.deepEqual(await state(), ['ordered', 3, 19, 0]);
});

test('cancel: back on the list; a delivery fills it no more; twice is refused', async () => {
  await setLevels(db, ids.widget, 30, 60);
  const { id } = await ordered();
  const part = await stockIn(2);
  assert.equal((await t.call(tokens.staff, 'POST', `/restock/orders/${id}/cancel`)).status, 403);
  const { data } = await ok(tokens.other, 'POST', `/restock/orders/${id}/cancel`);
  assert.deepEqual([data.status, data.received, typeof data.closed_at], ['cancelled', 2, 'string']);
  assert.deepEqual(await state(), ['to_order', 6, 0, 54]);
  const again = await t.call(tokens.admin, 'POST', `/restock/orders/${id}/cancel`);
  assert.deepEqual([again.status, again.body.code], [409, 'ALREADY_CLOSED']);
  for (const none of ['999999', 'x']) assert.equal((await t.call(tokens.admin, 'POST', `/restock/orders/${none}/cancel`)).status, 404);
  await undo(part);
  await stockIn(1);
  assert.deepEqual(await orders(), ['0/10 cancelled']);
});

test('the same press sent twice is one order', async () => {
  const key = { 'Idempotency-Key': randomUUID() };
  const [first, again] = [await t.call(tokens.admin, 'POST', '/restock/ordered', ordering(), key), await t.call(tokens.admin, 'POST', '/restock/ordered', ordering(), key)];
  assert.deepEqual([first.status, again.status, again.body.duplicate], [201, 200, true]);
  assert.deepEqual(await orders(), ['0/10 open']);
});

test('levels per site: from the list, and with the product', async () => {
  const levels = (body, token = tokens.admin) => t.call(token, 'POST', '/restock/levels', { product_id: ids.widget, location_id: ids.storeB, low_level: 3, fill_level: 9, ...body });
  assert.deepEqual((await levels()).body, { success: true, data: { product_id: ids.widget, location_id: ids.storeB, low_level: 3, fill_level: 9 } });
  assert.deepEqual((await list(tokens.admin, `?location_id=${ids.storeB}`)).map((r) => [r.product.id, r.on_hand, r.amount]), [[ids.widget, 0, 9]]);
  for (const body of [{ low_level: 10 }, { low_level: -1 }, { fill_level: 1.5 }, { fill_level: undefined }, { product_id: 'x' }, { location_id: undefined }, { location_id: 999999 }]) {
    assert.equal((await levels(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await levels({ product_id: 999999 })).status, 404);
  assert.equal((await levels({}, tokens.staff)).status, 403);

  const seen = async (token = tokens.admin) => (await ok(token, 'GET', `/products/${ids.widget}`)).data.levels;
  const [a, b] = await seen();
  assert.deepEqual([a, b], [{ location_id: ids.storeA, location_name: 'Store A', low_level: 5, fill_level: 20 }, { location_id: ids.storeB, location_name: 'Store B', low_level: 3, fill_level: 9 }]);
  assert.deepEqual(await seen(tokens.staff), [a]);
  const change = (list) => t.call(tokens.admin, 'PUT', `/products/${ids.widget}`, { levels: list });
  assert.deepEqual((await change([{ location_id: ids.storeB, low_level: 0, fill_level: 0 }])).body.data.levels.map((l) => l.fill_level), [20, 0]);
  for (const wrong of ['x', [null], [{ location_id: ids.storeA, low_level: 2, fill_level: 1 }], [{ location_id: ids.storeA, low_level: 2 }],
    [a, a], [{ location_id: 999999, low_level: 1, fill_level: 2 }], [{ low_level: 1, fill_level: 2 }]]) {
    assert.equal((await change(wrong)).status, 400, JSON.stringify(wrong));
  }
  assert.deepEqual((await seen()).map((l) => l.fill_level), [20, 0]);
  const both = (await ok(tokens.admin, 'GET', '/products')).data.find((p) => p.id === ids.widget);
  const one = (await ok(tokens.admin, 'GET', `/products?location_id=${ids.storeA}`)).data.find((p) => p.id === ids.widget);
  assert.deepEqual([both.low_level, both.fill_level, one.low_level, one.fill_level], [5, 20, 5, 20]);
});

test('a file changes no levels of a product that exists, at a new one those of the chosen site; what was exported can be imported', async () => {
  const levels = async () => (await ok(tokens.admin, 'GET', `/products/${ids.widget}`)).data.levels.map((l) => [l.low_level, l.fill_level]);
  await ok(tokens.admin, 'POST', '/restock/levels', { product_id: ids.widget, location_id: ids.storeB, low_level: 3, fill_level: 9 });
  const upload = async (header, cells, name = 'WIDGET') => {
    const file = new FormData();
    file.append('file', new Blob([`name,initial_quantity,unit_of_measure,unit_price,category,location,${header}\n${name},0,pcs,10,Test,Store A,${cells}\n`]), 'p.csv');
    return (await (await t.page('/api/import/products', { method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}` }, body: file })).json());
  };
  const load = async (header, cells, name) => {
    const { data } = await upload(header, cells, name);
    assert.deepEqual(data[0].errors ?? [], [], JSON.stringify(data));
    const { category_id, location_id } = { category_id: (await db.query('SELECT category_id FROM invex.products WHERE id = $1', [ids.widget])).rows[0].category_id, location_id: ids.storeA };
    const done = await ok(tokens.admin, 'POST', '/import/products/commit', { rows: [{ ...data[0], category_id, location_id }] }, 201);
    return name ? (await ok(tokens.admin, 'GET', `/products/${done.data[0].id}`)).data.levels.map((l) => [l.location_id === location_id, l.low_level, l.fill_level]) : levels();
  };
  for (const cells of ['7,21', ',']) assert.deepEqual(await load('low_level,fill_level', cells), [[5, 20], [3, 9]]);
  assert.deepEqual(await load('low_level,fill_level', '7,21', 'New one'), [[true, 7, 21], [false, 0, 0]]);
  assert.deepEqual(await load('low_level', '4', 'New two'), [[true, 4, 8], [false, 0, 0]]);
  assert.deepEqual(await load('reorder_level', '6', 'New three'), [[true, 6, 12], [false, 0, 0]]); // a file from before
  const exported = (await t.call(tokens.admin, 'GET', `/export/products?location_id=${ids.storeA}`)).text;
  assert.match(exported.split('\r\n')[0], /,low_level,fill_level,/);
  assert.match(exported, /,WIDGET,.*,5,20,/);
  await setStock(db, ids.widget, ids.storeB, 0);
  await ok(tokens.admin, 'POST', '/restock/levels', { product_id: ids.widget, location_id: ids.storeB, low_level: 1, fill_level: 2 });
  assert.match((await t.call(tokens.admin, 'GET', '/export/products')).text, /,WIDGET,.*,"?"?,"?"?,/); // not the same everywhere: left empty
  for (const wrong of ['-1,5', '5,4', 'x,5', '1.5,5', '1,x']) {
    const parsed = await upload('low_level,fill_level', wrong);
    assert.match(JSON.stringify(parsed), /low_level|fill_level must/, wrong);
  }
});

test('suggestions: a week of use is low, three weeks is full, once the product was in use there for two weeks', async () => {
  const get = async () => { const { data, waiting } = await ok(tokens.admin, 'GET', '/restock/suggestions'); return [data, waiting.map((w) => [w.product.id, w.location_id, w.location_name, w.ready_on])]; };
  const move = (type, quantity, days, { product = ids.widget, reason = 'used', deleted = false } = {}) => db.query(
    `WITH o AS (INSERT INTO invex.orders (order_type, source_location_id, destination_location_id, user_id, reference_no, reason, order_date, made_at, is_deleted)
                VALUES ($1::varchar, CASE WHEN $1::varchar = 'OUT' THEN $2::int END, CASE WHEN $1::varchar = 'IN' THEN $2::int END, $3, $4, $5, now() - $6 * INTERVAL '1 day', now() - $6 * INTERVAL '1 day', $7) RETURNING id)
     INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) SELECT id, $8, $9, 1 FROM o`,
    [type, ids.storeA, ids.admin, randomUUID(), type === 'OUT' ? reason : null, days, deleted, product, quantity]);
  const used = (quantity, days, more) => move('OUT', quantity, days, more);
  await db.query('UPDATE invex.orders SET is_deleted = TRUE'); // what the tests above made
  await used(1, 60, { product: ids.gadget }); // the site has records from long ago; the widget is new there
  await used(10, 12);
  assert.deepEqual(await get(), [[], [[ids.widget, ids.storeA, 'Store A', addDays(TODAY, 2)]]]);
  await move('IN', 40, 13);
  assert.deepEqual(await get(), [[], [[ids.widget, ids.storeA, 'Store A', addDays(TODAY, 1)]]], 'stock in counts as in use');
  await move('IN', 40, 14);
  const [[r], waiting] = await get();
  assert.deepEqual([{ ...r, product: r.product.id }, waiting], [{ product: ids.widget, location_id: ids.storeA, location_name: 'Store A', low_level: 5, fill_level: 20, suggested_low: 5, suggested_fill: 15, used: 10 }, []]);

  await used(18, 19);
  await used(500, 40); // too long ago
  await used(500, 3, { reason: 'other' });
  await used(500, 3, { deleted: true });
  assert.deepEqual((await get())[0].map((x) => [x.suggested_low, x.suggested_fill, x.used]), [[7, 21, 28]]);
  await ok(tokens.admin, 'POST', '/restock/levels', { product_id: ids.widget, location_id: ids.storeA, low_level: 7, fill_level: 21 });
  assert.deepEqual(await get(), [[], []]);
  assert.equal((await t.call(tokens.staff, 'GET', '/restock/suggestions')).status, 403);
});

test('opening hours: 9 to 18 unless a super admin says otherwise', async () => {
  const site = async () => { const { open_time, close_time } = (await ok(tokens.boss, 'GET', `/locations/${ids.storeA}`)).data; return [open_time, close_time]; };
  assert.deepEqual(await site(), ['09:00', '18:00']);
  await ok(tokens.boss, 'PUT', `/locations/${ids.storeA}`, { open_time: '07:30' });
  assert.deepEqual(await site(), ['07:30', '18:00']);
  await ok(tokens.boss, 'PUT', `/locations/${ids.storeA}`, { name: 'Store A' });
  assert.deepEqual(await site(), ['07:30', '18:00']);
  for (const wrong of ['25:00', '9:00', '09:60', 9, '', null, '09:00:00']) {
    assert.equal((await t.call(tokens.boss, 'PUT', `/locations/${ids.storeA}`, { close_time: wrong })).status, 400, String(wrong));
    assert.equal((await t.call(tokens.boss, 'POST', '/locations', { name: 'Site C', code: 'C', close_time: wrong })).status, 400, String(wrong));
  }
  const made = (await ok(tokens.boss, 'POST', '/locations', { name: 'Site C', code: 'C', close_time: '20:00' }, 201)).data;
  assert.deepEqual([made.open_time, made.close_time], ['09:00', '20:00']);
  assert.ok((await ok(tokens.boss, 'GET', '/locations')).data.every((l) => /^\d\d:\d\d$/.test(l.open_time)));
});
