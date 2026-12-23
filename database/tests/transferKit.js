// What the transfer tests share: people, products with lots, records, and the count that must always add up.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { addUser, signIn } = require('./setup');
const { start } = require('./api');
const { manilaToday, addDays } = require('../../backend/services/askTime');

const TODAY = manilaToday();
const GOOD = addDays(TODAY, 300);
const LATER = addDays(TODAY, 500);
const PIN = '2580';

/** Starts the app with two people at each of the two sites (a, a2, b, b2), a second admin and the super admin (`boss`). */
async function kit() {
  const t = await start();
  const { db, ids } = t;
  const people = { admin: ids.admin, boss: ids.user, admin2: await addUser(db, 'manager-2', 'admin') };
  for (const [who, site] of [['a', ids.storeA], ['a2', ids.storeA], ['b', ids.storeB], ['b2', ids.storeB]]) people[who] = await addUser(db, `staff-${who}`, 'staff', site);
  const token = {};
  for (const [who, id] of Object.entries(people)) token[who] = await signIn(db, id);
  const { storeA, storeB } = ids;
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const start_ = new Map(); // what each product began with
  let n = 0;

  /** A product with these pieces at Store A: `lots` { name: [pieces, expiry] }, or a number of pieces in no lot. */
  const product = async (lots = { L1: [10, GOOD] }, { controlled = false, site = storeA } = {}) => {
    const tracked = typeof lots === 'object';
    const name = `MOVE${String(n += 1).padStart(3, '0')}`;
    const [{ id }] = await rows(`INSERT INTO invex.products (name, sku, category_id, track_expiry, is_controlled) VALUES ($1::varchar, $1, (SELECT min(id) FROM invex.categories), $2, $3) RETURNING id`, [name, tracked, controlled]);
    const pieces = tracked ? Object.values(lots).reduce((sum, [some]) => sum + some, 0) : lots;
    await rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, $3)', [id, site, pieces]);
    for (const [lot, [some, expiry]] of tracked ? Object.entries(lots) : []) {
      await rows('INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date) VALUES ($1, $2, $3, $4, $5)', [id, site, lot, some, expiry]);
    }
    start_.set(id, pieces);
    return id;
  };
  const stock = async (id, site = storeA) => (await rows('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [id, site]))[0]?.quantity ?? 0;
  const lots = async (id, site = storeB) => (await rows(`SELECT batch_no, quantity, expiry_date::text AS expiry FROM invex.product_batches
     WHERE product_id = $1 AND location_id = $2 AND quantity > 0 AND NOT is_deleted ORDER BY expiry_date, id`, [id, site])).map((l) => `${l.quantity} ${l.batch_no} ${l.expiry}`);

  /** Sender + on the way + receiver + losses = the start (plus what came in and went out otherwise), and lots agree with the stock. */
  const whole = async (id, others = 0) => {
    const [{ here }] = await rows('SELECT COALESCE(sum(quantity), 0)::int AS here FROM invex.product_stock WHERE product_id = $1', [id]);
    const [{ away, lost }] = await rows(
      `SELECT COALESCE(sum(CASE WHEN t.status IN ('in_transit', 'cancelling') THEN i.sent WHEN t.status = 'short' AND i.missing_outcome IS NULL THEN i.sent - i.received END), 0)::int AS away,
              COALESCE(sum(i.sent - i.received) FILTER (WHERE i.missing_outcome = 'lost'), 0)::int AS lost
         FROM invex.transfer_items i JOIN invex.transfers t ON t.id = i.transfer_id WHERE i.product_id = $1`, [id]);
    assert.equal(here + away + lost, start_.get(id) + others, `here ${here}, on the way ${away}, lost ${lost}`);
    // The history of the stock says the same, site by site.
    const [{ moved }] = await rows('SELECT COALESCE(sum(quantity_change), 0)::int AS moved FROM invex.stock_movements WHERE product_id = $1', [id]);
    assert.equal(moved, here - start_.get(id), 'the movements add up');
    assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift WHERE product_id = $1', [id]), []);
    assert.deepEqual(await rows(`SELECT l.id FROM invex.box_labels l JOIN invex.product_batches b ON b.id = l.batch_id
       WHERE l.status = 'in_stock' AND l.product_id = $1 GROUP BY l.id, b.id HAVING l.pieces_left > b.quantity OR l.location_id <> b.location_id`, [id]), [], 'a box never holds more than its lot');
    // Sent is what its lots say, and so is received.
    assert.deepEqual(await rows(`SELECT i.id FROM invex.transfer_items i LEFT JOIN invex.transfer_lots x ON x.item_id = i.id WHERE i.product_id = $1 AND i.sent IS NOT NULL
       GROUP BY i.id HAVING i.sent <> COALESCE(sum(x.sent), 0) OR i.received IS DISTINCT FROM CASE WHEN i.received IS NULL THEN sum(x.received) ELSE COALESCE(sum(x.received), 0) END`, [id]), []);
  };

  /** `on`: the shared device it is made on (pins.js), with the PIN of `by`; without `by` nobody says who. */
  const sync = async (kind, data, { by, site, on, ...more }) => {
    const record = { id: randomUUID(), v: 1, kind, location_id: site, made_at: new Date().toISOString(), live: true, data, ...more };
    if (on && by) record.who = await on.sign(record, people[by], PIN);
    const r = await t.call(on?.token ?? token[by], 'POST', '/sync', { device_time: new Date().toISOString(), records: [record] });
    assert.equal(r.status, 200, r.text);
    return r.body.results[0];
  };
  const list = (items) => items.map(([product_id, quantity, more]) => ({ product_id, quantity, ...more }));
  /** send([[product, 5]], { request_id, by, live }) from Store A to Store B. */
  const send = (items, { by = 'a', site = storeA, to = storeB, request_id, ...more } = {}) => sync('transfer_send', { to_location_id: to, request_id, items: list(items) }, { by, site, ...more });
  const receive = (transfer_id, items, { by = 'b', site = storeB, override_reason, send_id, ...more } = {}) =>
    sync('transfer_receive', { transfer_id, send_id, override_reason, items: list(items) }, { by, site, ...more });
  const step = (who, id, action, body = {}, headers) => t.call(token[who], 'POST', `/transfers/${id}/${action}`, body, headers);
  /** The same on a shared device. */
  const stepOn = async (on, who, id, action, body = {}, about = `transfer:${id}:${action}`) =>
    t.call(on.token, 'POST', `/transfers/${id}/${action}`, { ...body, who: await on.who(people[who], about, PIN, [body.reason, body.items]) });
  const request = async (items, { by = 'b', from = storeA, to = storeB, note } = {}) => {
    const r = await t.call(token[by], 'POST', '/transfers/request', { from_location_id: from, to_location_id: to, note, items: list(items) });
    assert.equal(r.status, 201, r.text);
    return r.body.data;
  };
  const details = async (who, id) => (await t.call(token[who] ?? who, 'GET', `/transfers/${id}`)).body.data;
  const reviews = (r) => rows('SELECT id, kind, status, quantity, reason, details, transfer_id, product_id FROM invex.stock_reviews WHERE submission_id = $1 ORDER BY id', [r.id]);
  const saved = (r) => { assert.equal(r.status, 'saved', JSON.stringify(r)); return r.record; };
  const refused = (r, code, extra = {}) => {
    assert.deepEqual([r.status, r.code], ['refused', code], JSON.stringify(r));
    for (const [key, value] of Object.entries(extra)) assert.deepEqual(r[key], value, key);
    return r;
  };
  /** An HTTP answer that says no with this code. */
  const no = (r, status, code) => { assert.deepEqual([r.status, r.body.code], [status, code], r.text); return r.body; };
  const decide = (id, body, who = 'admin') => t.call(token[who], 'POST', `/reviews/${id}/decide`, body);
  return { t, db, ids, people, token, rows, product, stock, lots, whole, sync, send, receive, step, stepOn, request, details, reviews, saved, refused, no, decide };
}

module.exports = { kit, PIN, TODAY, GOOD, LATER, addDays };
