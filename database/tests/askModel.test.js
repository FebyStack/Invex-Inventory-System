// backend/models/askModel.js against the throwaway test database. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { DB, rebuild, seed, connect } = require('./setup');
const { arrange } = require('./askFixture');

// Point the backend's pool at invex_test. Values already in process.env win over backend/.env (Supabase).
Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test',
});
const { pool } = require('../../backend/src/config/db');
const model = require('../../backend/models/askModel');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

let db;
let ids;

before(async () => {
  rebuild();
  db = await connect();
  ids = await arrange(db, await seed(db));
});
after(async () => {
  await db?.end();
  await pool.end();
});

const keys = (rows) => Object.keys(rows[0]).sort();
const skus = (rows) => rows.map((r) => r.sku);
const names = (rows) => rows.map((r) => r.product_name);

test('every function returns exactly its listed keys', async () => {
  const cases = [
    [model.findLocations('store a'), ['code', 'id', 'name']],
    [model.findProducts('widget', null), ['id', 'name', 'sku']],
    [model.stockOfProduct(ids.widget, null), ['expired', 'location_name', 'low_level', 'on_hand', 'product_name', 'sku']],
    [model.expiringBatches({ days: 30, locationId: null }),
      ['batch_no', 'days_until_expiry', 'expiry_date', 'location_name', 'product_name', 'quantity', 'sku']],
    [model.productMovements({ productId: ids.widget, days: 30, locationId: null }),
      ['location_name', 'movement_date', 'product_name', 'quantity_change', 'sku', 'source_type']],
    [model.orders({ days: 30, locationId: null }),
      ['destination_location_name', 'item_count', 'order_date', 'order_type', 'reference_no',
        'source_location_name', 'total_quantity']],
    [model.topMovers({ direction: 'fast', days: 30, locationId: null, limit: 10 }),
      ['location_name', 'on_hand', 'product_name', 'sku', 'units_out']],
    [model.recentActivity({ days: 30, limit: 20, locationId: null }),
      ['action', 'created_at', 'entity_id', 'entity_type', 'location_name', 'username']],
    [model.auditChanges({ days: 7, limit: 20 }), ['action', 'changed_at', 'changed_by_name', 'record_id', 'table_name']],
  ];
  for (const [pending, expected] of cases) {
    const rows = await pending;
    assert.ok(rows.length > 0);
    assert.deepEqual(keys(rows), expected);
  }
});

test('findLocations matches name or code, any case', async () => {
  assert.equal((await model.findLocations('store a')).length, 1);
  assert.deepEqual((await model.findLocations('B')).map((r) => r.name), ['Store B']);
  assert.deepEqual(await model.findLocations('nowhere'), []);
});

test('listLocationNames gives one name or all sorted', async () => {
  assert.deepEqual(await model.listLocationNames(ids.storeA), ['Store A']);
  assert.deepEqual(await model.listLocationNames(null), ['Store A', 'Store B']);
});

test('findProducts is limited to the location', async () => {
  const rows = await model.findProducts('widget', ids.storeA);
  assert.deepEqual(rows.map((r) => [r.name, r.sku]), [['WIDGET', 'W-1']]);
});

test('findProducts for all locations sees every product', async () => {
  assert.deepEqual((await model.findProducts('widget', null)).map((r) => r.name), ['WIDGET', 'WIDGET PRO']);
  assert.deepEqual((await model.findProducts('wp-1', null)).map((r) => r.name), ['WIDGET PRO']);
});

test('findProducts treats wildcards as text', async () => {
  for (const text of ['%', '_', '', '   ']) assert.deepEqual(await model.findProducts(text, null), [], JSON.stringify(text));
});

test('findProducts returns at most 6', async () => {
  const [{ id: category }] = (await db.query('SELECT id FROM invex.categories LIMIT 1')).rows;
  try {
    for (let n = 1; n <= 8; n++) {
      await db.query(`INSERT INTO invex.products (name, sku, category_id, unit_price) VALUES ($1, $1, $2, 1)`, [`BULK ${n}`, category]);
    }
    assert.equal((await model.findProducts('bulk', null)).length, 6);
  } finally {
    await db.query(`DELETE FROM invex.product_stock WHERE product_id IN (SELECT id FROM invex.products WHERE name LIKE 'BULK %')`);
    await db.query(`DELETE FROM invex.products WHERE name LIKE 'BULK %'`);
  }
});

test('stockOfProduct is scoped', async () => {
  const one = await model.stockOfProduct(ids.widget, ids.storeA);
  assert.equal(one.length, 1);
  assert.equal(one[0].on_hand, 10);
  assert.equal((await model.stockOfProduct(ids.widget, null)).length, 2);
});

test('stockOfProduct counts the expired pieces of that site, today not included', async () => {
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'LOT-GONE', 2, (now() AT TIME ZONE 'Asia/Manila')::date - 1), ($1, $2, 'LOT-TODAY', 3, (now() AT TIME ZONE 'Asia/Manila')::date)`, [ids.widget, ids.storeA]);
  const rows = await model.stockOfProduct(ids.widget, null);
  await db.query(`DELETE FROM invex.product_batches WHERE batch_no IN ('LOT-GONE', 'LOT-TODAY')`);
  assert.deepEqual(rows.map((r) => r.expired).sort(), [0, 2]);
});

test('expiringBatches: expiring is upcoming only (any quantity), expired is past expiry with stock, newest first', async () => {
  await db.query(`INSERT INTO invex.product_batches (product_id, location_id, batch_no, quantity, expiry_date)
                  VALUES ($1, $2, 'LOT-GONE', 0, CURRENT_DATE - 40), ($1, $2, 'LOT-STALE', 2, CURRENT_DATE - 40),
                         ($1, $2, 'LOT-RECENT', 1, CURRENT_DATE - 3)`, [ids.widget, ids.storeA]);
  const rows = await model.expiringBatches({ days: 30, locationId: ids.storeA });
  const lots = rows.map((r) => r.batch_no);
  const expired = await model.expiringBatches({ days: null, locationId: ids.storeA, status: 'expired' });
  const recent = await model.expiringBatches({ days: 10, locationId: ids.storeA, status: 'expired' });
  const elsewhere = await model.expiringBatches({ days: null, locationId: ids.storeB, status: 'expired' });
  await db.query(`DELETE FROM invex.product_batches WHERE batch_no IN ('LOT-GONE', 'LOT-STALE', 'LOT-RECENT')`);
  assert.ok(lots.includes('LOT-SOON'));
  assert.ok(lots.includes('LOT-EMPTY')); // upcoming, recorded quantity 0: still expiring
  assert.ok(!lots.includes('LOT-GONE') && !lots.includes('LOT-STALE') && !lots.includes('LOT-RECENT')); // already expired
  assert.deepEqual(expired.map((r) => r.batch_no), ['LOT-RECENT', 'LOT-STALE']); // empty LOT-GONE left out; newest first
  assert.ok(expired.every((r) => r.days_until_expiry < 0 && r.quantity > 0));
  assert.deepEqual(recent.map((r) => r.batch_no), ['LOT-RECENT']); // expired within the last 10 days
  assert.ok(elsewhere.every((r) => r.location_name !== 'Store A')); // location scope
  assert.ok(!lots.includes('LOT-1'));
  const soon = rows.find((r) => r.batch_no === 'LOT-SOON');
  assert.equal(soon.days_until_expiry, 5);
  assert.match(soon.expiry_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(soon.sku, 'G-1');
});

test('productMovements is scoped and windowed', async () => {
  const rows = await model.productMovements({ productId: ids.widget, days: 30, locationId: ids.storeA });
  assert.ok(rows.some((r) => r.quantity_change === -28));
  assert.ok(rows.every((r) => r.location_name === 'Store A'));
  assert.ok(rows.every((r) => r.sku === 'W-1'));
  const recent = await model.productMovements({ productId: ids.widget, days: 5, locationId: ids.storeA });
  assert.ok(!recent.some((r) => r.quantity_change === -28));
});

test('orders are scoped by source or destination', async () => {
  const rows = await model.orders({ days: 30, locationId: ids.storeA });
  assert.deepEqual([...new Set(rows.map((r) => r.order_type))].sort(), ['IN', 'OUT', 'TRANSFER']);
  assert.equal((await model.orders({ type: 'IN', days: 30, locationId: ids.storeA })).length, 1);
  const transfer = rows.find((r) => r.order_type === 'TRANSFER');
  assert.deepEqual([transfer.source_location_name, transfer.destination_location_name, transfer.item_count, transfer.total_quantity],
    ['Store A', 'Store B', 1, 2]);
});

test('orders never return notes, supplier or a user name', async () => {
  const json = JSON.stringify(await model.orders({ days: 30, locationId: null }));
  for (const secret of ['secret-note', 'ACME-SUPPLIER', 'Test User', 'tester']) assert.ok(!json.includes(secret), secret);
});

test('topMovers maps direction to the function', async () => {
  const fast = await model.topMovers({ direction: 'fast', days: 30, locationId: null, limit: 10 });
  assert.equal(fast[0].product_name, 'WIDGET');
  assert.equal(fast[0].units_out, 28);
  const slow = await model.topMovers({ direction: 'slow', days: 30, locationId: null, limit: 10 });
  assert.equal(slow[0].units_out, 0);
});

test('fast movers drop products that sold nothing, slow movers keep them', async () => {
  const fast = await model.topMovers({ direction: 'fast', days: 30, locationId: null, limit: 20 });
  assert.ok(fast.length > 0 && fast.every((r) => r.units_out > 0));
  const slow = await model.topMovers({ direction: 'slow', days: 30, locationId: null, limit: 20 });
  assert.ok(slow.some((r) => r.units_out === 0));
});

test('recentActivity filters by action and days', async () => {
  const rows = await model.recentActivity({ action: 'STOCK_OUT', days: 7, limit: 20, locationId: null });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.username === 'staffa'));
  assert.deepEqual(await model.recentActivity({ action: 'NO_SUCH_ACTION', days: 7, limit: 20, locationId: null }), []);
  assert.equal((await model.recentActivity({ action: 'STOCK_OUT', days: 90, limit: 20, locationId: null })).length, 3);
});

test('recentActivity is limited to a location', async () => {
  const all = await model.recentActivity({ days: 7, limit: 20, locationId: null });
  assert.ok(all.some((r) => r.location_name === 'Store B'));
  const rows = await model.recentActivity({ days: 7, limit: 20, locationId: ids.storeA });
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.location_name === 'Store A'));
});

test('auditChanges filters by table and action', async () => {
  const rows = await model.auditChanges({ table: 'products', action: 'UPDATE', days: 7, limit: 20 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].changed_by_name, 'Test User');
  assert.ok(!('old_data' in rows[0]));
});

test('normalizeQuestion ignores case, punctuation and spacing', () => {
  assert.equal(model.normalizeQuestion('  Pila PAY  stock, sa Widget?! '), 'pila pay stock sa widget');
  assert.equal(model.normalizeQuestion('???'), '');
  assert.equal(model.normalizeQuestion('😀'), '');
});

const entry = (norm, extra = {}) => ({
  norm, question: `Q ${norm}`, tool: 'stock_of_product', params: { product: 'widget', n: 1 }, rowsHash: 'a'.repeat(64),
  answer: 'ok', ...extra,
});
const historyCount = async (user) => Number((await db.query(
  'SELECT count(*) FROM invex.ask_history WHERE user_id = $1', [user])).rows[0].count);

test('remember then getRemembered round-trips', async () => {
  await model.remember(ids.staffa, entry('pila stock'));
  const got = await model.getRemembered(ids.staffa, 'pila stock');
  assert.deepEqual(got, { tool: 'stock_of_product', params: { product: 'widget', n: 1 }, rows_hash: 'a'.repeat(64), answer: 'ok' });

  await model.remember(ids.staffa, entry('pila stock', { answer: 'changed' }));
  assert.equal((await model.getRemembered(ids.staffa, 'pila stock')).answer, 'changed');
  const { rows } = await db.query(
    "SELECT use_count FROM invex.ask_history WHERE user_id = $1 AND question_norm = 'pila stock'", [ids.staffa]);
  assert.deepEqual(rows.map((r) => r.use_count), [2]);
});

test('history is per user', async () => {
  await model.remember(ids.staffa, entry('private question'));
  assert.equal(await model.getRemembered(ids.admin, 'private question'), null);
});

test('history keeps the 50 newest', async () => {
  for (let n = 1; n <= 55; n++) await model.remember(ids.nolocation, entry(`question ${n}`));
  assert.equal(await historyCount(ids.nolocation), 50);
  for (let n = 1; n <= 5; n++) assert.equal(await model.getRemembered(ids.nolocation, `question ${n}`), null);
  assert.notEqual(await model.getRemembered(ids.nolocation, 'question 6'), null);
});

test('recentQuestions returns the newest five', async () => {
  for (let n = 1; n <= 7; n++) await model.remember(ids.admin, entry(`recent ${n}`));
  assert.deepEqual(await model.recentQuestions(ids.admin), ['Q recent 7', 'Q recent 6', 'Q recent 5', 'Q recent 4', 'Q recent 3']);
});

test('no function returns more than 51 rows', async () => {
  try {
    for (let n = 0; n < 60; n++) {
      const { rows: [{ id }] } = await db.query(
        `INSERT INTO invex.orders (order_type, source_location_id, user_id, reference_no) VALUES ('OUT', $1, $2, $3) RETURNING id`,
        [ids.storeA, ids.user, `BULK-${n}`]);
      await db.query('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 1, 10)', [id, ids.widget]);
    }
    assert.equal((await model.orders({ days: 30, locationId: null })).length, 51);
  } finally {
    await db.query(`DELETE FROM invex.order_items WHERE order_id IN (SELECT id FROM invex.orders WHERE reference_no LIKE 'BULK-%')`);
    await db.query(`DELETE FROM invex.orders WHERE reference_no LIKE 'BULK-%'`);
  }
});

test('topMovers keeps the best seller first', async () => {
  const fast = await model.topMovers({ direction: 'fast', days: 30, locationId: null, limit: 10 });
  const out = fast.map((r) => r.units_out);
  assert.deepEqual(out, [...out].sort((a, b) => b - a));
});

// ---- accuracy: typo-tolerant products, location shorthands, exact date ranges, retry ----

test('findProducts falls back to near spellings, inside the scope only', async () => {
  assert.deepEqual((await model.findProducts('gadgt', ids.storeA)).map((r) => [r.name, r.sku]), [['GADGET', 'G-1']]);
  assert.deepEqual((await model.findProducts('wdget', ids.storeA)).map((r) => r.name), ['WIDGET']);
  assert.deepEqual((await model.findProducts('W-C', ids.storeB)).map((r) => r.name), ['WIDGET']);
  assert.deepEqual((await model.findProducts('widgte pro', null)).map((r) => r.name), ['WIDGET PRO']);
  // WIDGET PRO is stocked at Store B only: a near spelling never reaches another branch.
  assert.deepEqual(await model.findProducts('widgte pro', ids.storeA), []);
  assert.deepEqual(await model.findProducts('widgte pr', ids.storeA), []);
  // Names of 6 letters or fewer allow one edit; longer names two.
  assert.deepEqual(await model.findProducts('gdgte', ids.storeA), []);
  assert.deepEqual((await model.findProducts('gidget', null)).map((r) => r.name).sort(), ['GADGET', 'WIDGET']);
  assert.deepEqual(await model.findProducts('zzzzzz', null), []);
});

test('two swapped letters count as one typo (Damerau-Levenshtein)', async () => {
  assert.deepEqual((await model.findProducts('gadegt', ids.storeA)).map((r) => r.name), ['GADGET']);
  assert.deepEqual((await model.findProducts('gadgte', ids.storeA)).map((r) => r.name), ['GADGET']);
  assert.deepEqual(await model.findProducts('gadgte', ids.storeB), []);
  assert.deepEqual(await model.findProducts('agdegt', ids.storeA), []);
});

const withLabs = async (fn) => {
  const add = async (name, code) => (await db.query(
    `INSERT INTO invex.locations (name, code, type) VALUES ($1, $2, 'store') RETURNING id`, [name, code])).rows[0].id;
  const labs = { lab1: await add('Laboratory 1', 'LB1'), lab2: await add('Laboratory 2', 'LB2'), cafe: await add('Cafeteria', 'CF') };
  try {
    await fn(labs);
  } finally {
    const all = Object.values(labs);
    await db.query('DELETE FROM invex.product_stock WHERE location_id = ANY($1)', [all]);
    await db.query('DELETE FROM invex.locations WHERE id = ANY($1)', [all]);
  }
};

test('findLocations understands shorthands, never picking one of several', async () => {
  await withLabs(async () => {
    const names = async (text) => (await model.findLocations(text)).map((r) => r.name).sort();
    for (const text of ['lab 2', 'lab2', 'Lab 2', 'LAB-2', 'labratory 2']) assert.deepEqual(await names(text), ['Laboratory 2'], text);
    assert.deepEqual(await names('lab'), ['Laboratory 1', 'Laboratory 2']);
    for (const text of ['cafe', 'caf', 'Cafeteria']) assert.deepEqual(await names(text), ['Cafeteria'], text);
    assert.deepEqual(await names('store'), ['Store A', 'Store B']);
    for (const text of ['lab 3', 'la', 'cafx 2']) assert.deepEqual(await names(text), [], text);
  });
});

test('orders and productMovements take an exact Manila date range', async () => {
  const { rows: [{ from, to }] } = await db.query(
    `SELECT to_char((now() AT TIME ZONE 'Asia/Manila')::date - 3, 'YYYY-MM-DD') AS from,
            to_char((now() AT TIME ZONE 'Asia/Manila')::date - 2, 'YYYY-MM-DD') AS to`);
  const rows = await model.orders({ from, to, locationId: ids.storeA });
  assert.deepEqual(rows.map((r) => r.order_type).sort(), ['OUT', 'TRANSFER']);
  assert.deepEqual(await model.orders({ from: to, to, type: 'OUT', locationId: ids.storeA }), []);
  const moves = await model.productMovements({ productId: ids.empty, from, to, locationId: ids.storeA });
  assert.deepEqual(moves.map((r) => r.quantity_change), [-20]);
  assert.deepEqual(await model.productMovements({ productId: ids.empty, from: to, to, locationId: ids.storeA }), []);
});

test('forget deletes and returns the remembered pick', async () => {
  await model.remember(ids.staffa, entry('to forget'));
  assert.deepEqual(await model.forget(ids.staffa, 'to forget'), { tool: 'stock_of_product', params: { product: 'widget', n: 1 } });
  assert.equal(await model.getRemembered(ids.staffa, 'to forget'), null);
  assert.equal(await model.forget(ids.staffa, 'to forget'), null);
});
