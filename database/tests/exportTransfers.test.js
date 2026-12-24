// GET /export/transfers: a row per product and lot, for whom, and what the site that still counts may not know; and what counts and
// transfers add to GET /reports/site-comparison. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const Papa = require('papaparse');
const { countKit, TODAY, GOOD, LATER, OLD, addDays } = require('./countKit');

let k; let storeA; let storeB; let p; let q; let done; let away; let asked;
const get = (who, query = '') => k.t.call(k.token[who], 'GET', `/export/transfers${query}`);
const csv = async (who, query) => {
  const r = await get(who, query);
  assert.equal(r.status, 200, r.text);
  return Papa.parse(r.text, { header: true, skipEmptyLines: true }).data;
};
const of = (rows, id) => rows.filter((r) => r.Transfer === String(id));
const numbers = (rows) => rows.map((r) => [r.Product, r.Lot, r.Requested, r.Sent, r.Received, r.Missing, r.Outcome]);

before(async () => {
  k = await countKit();
  ({ storeA, storeB } = k.ids);
  p = await k.product({ L1: [6, GOOD], '=L2': [20, LATER] });
  q = await k.product({ L1: [9, GOOD] });
  // Asked for 12, sent from two lots, one piece short and then lost.
  const wanted = await k.request([[p, 12]], { by: 'b2', note: '=1+1' });
  done = k.saved(await k.send([[p, 10]], { request_id: wanted.id })).id;
  k.saved(await k.receive(done, [[p, 9]]));
  assert.equal((await k.step('admin', done, 'resolve', { items: [{ product_id: p, outcome: 'lost' }] })).status, 200);
  away = k.saved(await k.send([[q, 7]])).id;
  asked = (await k.request([[q, 2]], { by: 'b' })).id;
});
after(() => k?.t.stop());

test('a row per product and lot, the newest transfer first, with who and when in Manila', async () => {
  const rows = await csv('a');
  assert.deepEqual(Object.keys(rows[0]), ['Transfer', 'Status', 'From', 'To', 'Product', 'Code', 'Lot', 'Expiry', 'Requested', 'Sent', 'Received', 'Missing', 'Outcome',
    'Note', 'Requested by', 'Requested on', 'Sent by', 'Sending handed over by', 'Sent on', 'Received by', 'Receipt handed over by', 'Received on', 'Takes back']);
  assert.deepEqual(rows.map((r) => r.Transfer), [asked, away, done, done].map(String));
  // What was asked for is on the first row of a product only, so that a column can be added up.
  assert.deepEqual(numbers(of(rows, done)), [['MOVE001', 'L1', '12', '6', '6', '0', 'Lost'], ['MOVE001', "'=L2", '', '4', '3', '1', 'Lost']]);
  assert.deepEqual(numbers(of(rows, asked)), [['MOVE002', '', '2', '', '', '', '']]);
  const [first] = of(rows, done);
  assert.deepEqual([first.Status, first.From, first.To, first.Expiry, first.Note, first['Requested by'], first['Sent by'], first['Received by']],
    ['Received', 'Store A', 'Store B', GOOD, "'=1+1", 'staff-b2', 'staff-a', 'staff-b']);
  assert.match(first['Sent on'], new RegExp(`^${TODAY} \\d\\d:\\d\\d$`));
});

test('the number sent is left out until the count, for everybody who does not send', async () => {
  assert.deepEqual(numbers(of(await csv('a'), away)), [['MOVE002', 'L1', '', '7', '', '', '']]);
  for (const who of ['b', 'admin', 'boss']) assert.deepEqual(numbers(of(await csv(who), away)), [['MOVE002', '', '', '', '', '', '']], who);
  k.saved(await k.receive(away, [[q, 7]]));
  for (const who of ['b', 'admin']) assert.deepEqual(numbers(of(await csv(who), away)), [['MOVE002', 'L1', '', '7', '7', '0', '']], who);
});

test('the filters and the site rules of the Transfers page', async () => {
  assert.deepEqual([...new Set((await csv('admin', '?status=requested,declined')).map((r) => r.Transfer))], [String(asked)]);
  assert.equal((await csv('admin', `?location_id=${storeB}&status=received`)).length, 3);
  const none = await get('admin', '?status=declined');
  assert.match(none.text, /^Transfer,Status,/);
  assert.match(none.headers.get('content-disposition'), /filename="transfers\.csv"/);
  assert.match((await get('b')).headers.get('content-disposition'), /filename="transfers-Store-B\.csv"/);
  k.no(await get('a', `?location_id=${storeB}`), 403, 'LOCATION_FORBIDDEN');
  assert.equal((await k.t.call(null, 'GET', '/export/transfers')).status, 401);
  for (const query of ['?status=gone', '?format=pdf', '?location_id=x', '?status=short&status=received']) assert.equal((await get('admin', query)).status, 400, query);
});

test('a period: the days in Manila on which they were sent, or asked for while nothing was sent; the same on the page', async () => {
  const at = (id, column, time) => k.db.query(`UPDATE invex.transfers SET ${column} = $2 WHERE id = $1`, [id, time]);
  const { rows: [before] } = await k.db.query('SELECT sent_at FROM invex.transfers WHERE id = $1', [done]);
  const { rows: [open] } = await k.db.query('SELECT requested_at FROM invex.transfers WHERE id = $1', [asked]);
  await at(done, 'sent_at', '2026-03-10T00:00:00+08'); // asked for today: the day it was sent counts
  await at(asked, 'requested_at', '2026-03-11T23:59:00+08');
  for (const [query, wanted] of [['from=2026-03-10&to=2026-03-10', [done]], ['from=2026-03-11&to=2026-03-11', [asked]], ['from=2026-03-10&to=2026-03-11', [asked, done]],
    ['to=2026-03-09', []], ['from=2026-03-12', [away]], ['from=2026-03-10&to=2026-03-11&status=received', [done]]]) {
    assert.deepEqual([...new Set((await csv('admin', `?${query}`)).map((r) => Number(r.Transfer)))], wanted, query);
    const list = (await k.t.call(k.token.admin, 'GET', `/transfers?${query}`)).body;
    assert.deepEqual([list.data.map((t) => t.id), list.total], [wanted, wanted.length], query);
  }
  for (const query of ['?from=2026-02-30', '?to=soon', '?from=1999-01-01']) assert.equal((await get('admin', query)).status, 400, query);
  await at(done, 'sent_at', before.sent_at);
  await at(asked, 'requested_at', open.requested_at);
});

test('more than fit in a file: a shorter period does', async () => {
  await k.db.query(`INSERT INTO invex.transfers (from_location_id, to_location_id, status, requested_by, requested_at)
    SELECT $1, $2, 'requested', $3, '2026-04-01T12:00:00+08'::timestamptz + make_interval(days => n % 2) FROM generate_series(1, 5001) n`, [storeA, storeB, k.ids.admin]);
  const r = await get('admin');
  k.no(r, 400, 'TOO_MANY_ROWS');
  assert.equal(r.body.message, 'That is more than 5,000 transfers. Choose a shorter period.');
  assert.equal((await get('admin', '?from=2026-04-01&to=2026-04-01')).status, 200);
  await k.db.query(`DELETE FROM invex.transfers WHERE requested_at BETWEEN '2026-04-01' AND '2026-04-03'`);
});

test('a formula somebody typed is text in Excel too', async () => {
  const res = await k.t.page('/api/export/transfers?format=xlsx', { headers: { Authorization: `Bearer ${k.token.admin}` } });
  assert.match(res.headers.get('content-disposition'), /filename="transfers\.xlsx"/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const cells = [];
  book.worksheets[0].eachRow((r) => r.eachCell((cell) => cells.push(cell)));
  assert.ok(cells.some((cell) => cell.value === '=1+1') && cells.some((cell) => cell.value === '=L2'));
  assert.ok(cells.every((cell) => cell.type !== ExcelJS.ValueType.Formula));
});

test('sites side by side: how many counts matched, transfers with missing pieces, and everything written off', async () => {
  const sites = async (days = 7) => new Map((await k.t.call(k.token.admin, 'GET', `/reports/site-comparison?days=${days}`)).body.data.sites.map((s) => [s.location_id, s]));
  const pick = (s) => [s.counts, s.counts_matched, s.transfers, s.transfers_short, s.written_off];
  // Both sites have both transfers; the piece that was lost on the way left the stock of the one that sent it.
  assert.deepEqual([pick((await sites()).get(storeA)), pick((await sites()).get(storeB))], [[0, 0, 2, 1, 1], [0, 0, 2, 1, 0]]);

  const [one, two, three, four] = [await k.product(30), await k.product(30), await k.product(30), await k.product(30)];
  await k.count([[one, 30]]);
  const small = await k.count([[two, 29]]);
  await k.count([[three, 5]]); // waits for an admin: a difference all the same
  const undone = await k.count([[four, 28]]);
  assert.equal(k.short(small), 'corrected 29 of 30');
  assert.deepEqual(pick((await sites()).get(storeA)).slice(0, 2), [4, 1]);
  assert.equal((await k.undo('a', undone.record.undo)).status, 200);
  assert.deepEqual(pick((await sites()).get(storeA)).slice(0, 2), [3, 1], 'one that was undone does not count');

  k.saved(await k.move('stock_out', [[p, 2]], { reason: 'damaged', by: 'admin' }));
  k.saved(await k.move('stock_out', [[await k.product({ L0: [5, OLD] }), 3]], { reason: 'expired', by: 'admin' }));
  await k.move('stock_out', [[p, 1]], { reason: 'damaged' }); // waits: nothing left the stock
  const now = (await sites()).get(storeA);
  assert.equal(now.written_off, 6);
  const totals = (await k.t.call(k.token.admin, 'GET', '/reports/write-offs?months=1')).body.data;
  assert.equal(now.written_off, totals.filter((r) => r.location_id === storeA).reduce((sum, r) => sum + r.pieces, 0), 'the same as in the totals by month');

  // Midnight in Manila six days ago is in, a minute earlier is not.
  const move = (minutes) => k.db.query(`UPDATE invex.transfers SET received_at = ($1 || 'T00:00:00+08:00')::timestamptz - make_interval(mins => $2) WHERE id = $3`, [addDays(TODAY, -6), minutes, done]);
  await move(0);
  assert.deepEqual(pick((await sites()).get(storeB)).slice(2, 4), [2, 1]);
  await move(1);
  assert.deepEqual([pick((await sites()).get(storeB)).slice(2, 4), pick((await sites(30)).get(storeB)).slice(2, 4)], [[1, 0], [2, 1]]);

  // One that was taken back is no transfer of its own.
  assert.equal((await k.step('admin', away, 'reverse', { reason: 'x' })).status, 200);
  assert.deepEqual(pick((await sites()).get(storeB)).slice(2, 4), [1, 0]);
});
