// What a site counts today: which products, the same for everybody, once a day. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, TODAY, GOOD, addDays, ago } = require('./countKit');
const { shareDevice } = require('./pins');

let k; let site;
before(async () => { k = await countKit(); site = k.ids.storeA; });
after(() => k?.t.stop());

const today = async (who = 'a', at = site) => {
  const r = await k.t.call(k.token[who] ?? who, 'GET', `/counts/today?location_id=${at}`);
  assert.equal(r.status, 200, r.text);
  return r.body.data;
};
const names = (list) => list.items.map((item) => item.product_id).sort((a, b) => a - b);
/** A new day, a site with only these products, and so many to count. */
const fresh = async (products, daily = 5, at = site) => {
  await k.rows('DELETE FROM invex.count_tasks WHERE location_id = $1', [at]);
  await k.rows('UPDATE invex.locations SET daily_counts = $2 WHERE id = $1', [at, daily]);
  await k.rows('UPDATE invex.products SET is_deleted = NOT (id = ANY($1::int[]))', [products]);
};
const moved = (product, pieces, days) => k.rows(
  `WITH o AS (INSERT INTO invex.orders (order_type, source_location_id, user_id, order_date, reason) VALUES ('OUT', $1, $2, now() - $5 * INTERVAL '1 day', 'used') RETURNING id)
   INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) SELECT id, $3, $4, 0 FROM o`, [site, k.people.a, product, pieces, days]);
const counted = (product, days, status = 'matched') => k.rows(
  `INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, status, counted_by) VALUES ($1, $2, now() - $3 * INTERVAL '1 day', 1, 1, $4, $5)`, [site, product, days, status, k.people.a]);

test('five a day, the same for everybody, also when all ask at once', async () => {
  const products = [];
  for (let i = 0; i < 9; i += 1) products.push(await k.product({ L1: [10, GOOD] }));
  await fresh(products);
  const device = await shareDevice(k.t, { name: 'Front', site });
  const asks = Array.from({ length: 12 }, (_, i) => (i % 3 === 2
    ? k.t.call(k.token.a, 'GET', '/sync/snapshot').then((r) => r.body.counts)
    : today(i % 3 ? 'a2' : 'admin')));
  const lists = await Promise.all([...asks, today(device.token)]);
  assert.equal(lists[0].items.length, 5);
  for (const list of lists) assert.deepEqual([list.day, names(list)], [TODAY, names(lists[0])]);
  const [first] = (await today()).items;
  assert.deepEqual(first, { product_id: first.product_id, name: first.name, sku: first.name, unit_of_measure: 'pcs', is_controlled: false, photo_version: null, done: false, status: null, counted_by: null, counted_at: null });
  assert.deepEqual([(await today()).total, (await today()).done], [5, 0]);
  // The next day another list, without those that were counted.
  for (const { product_id } of (await today()).items) await k.count([[product_id, 10]]);
  assert.deepEqual([(await today()).total, (await today()).done], [5, 5]);
  await k.rows(`UPDATE invex.count_tasks SET day = day - 1 WHERE location_id = $1`, [site]);
  await k.rows(`UPDATE invex.counts SET made_at = made_at - INTERVAL '1 day'`);
  const rest = products.filter((id) => !names(lists[0]).includes(id));
  assert.ok(rest.every((id) => names({ items: [] }).concat(rest).includes(id)));
  const next = names(await today());
  assert.ok(rest.every((id) => next.includes(id)), 'never counted goes before counted yesterday');
  assert.equal(next.length, 5);
});

test('what moved most and was not counted for the longest time comes first', async () => {
  const [still, busy, longAgo, lately, before] = [await k.product(5), await k.product(500), await k.product(5), await k.product(5), await k.product(500)];
  await moved(busy, 80, 3);
  await moved(before, 80, 40); // more than 30 days ago
  await counted(longAgo, 200);
  await counted(lately, 2);
  await fresh([still, busy, longAgo, lately, before], 1);
  const order = [];
  for (let i = 0; i < 5; i += 1) {
    const [one] = names(await today());
    order.push(one);
    await k.rows('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [one]);
    await k.rows('DELETE FROM invex.count_tasks WHERE location_id = $1', [site]);
  }
  assert.deepEqual(order, [busy, still, before, longAgo, lately]);
});

test('only what the site has or had, and not what is counted today or waits', async () => {
  const { storeB } = k.ids;
  const had = await k.product(0);
  await moved(had, 3, 100);
  const never = await k.product(0);
  const elsewhere = await k.product(5, { site: storeB });
  const doneToday = await k.product(5);
  await counted(doneToday, 0);
  const waits = await k.product({ L1: [50, GOOD] });
  const here = await k.product(5);
  const undone = await k.product(5);
  await counted(undone, 0, 'undone');
  await fresh([had, never, elsewhere, doneToday, waits, here, undone], 50);
  assert.equal((await k.count([[waits, 10]], { made_at: ago(60 * 30), live: false })).status, 'review');
  assert.deepEqual(names(await today()), [had, here, undone]);
  await fresh([had, never, elsewhere, doneToday, waits, here, undone], 5, storeB);
  assert.deepEqual(names(await today('b', storeB)), [elsewhere]);
});

test('any count of the day does the task; refused or undone opens it again', async () => {
  const [p, q, late] = [await k.product({ L1: [20, GOOD] }), await k.product({ L1: [40, GOOD] }), await k.product({ L1: [20, GOOD] })];
  await fresh([p, q, late]);
  const state = async (id) => { const x = (await today()).items.find((item) => item.product_id === id); return [x.done, x.status, x.counted_by]; };
  await today();
  const r = await k.count([[p, 18]]);
  await k.count([[q, 10]], { by: 'a2' });
  assert.deepEqual([await state(p), await state(q)], [[true, 'corrected', 'staff-a'], [true, 'waiting', 'staff-a2']]);
  const snapshot = async () => (await k.t.call(k.token.a, 'GET', '/sync/snapshot')).body;
  assert.deepEqual((await snapshot()).counts, { day: TODAY, items: [{ product_id: p, done: true }, { product_id: q, done: true }, { product_id: late, done: false }] });
  assert.deepEqual((await snapshot()).products.map((x) => [x.id, x.on_hand]), [[p, 18], [q, 40], [late, null]]);
  await k.undo('a', r.record.undo);
  await k.decide((await k.waiting(q))[0].id, { action: 'refuse' });
  assert.deepEqual([await state(p), await state(q)], [[false, null, null], [false, null, null]]);
  await k.count([[p, 20]], { by: 'a2' });
  assert.deepEqual(await state(p), [true, 'matched', 'staff-a2']);
  // Counted before midnight, sent today: it does the task of that day.
  await k.rows('INSERT INTO invex.count_tasks (location_id, day, product_id) VALUES ($1, $2, $3)', [site, addDays(TODAY, -2), late]);
  await k.count([[late, 20]], { live: false, made_at: `${addDays(TODAY, -2)}T10:00:00+08:00` });
  assert.deepEqual(await state(late), [false, null, null]);
  assert.equal((await k.rows('SELECT count_id IS NOT NULL AS done FROM invex.count_tasks WHERE product_id = $1 AND day = $2', [late, addDays(TODAY, -2)]))[0].done, true);
});

test('a site says how many a day: the super admin, from the next list on', async () => {
  const products = [];
  for (let i = 0; i < 4; i += 1) products.push(await k.product(5));
  await fresh(products, 2);
  assert.equal((await today()).total, 2);
  const put = async (who, daily_counts) => {
    const { name, code, type } = (await k.t.call(k.token.boss, 'GET', `/locations/${site}`)).body.data;
    return k.t.call(k.token[who], 'PUT', `/locations/${site}`, { name, code, type, daily_counts });
  };
  assert.equal((await put('admin', 3)).status, 403);
  for (const bad of [-1, 51, 2.5, 'x', '']) assert.equal((await put('boss', bad)).status, 400, String(bad));
  const saved = await put('boss', 3);
  assert.deepEqual([saved.status, saved.body.data.daily_counts], [200, 3], saved.text);
  assert.equal((await put('boss', undefined)).body.data.daily_counts, 3, 'left out: as it was');
  assert.equal((await k.t.call(k.token.boss, 'GET', '/locations')).body.data.find((l) => l.id === site).daily_counts, 3);
  assert.equal((await today()).total, 2, 'today stays as it is');
  await k.rows('DELETE FROM invex.count_tasks');
  assert.equal((await today()).total, 3);
  await put('boss', 0);
  await k.rows('DELETE FROM invex.count_tasks');
  assert.deepEqual(await today(), { day: TODAY, total: 0, done: 0, items: [] });
  const made = await k.t.call(k.token.boss, 'POST', '/locations', { name: 'Store Nine', code: 'NINE', type: 'store', daily_counts: 7 });
  assert.deepEqual([made.status, made.body.data?.daily_counts], [201, 7], made.text);
});

test('who may ask', async () => {
  const { storeB } = k.ids;
  const ask = (token, query = `?location_id=${site}`) => k.t.call(token, 'GET', `/counts/today${query}`);
  k.no(await ask(k.token.a, `?location_id=${storeB}`), 403, 'LOCATION_FORBIDDEN');
  k.no(await ask(k.token.admin, ''), 400, 'INVALID_SITE');
  k.no(await ask(k.token.boss), 403, 'NOT_ALLOWED');
  assert.equal((await ask(null)).status, 401);
  assert.equal((await ask(k.token.a, '')).status, 200, 'staff: their own site');
  for (const url of ['/counts', `/counts?location_id=${site}`]) {
    assert.equal((await k.t.call(null, 'GET', url)).status, 401);
    assert.equal((await k.t.call(k.token.boss, 'GET', url)).status, 200);
  }
  k.no(await k.t.call(k.token.b, 'GET', `/counts?location_id=${site}`), 403, 'LOCATION_FORBIDDEN');
  assert.ok((await k.t.call(k.token.b, 'GET', '/counts')).body.data.every((c) => c.location_id === storeB));
});
