// Migration 028 on a database that already holds counts. Run: pnpm test
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration } = require('./setup');
const { isSmall } = require('../../backend/services/countService');

const FILE = '028_count_between.sql';
let db; let ids;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const add = async (counted, stock, reported, status = 'matched') => (await rows(
  `INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, reported, status, counted_by) VALUES ($1, $2, now(), $3, $4, $5, $6, $7) RETURNING id, expected, difference`,
  [ids.storeA, ids.gadget, counted, stock, reported, status, ids.admin]))[0];

test('counts from before keep what they said, also when it runs twice', async () => {
  rebuild({ upTo: '027' });
  db = await connect();
  ids = await seed(db);
  await add(60, 100, 50);
  await add(98, 100, 5);
  await add(40, 100, 50, 'corrected');
  await add(90, 100, 0, 'waiting');
  await add(0, 3, 5);
  const now = () => rows('SELECT id, counted, stock, status, expected, difference FROM invex.counts ORDER BY id');
  // What is on a list stays there: today's until it is done, that of another day not.
  const task = (site, daysAgo, count = null) => rows(`INSERT INTO invex.count_tasks (location_id, day, product_id, count_id) VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date - $2::int, $3, $4)`, [site, daysAgo, ids.gadget, count]);
  await task(ids.storeA, 0, 1); await task(ids.storeA, 1); await task(ids.storeB, 0);
  const open = async () => (await rows('SELECT location_id FROM invex.open_counts')).map((o) => o.location_id);
  assert.deepEqual(await open(), [ids.storeB]);
  const was = await now();
  assert.deepEqual(was.map((c) => c.difference), [0, 0, -10, -10, 0]);
  applyMigration(FILE);
  assert.deepEqual([await now(), await open()], [was, [ids.storeB]]);
  // Asked for, it is to be counted until a later count stands, and not while one waits.
  await rows(`UPDATE invex.count_tasks SET asked_at = now() - INTERVAL '1 day' WHERE location_id = $1 AND count_id IS NULL`, [ids.storeA]);
  assert.deepEqual(await open(), [ids.storeB]);
  await rows(`UPDATE invex.count_tasks SET asked_at = now() + INTERVAL '1 minute' WHERE asked_at IS NOT NULL`);
  assert.deepEqual(await open(), [ids.storeB], 'one waits');
  await rows(`UPDATE invex.counts SET status = 'approved' WHERE status = 'waiting'`);
  assert.deepEqual((await open()).sort(), [ids.storeA, ids.storeB].sort());
  applyMigration(FILE);
  assert.deepEqual((await open()).sort(), [ids.storeA, ids.storeB].sort());
  const again = await add(98, 100, 5);
  const reported = () => rows('SELECT id, reported FROM invex.counts ORDER BY id');
  const all = await reported();
  applyMigration(FILE);
  assert.deepEqual(await reported(), all);
  assert.deepEqual([again.expected, again.difference], [98, 0]);
});

test('between the two ends a count is right only close to one of them, by the limit of the server', async () => {
  const expected = async (counted, stock, reported) => (await rows('SELECT invex.fn_count_expected($1, $2, $3) AS n', [counted, stock, reported]))[0].n;
  for (const [stock, reported] of [[100, 5], [100, 50], [100, 100], [20, 5], [60, 20], [12, 9], [7, 0], [3, 5], [0, 0], [-4, 3], [2147483647, 100]]) {
    const low = Math.min(stock, Math.max(0, stock - reported));
    for (let counted = Math.max(0, low - 3); counted <= Math.min(2147483647, Math.max(0, stock) + 3); counted += 1) {
      const end = counted >= stock ? stock : counted <= low ? low : stock - counted < counted - low ? stock : low;
      const close = counted > low && counted < stock && [low, stock].some((one) => isSmall({ difference: counted - one, expected: one }));
      assert.equal(await expected(counted, stock, reported), close ? counted : end, `${counted} of ${stock}, ${reported} reported`);
    }
  }
});

after(() => db?.end());
