// Read function tests (migration 016): each function against the seed, including the edge cases the API relies on.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, seed, connect, setLevels } = require('./setup');

let db;
let ids;

before(async () => {
  rebuild();
  db = await connect();
  ids = await seed(db);
});
after(() => db?.end());

// Each test runs in a transaction that is rolled back, so every test starts from the seed.
const it = (name, fn) => test(name, async () => {
  await db.query('BEGIN');
  try {
    await fn();
  } finally {
    await db.query('ROLLBACK');
  }
});

const rows = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => Object.values((await rows(sql, params))[0])[0];

it('fn_get_available_stock returns what is on hand, 0 where there is no stock row', async () => {
  assert.equal(await one('SELECT invex.fn_get_available_stock($1, $2)', [ids.widget, ids.storeA]), 10);
  assert.equal(await one('SELECT invex.fn_get_available_stock($1, $2)', [ids.widget, ids.storeB]), 0);
  assert.equal(await one('SELECT invex.fn_get_available_stock($1, $2)', [-1, -1]), 0);
});

it('fn_get_low_stock lists stocked products at or below their low level, worst first, by location', async () => {
  await setLevels(db, [ids.widget, ids.gadget], 8);

  // Widget 10 > 8 is fine; gadget 5 <= 8 is low; empty has no levels.
  const all = await rows('SELECT product_id, current_stock, low_level, fill_level FROM invex.fn_get_low_stock(NULL)');
  assert.deepEqual(all, [{ product_id: ids.gadget, current_stock: 5, low_level: 8, fill_level: 16 }]);
  assert.deepEqual(await rows('SELECT product_id FROM invex.fn_get_low_stock($1)', [ids.storeB]), []);

  await setLevels(db, ids.widget, 12);
  // Gadget is 3 short, widget 2 short: gadget first.
  const order = (await rows('SELECT product_id FROM invex.fn_get_low_stock($1)', [ids.storeA])).map((r) => r.product_id);
  assert.deepEqual(order, [ids.gadget, ids.widget]);
});

it('fn_get_expiring_batches keeps expired and in-window batches, drops later and deleted ones', async () => {
  const add = (batch, days, qty) => db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                                              VALUES ($1, $2, $3, $4, CURRENT_DATE + $5::int)`,
  [ids.gadget, ids.storeA, batch, qty, days]);
  await add('OLD', -3, 1);
  await add('SOON', 5, 2);
  await add('EMPTY', 6, 0);
  await add('LATER', 60, 2);

  const got = await rows(`SELECT batch_no, quantity, days_until_expiry, today = CURRENT_DATE AS today_ok
                          FROM invex.fn_get_expiring_batches(30, $1) WHERE product_id = $2`, [ids.storeA, ids.gadget]);
  assert.deepEqual(got, [
    { batch_no: 'OLD', quantity: 1, days_until_expiry: -3, today_ok: true },
    { batch_no: 'SOON', quantity: 2, days_until_expiry: 5, today_ok: true },
    { batch_no: 'EMPTY', quantity: 0, days_until_expiry: 6, today_ok: true },
  ]);

  await db.query(`UPDATE invex.product_batches SET is_deleted = TRUE WHERE batch_no = 'SOON'`);
  assert.equal(await one(`SELECT count(*)::int FROM invex.fn_get_expiring_batches(30, $1) WHERE product_id = $2`,
    [ids.storeA, ids.gadget]), 2);
  assert.equal(await one(`SELECT count(*)::int FROM invex.fn_get_expiring_batches(30, $1) WHERE product_id = $2`,
    [ids.storeB, ids.gadget]), 0);
});

it('only the app\'s login may run the read functions; the Ask login and Supabase API roles may not', async () => {
  const callable = await rows(`SELECT r.rolname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                                CROSS JOIN pg_roles r
                                WHERE n.nspname = 'invex'
                                  AND p.proname IN ('fn_get_available_stock', 'fn_get_low_stock',
                                                    'fn_get_expiring_batches')
                                  AND r.rolname IN ('invex_ask_reader', 'anon', 'authenticated')
                                  AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`);
  assert.deepEqual(callable, []);
});

it('no function of the schema may be run by just anybody', async () => {
  // A new function may be run by every login until its migration takes that away.
  assert.deepEqual(await rows(`
    SELECT p.oid::regprocedure::text AS may_be_run_by_anybody FROM pg_proc p
     WHERE p.pronamespace = 'invex'::regnamespace
       AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
     ORDER BY 1`), []);
  // Ask's own login has the one its views need.
  assert.deepEqual(await rows(`
    SELECT p.oid::regprocedure::text AS name FROM pg_proc p
     WHERE p.pronamespace = 'invex'::regnamespace AND has_function_privilege('invex_ask_reader', p.oid, 'EXECUTE')`),
  [{ name: 'fn_product_label(character varying,character varying)' }].map(({ name }) => ({ name: `invex.${name}` })));
});
