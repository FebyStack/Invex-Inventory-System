// Deleting a site: only an empty one, also when something arrives at the same moment.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { correct, addUser, signIn, setStock, applyMigration } = require('./setup');
const { start } = require('./api');
const { shareDevice } = require('./pins');

let t;
let boss; // the super admin's token
let admin;
let site; // a new, empty site for every test
let n = 0;

before(async () => {
  t = await start();
  boss = await signIn(t.db, t.ids.user);
  admin = await signIn(t.db, t.ids.admin);
  await setStock(t.db, t.ids.gadget, t.ids.storeA, 1000);
});
after(() => t.stop());
beforeEach(async () => {
  n += 1;
  site = (await one("INSERT INTO invex.locations (name, code, type) VALUES ($1, $1, 'store') RETURNING id", [`Site ${n}`])).id;
});

const one = async (sql, params) => (await t.db.query(sql, params)).rows[0];
const remove = () => t.call(boss, 'DELETE', `/locations/${site}`);
const gone = async () => (await one('SELECT is_deleted FROM invex.locations WHERE id = $1', [site])).is_deleted;
const pieces = async () => (await one('SELECT COALESCE(sum(quantity), 0)::int AS n FROM invex.product_stock WHERE location_id = $1', [site])).n;
const order = () => t.db.query(`INSERT INTO invex.restock_orders (product_id, location_id, quantity, expected_date, ordered_by) VALUES ($1, $2, 5, CURRENT_DATE, $3)`,
  [t.ids.gadget, site, t.ids.admin]);
const review = () => t.db.query("INSERT INTO invex.stock_reviews (kind, location_id, user_id) VALUES ('held', $1, $2)", [site, t.ids.admin]);
const DELETED = ['UPDATE invex.locations SET is_deleted = TRUE WHERE id = $1', () => [site]];
const refused = (r, message) => assert.deepEqual([r.status, r.body.code], [400, 'INVALID_SITE'], message ?? r.text);

test('an empty site can be deleted, once; a disabled account and a removed device do not count', async () => {
  const id = await addUser(t.db, `gone${n}`, 'staff', site);
  await t.db.query('UPDATE invex.users SET disabled_at = now() WHERE id = $1', [id]);
  const ipad = await shareDevice(t, { site });
  assert.equal((await t.call(admin, 'DELETE', `/devices/${ipad.id}`)).status, 200);
  assert.equal((await remove()).status, 200);
  assert.equal(await gone(), true);
  assert.equal((await remove()).status, 404);
});

test('a site in use is not deleted, and the answer says what is there and what to do', async () => {
  await addUser(t.db, `one${n}`, 'staff', site);
  await addUser(t.db, `two${n}`, 'staff', site);
  await shareDevice(t, { site });
  await setStock(t.db, t.ids.gadget, site, 3);
  await order();
  await review();
  const r = await remove();
  assert.deepEqual([r.status, r.body.code], [409, 'SITE_IN_USE']);
  assert.equal(r.body.message, 'This site is still in use: 2 accounts, 1 shared iPad, 1 product in stock, 1 open order, 1 record to review. '
    + 'Move or disable the accounts under Staff (Accounts for a super admin). Remove the shared iPads on the Shared iPads page. Transfer the stock, or count it: 0 when nothing is there. '
    + 'Ask an admin to cancel the open orders on the Restock page. Ask an admin to decide the records on the To review page.');
  assert.equal(await gone(), false);
});

test('each of them alone keeps the site', async () => {
  const things = {
    accounts: () => addUser(t.db, `person${n}`, 'staff', site), devices: () => shareDevice(t, { site }), products: () => setStock(t.db, t.ids.gadget, site, 1), orders: order, reviews: review,
  };
  for (const [what, add] of Object.entries(things)) {
    await add();
    const r = await remove();
    assert.deepEqual([r.status, r.body.code, r.body[what]], [409, 'SITE_IN_USE', 1], what);
    n += 1;
    site = (await one("INSERT INTO invex.locations (name, code, type) VALUES ($1, $1, 'store') RETURNING id", [`Site ${n}`])).id;
  }
});

test('what arrives while the site is being deleted keeps the site', async () => {
  const arriving = {
    pieces: ['INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 5)', () => [t.ids.gadget, site]],
    'pieces of a known product': ['UPDATE invex.product_stock SET quantity = 5 WHERE product_id = $1 AND location_id = $2', () => [t.ids.gadget, site]],
    'a person': ["INSERT INTO invex.users (username, full_name, password, role, location_id) VALUES ($1, 'Late', 'x', 'staff', $2)", () => [`late${n}`, site]],
    'a person who moves': ['UPDATE invex.users SET location_id = $2 WHERE id = $1', async () => [await addUser(t.db, `moving${n}`, 'staff', t.ids.storeA), site]],
    'a device': ['INSERT INTO invex.devices (name, created_by, location_id) VALUES (\'Late\', $1, $2)', () => [t.ids.admin, site]],
    'an order': ['INSERT INTO invex.restock_orders (product_id, location_id, quantity, expected_date, ordered_by) VALUES ($1, $2, 5, CURRENT_DATE, 1)', () => [t.ids.gadget, site]],
    'a record': ["INSERT INTO invex.stock_reviews (kind, user_id, location_id) VALUES ('held', $1, $2)", () => [t.ids.admin, site]],
  };
  for (const [what, [sql, params]] of Object.entries(arriving)) {
    if (what.includes('known')) await setStock(t.db, t.ids.gadget, site, 0);
    const r = await t.during(sql, await params(), remove);
    assert.deepEqual([r.status, r.body.code, await gone()], [409, 'SITE_IN_USE', false], what);
    n += 1;
    site = (await one("INSERT INTO invex.locations (name, code, type) VALUES ($1, $1, 'store') RETURNING id", [`Site ${n}`])).id;
  }
});

test('nothing comes in at a site that is being deleted, whichever way it comes', async () => {
  await setStock(t.db, t.ids.gadget, site, 0); // the product was here before, and is low
  await t.db.query('UPDATE invex.product_stock SET low_level = 5, fill_level = 10 WHERE location_id = $1', [site]);
  const person = await addUser(t.db, `stays${n}`, 'staff', t.ids.storeA);
  const own = await signIn(t.db, t.ids.admin); // setting up a device ends it
  const live = { v: 1, id: randomUUID(), kind: 'stock_in', live: true, data: { items: [{ product_id: t.ids.gadget, quantity: 5 }] } };
  const ways = {
    'a transfer': () => t.call(admin, 'POST', '/transfers/request', { from_location_id: t.ids.storeA, to_location_id: site, items: [{ product_id: t.ids.gadget, quantity: 5 }] }),
    'a new person': () => t.call(admin, 'POST', '/users', { username: `new${n}`, full_name: 'New', password: 'Correct-Horse-1', location_id: site }),
    'a person who moves': () => t.call(admin, 'PUT', `/users/${person}`, { location_id: site }),
    'a device': () => t.call(own, 'POST', '/devices', { name: 'Late', location_id: site }),
    'an order': () => t.call(admin, 'POST', '/restock/ordered', { product_id: t.ids.gadget, location_id: site, quantity: 5, expected_date: '2099-01-01' }),
  };
  for (const [what, request] of Object.entries(ways)) {
    refused(await t.during(DELETED[0], DELETED[1](), request), what);
    await t.db.query('UPDATE invex.locations SET is_deleted = FALSE WHERE id = $1', [site]);
  }
  const sent = await t.during(DELETED[0], DELETED[1](), () => t.call(admin, 'POST', '/sync', { records: [{ ...live, location_id: site }] }));
  assert.deepEqual([sent.status, sent.body.results[0].status, sent.body.results[0].code], [200, 'refused', 'INVALID_SITE']);
  await t.db.query('UPDATE invex.locations SET is_deleted = FALSE WHERE id = $1', [site]);
  const count = { ...live, id: randomUUID(), kind: 'count', location_id: site, data: { items: [{ product_id: t.ids.gadget, counted: 5 }] } };
  const counted = await t.during(DELETED[0], DELETED[1](), () => t.call(admin, 'POST', '/sync', { records: [count] }));
  assert.deepEqual([counted.status, counted.body.results[0].status, counted.body.results[0].code], [200, 'refused', 'INVALID_SITE'], counted.text);
  // Made earlier, without a connection: not saved, not lost.
  await t.db.query('UPDATE invex.locations SET is_deleted = FALSE WHERE id = $1', [site]);
  const late = { ...live, id: randomUUID(), live: undefined, made_at: new Date().toISOString(), location_id: site };
  const held = await t.during(DELETED[0], DELETED[1](), () => t.call(admin, 'POST', '/sync', { records: [late], device_time: new Date().toISOString() }));
  assert.deepEqual([held.body.results[0].status, held.body.results[0].code], ['held', 'INVALID_SITE']);
  assert.equal(await pieces(), 0);
  assert.equal((await one('SELECT location_id FROM invex.users WHERE id = $1', [person])).location_id, t.ids.storeA);
});

test('a record from a site that was deleted: To review says what to do with it, and that works', async () => {
  const boxes = (location_id) => ({ v: 1, id: randomUUID(), kind: 'stock_in', location_id, made_at: new Date().toISOString(), data: { items: [{ product_id: t.ids.gadget, quantity: 5 }] } });
  const save = async (token, rec) => (await t.call(token, 'POST', '/sync', { records: [rec], device_time: new Date().toISOString() })).body.results[0];
  // Somebody who works at another site by now, and an admin.
  const moved = await signIn(t.db, await addUser(t.db, `moved${n}`, 'staff', t.ids.storeA));
  await t.db.query(DELETED[0], [site]);
  for (const token of [moved, admin]) {
    const rec = boxes(site);
    const held = await save(token, rec);
    assert.deepEqual([held.status, held.code], ['held', 'INVALID_SITE']);
    const review = await one('SELECT id, details FROM invex.stock_reviews WHERE submission_id = $1', [rec.id]);
    const words = /^That site was deleted\. Record the pieces at the site that has them now, then refuse this one\.$/;
    assert.match(review.details.message, words);
    const applied = await t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action: 'apply' });
    assert.equal(applied.status, 400);
    assert.match(applied.body.message, words);
    assert.equal((await save(admin, boxes(t.ids.storeA))).status, 'saved');
    assert.equal((await t.call(admin, 'POST', `/reviews/${review.id}/decide`, { action: 'refuse', note: 'Recorded at Store A' })).status, 200);
  }
  const now = await save(admin, { ...boxes(site), live: true });
  assert.deepEqual([now.status, now.message], ['refused', 'That site was deleted. Choose another site.']);
});

test('a person whose site was deleted comes back only at another site; pieces left behind earlier can still leave', async () => {
  const id = await addUser(t.db, `back${n}`, 'staff', site);
  assert.equal((await t.call(admin, 'PUT', `/users/${id}`, { disabled: true })).status, 200);
  await setStock(t.db, t.ids.widget, site, 5);
  await t.db.query(DELETED[0], [site]);
  refused(await t.call(admin, 'PUT', `/users/${id}`, { disabled: false }));
  assert.equal((await t.call(admin, 'PUT', `/users/${id}`, { full_name: 'Same Person' })).status, 200);
  assert.equal((await t.call(admin, 'PUT', `/users/${id}`, { disabled: false, location_id: t.ids.storeB })).status, 200);
  await correct(t.db, { product_id: t.ids.widget, location_id: site, adjustment_type: 'DECREASE', quantity_change: 5, user_id: t.ids.admin });
});

test('the last two migrations can run again, in order, on a database in use', async () => {
  const state = async () => (await t.db.query(`SELECT (SELECT json_agg(u ORDER BY id) FROM invex.users u) AS users, (SELECT json_agg(s ORDER BY id) FROM invex.product_stock s) AS stock,
    (SELECT json_agg(tgname ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal) AS triggers,
    (SELECT json_agg(p.f::regprocedure::text || md5(p.prosrc) ORDER BY p.f::regprocedure::text) FROM (SELECT oid AS f, prosrc FROM pg_proc WHERE pronamespace = 'invex'::regnamespace) p) AS functions`)).rows[0];
  const before = await state();
  for (const file of ['025_transfers.sql', '026_counts.sql']) for (let i = 0; i < 2; i += 1) applyMigration(file);
  assert.deepEqual(await state(), before);
});
