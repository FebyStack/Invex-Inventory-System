// GET /export/records and GET /reports/site-comparison: what is in them, for whom, and that a spreadsheet runs nothing. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ExcelJS = require('exceljs');
const Papa = require('papaparse');
const { addUser, signIn, setStock } = require('./setup');
const { start } = require('./api');
const { manilaToday, addDays } = require('../../backend/services/askTime');

let t; let ids; let staff; let admin; let ana; let item; let tablet;
const today = manilaToday();
const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
/** What GET /export/records answers, as rows by column name. */
const csv = async (query = '', token = admin) => {
  const r = await t.call(token, 'GET', `/export/records${query}`);
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  return Papa.parse(r.text, { header: true, skipEmptyLines: true }).data;
};
/** A record of `kind` sent now by `token`. */
const sync = async (token, kind, site, data, made_at = new Date().toISOString()) => {
  const r = await t.call(token, 'POST', '/sync', { device_time: new Date().toISOString(), records: [{ id: randomUUID(), kind, location_id: site, made_at, live: true, data }] });
  assert.ok(['saved', 'review'].includes(r.body.results?.[0].status), r.text);
};

before(async () => {
  t = await start();
  ({ ids } = t);
  ana = await addUser(t.db, 'ana', 'staff', ids.storeA);
  staff = await signIn(t.db, ana);
  admin = await signIn(t.db, ids.admin);
  await t.db.query(`UPDATE invex.users SET full_name = '=HYPERLINK("http://x","Ana")' WHERE id = $1`, [ana]);
  [{ id: item }] = await rows(`INSERT INTO invex.products (name, strength, sku, category_id, track_expiry)
    VALUES ('Item', '5 mg', '-SKU+1', (SELECT min(id) FROM invex.categories), TRUE) RETURNING id`);
  await setStock(t.db, item, ids.storeA, 12);
  for (const [lot, days, quantity] of [['L-1', 100, 5], ['@L-2', 200, 5]]) {
    await t.db.query('INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, $5)', [item, ids.storeA, lot, addDays(today, days), quantity]);
  }
  await sync(staff, 'stock_out', ids.storeA, { reason: 'used', note: '=1+1\nsecond line', items: [{ product_id: item, quantity: 7 }] });
  await sync(staff, 'stock_out', ids.storeA, { reason: 'other', note: 'Training', items: [{ product_id: ids.gadget, quantity: 2 }] });
  await sync(staff, 'stock_out', ids.storeA, { reason: 'damaged', items: [{ product_id: ids.widget, quantity: 1 }] });
  await sync(admin, 'stock_in', ids.storeB, { items: [{ product_id: ids.gadget, quantity: 40 }] });
});
after(() => t.stop());

test('one row per item and lot, newest first, in words and in Manila time', async () => {
  const out = await csv('?kind=out');
  assert.deepEqual(Object.keys(out[0]), ['Date', 'Time', 'Type', 'Reference', 'Site', 'Product', 'Code', 'Lot', 'Expiry', 'Quantity', 'Missing', 'Reason', 'Note', 'Made by', 'Device', 'Status', 'Undone by', 'Undo reason']);
  assert.deepEqual(out.map((r) => [r.Product, r.Lot, r.Expiry, r.Quantity, r.Reason]), [
    ['GADGET', '', '', '2', 'Other'],
    ['Item 5 mg', 'L-1', addDays(today, 100), '5', 'Used'],
    ['Item 5 mg', "'@L-2", addDays(today, 200), '2', 'Used'],
  ]);
  assert.deepEqual([out[0].Date, out[0].Type, out[0].Site, out[0].Status, out[0].Note], [today, 'Stock out', 'Store A', 'Saved', 'Training']);
  assert.match(out[0].Time, /^\d\d:\d\d$/);
  assert.match(out[0].Reference, /^OUT-/);
});

test('late in the evening in UTC is the next day in Manila, and both ends of a period count', async () => {
  await sync(admin, 'stock_in', ids.storeB, { items: [{ product_id: ids.widget, quantity: 3 }] });
  const [{ order_id }] = await rows('SELECT max(id) AS order_id FROM invex.orders');
  await t.db.query(`UPDATE invex.orders SET made_at = '2026-03-04T16:05:00Z' WHERE id = $1`, [order_id]);
  const of = async (from, to) => (await csv(`?kind=in&from=${from}&to=${to}`)).map((r) => [r.Date, r.Time, r.Quantity]);
  assert.deepEqual(await of('2026-03-05', '2026-03-05'), [['2026-03-05', '00:05', '3']]);
  assert.deepEqual(await of('2026-03-01', '2026-03-04'), []);
  await t.db.query('UPDATE invex.orders SET is_deleted = TRUE WHERE id = $1', [order_id]);
  assert.deepEqual((await csv('?kind=in&from=2026-03-05&to=2026-03-05')).map((r) => r.Status), ['Undone']);
});

test('a correction that took from two lots and from pieces in none has a row for each', async () => {
  const [{ id: reason }] = await rows(`SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'`);
  const r = await t.call(admin, 'POST', '/adjustments', { product_id: item, location_id: ids.storeA, reason_code_id: reason, adjustment_type: 'DECREASE', quantity_change: 5 });
  assert.equal(r.status, 201, r.text);
  const out = await csv('?kind=correction');
  assert.deepEqual(out.map((x) => [x.Lot, x.Quantity, x.Reason]).sort(), [["'@L-2", '-3'], ['', '-2']].map((x) => [...x, 'Quantity correction after recount']).sort());
  await t.db.query('UPDATE invex.stock_adjustments SET lots = NULL'); // older than migration 020: nobody noted the lots
  assert.deepEqual((await csv('?kind=correction')).map((x) => [x.Lot, x.Quantity]), [['', '-5']]);
});

test('a formula somebody typed is text, in both kinds of file', async () => {
  const [row] = (await csv('?kind=out')).filter((r) => r.Lot === 'L-1');
  assert.deepEqual([row.Note, row['Made by'], row.Code], ["'=1+1\nsecond line", `'=HYPERLINK("http://x","Ana")`, "'-SKU+1"]);
  const res = await t.page('/api/export/records?format=xlsx&kind=out', { headers: { Authorization: `Bearer ${admin}` } });
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="records-out\.xlsx"$/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const cells = [];
  book.worksheets[0].eachRow((r) => r.eachCell((cell) => cells.push(cell)));
  assert.ok(cells.some((cell) => cell.value === '=1+1\nsecond line'));
  assert.ok(cells.every((cell) => cell.type !== ExcelJS.ValueType.Formula && cell.type !== ExcelJS.ValueType.Hyperlink));
});

test('a write-off shows how far it is; without a kind there is everything but transfers', async () => {
  assert.deepEqual((await csv('?kind=write_off')).map((r) => [r.Type, r.Product, r.Quantity, r.Reason, r.Status]), [['Write-off', 'WIDGET', '1', 'Damaged', 'Waiting']]);
  await t.db.query(`INSERT INTO invex.location_transfer_logs (product_id, from_location_id, to_location_id, quantity, transferred_by) VALUES ($1, $2, $3, 1, $4)`, [ids.widget, ids.storeA, ids.storeB, ids.admin]);
  assert.deepEqual([...new Set((await csv()).map((r) => r.Type))].sort(), ['Correction', 'Stock in', 'Stock out', 'Write-off']);
});

test('staff get their own site and no other; a file without rows still has its columns', async () => {
  assert.deepEqual([...new Set((await csv('', staff)).map((r) => r.Site))], ['Store A']);
  assert.deepEqual([...new Set((await csv(`?location_id=${ids.storeB}`)).map((r) => r.Site))], ['Store B']);
  const other = await t.call(staff, 'GET', `/export/records?location_id=${ids.storeB}`);
  assert.deepEqual([other.status, other.body.code], [403, 'LOCATION_FORBIDDEN']);
  assert.equal((await t.call(null, 'GET', '/export/records')).status, 401);
  for (const format of ['csv', 'xlsx']) {
    const none = await t.call(admin, 'GET', `/export/records?from=2020-01-01&to=2020-01-01&format=${format}`);
    assert.equal(none.status, 200);
    if (format === 'csv') assert.match(none.text, /^Date,Time,Type,/);
    else assert.ok(none.text.length > 1000);
  }
});

test('a kind, format or day that does not exist is a 400 with a message', async () => {
  for (const query of ['?kind=stock_in', '?kind=transfer', '?format=pdf', '?from=2026-02-30', '?to=soon', '?user_id=x', '?kind=in&kind=out']) {
    const r = await t.call(admin, 'GET', `/export/records${query}`);
    assert.equal(r.status, 400, query);
    assert.ok(r.body.message, query);
  }
});

test('too many records at once: choose a shorter period', async () => {
  const add = (n, at) => t.db.query(`INSERT INTO invex.orders (order_type, reference_no, user_id, destination_location_id, made_at)
    SELECT 'IN', 'MANY-' || $2 || g, $3, $4, $2::timestamptz FROM generate_series(1, $1) g`, [n, at, ids.admin, ids.storeB]);
  await add(20_001, '2025-05-05T00:00:00Z');
  const r = await t.call(admin, 'GET', '/export/records?from=2025-05-05&to=2025-05-05');
  assert.deepEqual([r.status, r.body.code], [400, 'TOO_MANY_ROWS']);
  assert.match(r.body.message, /shorter period/);
});

test('sites side by side: received, used, other and written off, without what was undone', async () => {
  const call = (query = '', token = admin) => t.call(token, 'GET', `/reports/site-comparison${query}`);
  const of = async (query) => (await call(query)).body.data;
  const all = await of();
  assert.deepEqual([all.days, all.from, all.to], [30, addDays(today, -29), today]);
  const site = (data, id) => { const { location_id, location_name, ...numbers } = data.sites.find((s) => s.location_id === id); return numbers; };
  assert.deepEqual(site(all, ids.storeA), { received: 0, used: 7, other: 2, written_off: 0 }, 'a write-off that waits does not count yet');
  assert.deepEqual(site(all, ids.storeB), { received: 40, used: 0, other: 0, written_off: 0 });
  const [{ id }] = await rows(`SELECT id FROM invex.stock_reviews WHERE kind = 'write_off'`);
  const decided = await t.call(admin, 'POST', `/reviews/${id}/decide`, { action: 'approve' });
  assert.equal(decided.status, 200, decided.text);
  assert.equal(site(await of('?days=7'), ids.storeA).written_off, 1);
  // Midnight in Manila six days ago is in, a minute earlier is not.
  await t.db.query(`UPDATE invex.orders SET made_at = ($1 || 'T00:00:00+08:00')::timestamptz WHERE reason = 'used'`, [addDays(today, -6)]);
  assert.equal(site(await of('?days=7'), ids.storeA).used, 7);
  await t.db.query(`UPDATE invex.orders SET made_at = made_at - INTERVAL '1 minute' WHERE reason = 'used'`);
  assert.deepEqual([site(await of('?days=7'), ids.storeA).used, site(await of('?days=90'), ids.storeA).used], [0, 7]);
  await t.db.query(`UPDATE invex.orders SET is_deleted = TRUE WHERE reason = 'used'`);
  assert.equal(site(await of(), ids.storeA).used, 0);
  for (const query of ['?days=8', '?days=x', '?days=7&days=30']) assert.equal((await call(query)).status, 400, query);
  assert.equal((await call('', staff)).status, 403);
});
