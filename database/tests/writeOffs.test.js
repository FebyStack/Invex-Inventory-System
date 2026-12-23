// Expired lots that are still in stock, and what was lost each month. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, TODAY, GOOD, OLD, addDays } = require('./countKit');

let k;
before(async () => { k = await countKit(); });
after(() => k?.t.stop());
const MONTH = TODAY.slice(0, 7);

const expired = async (who, query = '') => (await k.t.call(k.token[who], 'GET', `/batches/expired${query}`)).body.data;
const totals = async (who = 'admin', query = '') => {
  const r = await k.t.call(k.token[who], 'GET', `/reports/write-offs${query}`);
  assert.equal(r.status, 200, r.text);
  return r.body.data;
};
const sum = (rows, reason, location_id, month = MONTH) => rows.filter((r) => r.reason === reason && r.location_id === location_id && r.month === month).map((r) => [r.pieces, r.records])[0] ?? [0, 0];

test('the expired lots of a site, with what is left to report', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product({ L1: [8, OLD], L2: [5, addDays(TODAY, -30)], L3: [4, GOOD], L4: [0, OLD], L5: [3, TODAY] });
  const q = await k.product({ B1: [2, OLD] }, { site: storeB });
  const mine = (list) => list.filter((b) => [p, q].includes(b.product_id)).map((b) => [b.batch_no, b.expiry, b.quantity, b.reported, b.left]);
  assert.deepEqual(mine(await expired('a')), [['L2', addDays(TODAY, -30), 5, 0, 5], ['L1', OLD, 8, 0, 8]]);
  assert.deepEqual(mine(await expired('admin')).length, 3);
  assert.deepEqual(mine(await expired('admin', `?location_id=${storeB}`)), [['B1', OLD, 2, 0, 2]]);
  k.no(await k.t.call(k.token.a, 'GET', `/batches/expired?location_id=${storeB}`), 403, 'LOCATION_FORBIDDEN');
  assert.equal((await k.t.call(null, 'GET', '/batches/expired')).status, 401);
  // "Record as expired": the whole lot, by staff an admin looks at it.
  const lot = (await expired('a')).find((b) => b.product_id === p && b.batch_no === 'L1');
  const sent = await k.move('stock_out', [[p, 3, { batch_id: lot.id }]], { reason: 'expired' });
  assert.equal(sent.status, 'review');
  assert.deepEqual(mine(await expired('a')), [['L2', addDays(TODAY, -30), 5, 0, 5], ['L1', OLD, 8, 3, 5]]);
  await k.right(p, 20);
  await k.decide((await k.waiting(p, 'write_off'))[0].id, { action: 'approve' });
  assert.deepEqual(mine(await expired('a')), [['L2', addDays(TODAY, -30), 5, 0, 5], ['L1', OLD, 5, 0, 5]]);
  k.saved(await k.move('stock_out', [[p, 5, { batch_id: lot.id }]], { reason: 'expired', by: 'admin' }));
  assert.deepEqual(mine(await expired('a')), [['L2', addDays(TODAY, -30), 5, 0, 5]]);
  await k.right(p, 12);
  assert.deepEqual(sum(await totals(), 'expired', storeA), [8, 2]);
  assert.equal(storeA, (await expired('a'))[0].location_id);
});

test('a month: damaged, expired and lost on the way, by site', async () => {
  const { storeA, storeB } = k.ids;
  const was = await totals();
  const p = await k.product({ L1: [40, GOOD] });
  const q = await k.product({ L1: [10, GOOD] }, { site: storeB });
  k.saved(await k.move('stock_out', [[p, 4]], { reason: 'damaged', by: 'admin' }));
  k.saved(await k.move('stock_out', [[q, 2]], { reason: 'damaged', by: 'admin', site: storeB }));
  await k.move('stock_out', [[p, 9]], { reason: 'damaged' }); // waits: nothing is lost yet
  const undone = k.saved(await k.move('stock_out', [[p, 6]], { reason: 'damaged', by: 'admin' }));
  assert.equal((await k.undo('admin', undone.undo, 'wrong')).status, 200);
  k.saved(await k.move('stock_out', [[p, 1]], { reason: 'used' }));
  const by = (rows, reason, at) => sum(rows, reason, at)[0] - sum(was, reason, at)[0];
  assert.deepEqual([by(await totals(), 'damaged', storeA), by(await totals(), 'damaged', storeB)], [4, 2]);

  // 10 are sent, 7 arrive. Two different answers for the missing ones; only the lost ones are a loss, at the site that sent them.
  const { id } = k.saved(await k.send([[p, 10]]));
  await k.receive(id, [[p, 7]]);
  const [here, there] = [await k.stock(p, storeA), await k.stock(p, storeB)];
  const lots = [await k.lots(p, storeA), await k.lots(p, storeB)];
  assert.deepEqual(sum(await totals(), 'lost', storeA), [0, 0]);
  const done = await k.step('admin', id, 'resolve', { items: [{ product_id: p, outcome: 'lost' }], reason: 'Not in the car' });
  assert.equal(done.status, 200, done.text);
  const rows = await totals();
  assert.deepEqual([sum(rows, 'lost', storeA), sum(rows, 'lost', storeB)], [[3, 1], [0, 0]]);
  assert.deepEqual([await k.stock(p, storeA), await k.stock(p, storeB)], [here, there], 'the stock does not move again');
  assert.deepEqual([await k.lots(p, storeA), await k.lots(p, storeB)], lots);
  await k.whole(p, -5);
  await k.right(p, here);
  await k.right(p, there, storeB);
  const again = k.saved(await k.send([[p, 5]]));
  await k.receive(again.id, [[p, 3]]);
  await k.step('admin', again.id, 'resolve', { items: [{ product_id: p, outcome: 'returned' }], reason: 'Left here' });
  assert.deepEqual(sum(await totals(), 'lost', storeA), [3, 1], 'pieces that came back are no loss');

  // By the month of the decision, in Manila.
  await k.rows(`UPDATE invex.transfer_items SET resolved_at = date_trunc('month', now() AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila' - INTERVAL '1 minute' WHERE missing_outcome = 'lost'`);
  const last = addDays(`${MONTH}-01`, -1).slice(0, 7);
  const moved = await totals();
  assert.deepEqual([sum(moved, 'lost', storeA), sum(moved, 'lost', storeA, last)], [[0, 0], [3, 1]]);
  assert.deepEqual(moved.map((r) => r.month), moved.map((r) => r.month).sort().reverse(), 'the newest month first');
  assert.deepEqual(Object.keys(moved[0]).sort(), ['location_id', 'location_name', 'month', 'pieces', 'reason', 'records']);
  assert.equal((await totals('admin', '?months=1')).some((r) => r.month === last), false);
  assert.ok((await totals('admin', `?location_id=${storeB}`)).every((r) => r.location_id === storeB));
});

test('who may see the totals, and for how long back', async () => {
  for (const who of ['admin', 'boss']) await totals(who);
  k.no(await k.t.call(k.token.a, 'GET', '/reports/write-offs'), 403, 'NOT_ALLOWED');
  assert.equal((await k.t.call(null, 'GET', '/reports/write-offs')).status, 401);
  for (const bad of ['0', '25', 'x', '1.5']) assert.equal((await k.t.call(k.token.admin, 'GET', `/reports/write-offs?months=${bad}`)).status, 400, bad);
});
