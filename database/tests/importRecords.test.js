// Pieces of an import, and the first stock of a product added by hand, come in as deliveries: in Records, with Undo, and seen by counts that
// arrive late. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, GOOD, LATER } = require('./countKit');
const { photos } = require('./photos');

let k; let category_id;
before(async () => { k = await countKit(); [{ id: category_id }] = await k.rows('SELECT min(id) AS id FROM invex.categories'); });
after(() => k?.t.stop());

const nameOf = async (p) => (await k.rows('SELECT name FROM invex.products WHERE id = $1', [p]))[0].name;
const row = (name, initial_quantity, more) => ({ name, initial_quantity, unit_price: 1, category_id, location_id: k.ids.storeA, ...more });
const commit = async (...rows) => {
  const r = await k.t.call(k.token.admin, 'POST', '/import/products/commit', { rows });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const check = async (text) => {
  const body = new FormData();
  body.append('file', new Blob([text]), 'p.csv');
  return (await k.t.page('/api/import/products', { method: 'POST', headers: { Authorization: `Bearer ${k.token.admin}` }, body })).json();
};
const moved = async (p, site = k.ids.storeA) => (await k.rows('SELECT COALESCE(sum(quantity_change), 0)::int AS n FROM invex.stock_movements WHERE product_id = $1 AND location_id = $2', [p, site]))[0].n;
const recordsOf = async (p) => (await k.t.call(k.token.admin, 'GET', '/records?limit=100')).body.data.filter((r) => r.items.some((i) => i.product_id === p));

test('an import is a delivery in Records and in the history, for products that exist and new ones', async () => {
  const there = await k.product(100);
  const lots = await k.product({ L1: [10, GOOD] });
  const done = await commit(row(await nameOf(there), 5), row(await nameOf(lots), 4, { expiry_date: LATER }), row('Importa', 7, { expiry_date: GOOD }), row('Importa plain', 0));
  const [, , fresh, none] = done.data.map((p) => p.id);
  await k.right(there, 105);
  await k.right(lots, 14);
  await k.right(fresh, 7);
  assert.deepEqual([await moved(there), await moved(lots), await moved(fresh), await moved(none)], [5, 4, 7, 0]);
  const [record, ...others] = await recordsOf(there);
  assert.deepEqual([record.kind, record.note, record.by, record.location_id, record.can_undo, others], ['stock_in', 'Import', 'manager', k.ids.storeA, true, []]);
  assert.deepEqual(record.items.map((i) => [i.product_id, i.quantity, i.expiry]), [[there, 5, null], [lots, 4, LATER], [fresh, 7, GOOD]]);
  assert.match(record.items[1].lot, /^INIT-/);
  assert.deepEqual(done.records, [{ kind: 'stock_in', id: record.id, reference_no: record.reference_no, location_id: k.ids.storeA, items: 3 }]);
  const { body: history } = await k.t.call(k.token.admin, 'GET', `/products/${there}/history?location_id=${k.ids.storeA}`);
  assert.deepEqual(history.data.map((m) => m.quantity_change), [5]);
  // Nothing came in: no record.
  assert.deepEqual((await commit(row('Importa plain', 0))).records, []);
});

test('it is undone like any delivery, unless some of it is used', async () => {
  const p = await k.product({ L1: [10, GOOD] });
  const { records: [record] } = await commit(row(await nameOf(p), 5, { expiry_date: LATER }));
  assert.equal((await k.undo('admin', record, 'wrong file')).status, 200);
  await k.right(p, 10);
  assert.equal(await moved(p), 0);
  const { records: [other], data: [{ id }] } = await commit(row('Importa used', 5));
  k.saved(await k.move('stock_out', [[id, 1]], { reason: 'used' }));
  const r = await k.undo('admin', other, 'wrong file');
  assert.deepEqual([r.status, r.body.code], [409, 'ALREADY_USED']);
  await k.right(id, 4);
});

test('a count from before the import that arrives after it is compared with what there was', async () => {
  for (const pieces of [5, 100]) {
    const p = await k.product(100);
    const made_at = new Date().toISOString();
    await new Promise((done) => { setTimeout(done, 20); });
    await commit(row(await nameOf(p), pieces));
    assert.equal(k.short(await k.count([[p, 100]], { live: false, made_at })), 'matched 100 of 100');
    await k.right(p, 100 + pieces);
  }
  // And one from after it.
  const p = await k.product(100);
  await commit(row(await nameOf(p), 5));
  assert.equal(k.short(await k.count([[p, 104]])), 'corrected 104 of 105');
});

test('one record for each site, and one Undo for it', async () => {
  const { storeA, storeB } = k.ids;
  const { data, records } = await commit(...Array.from({ length: 150 }, (_, i) => row(`Importa many ${i}`, 2)), row('Importa many 0', 3, { location_id: storeB }));
  assert.deepEqual(records.map((r) => [r.location_id, r.items]), [[storeA, 150], [storeB, 1]]);
  assert.deepEqual([await moved(data[0].id), await moved(data[149].id), await moved(data[0].id, storeB)], [2, 2, 3]);
  assert.equal((await k.undo('admin', records[0], 'wrong file')).status, 200);
  assert.deepEqual([await moved(data[0].id), await moved(data[149].id), await moved(data[0].id, storeB)], [0, 0, 3]);
  assert.equal((await k.rows('SELECT count(*)::int AS n FROM invex.vw_batch_drift'))[0].n, 0);
});

test('the first stock of a product added by hand is a delivery too', async () => {
  const add = async (more) => {
    const r = await k.t.call(k.token.admin, 'POST', '/products', { name: `By hand ${Math.random()}`, category_id, location_id: k.ids.storeA, unit_price: 1, photos: photos(), ...more });
    assert.equal(r.status, 201, r.text);
    return r.body.data.id;
  };
  for (const [more, line] of [[{ initial_quantity: 8, track_expiry: true, expiry_date: GOOD }, [8, GOOD]], [{ initial_quantity: 6, track_expiry: false }, [6, null]], [{ initial_quantity: 3, track_expiry: true }, [3, null]]]) {
    const p = await add(more);
    await k.right(p, line[0]);
    assert.equal(await moved(p), line[0]);
    const [record] = await recordsOf(p);
    assert.deepEqual([record.kind, record.note, record.items.map((i) => [i.quantity, i.expiry])], ['stock_in', 'First stock', [line]]);
    assert.equal((await k.undo('admin', record, 'wrong')).status, 200);
    await k.right(p, 0);
  }
  const none = await add({ track_expiry: true, expiry_date: GOOD });
  assert.deepEqual([await recordsOf(none), await k.lots(none, k.ids.storeA)], [[], []]);
  assert.equal((await k.rows('SELECT count(*)::int AS n FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [none, k.ids.storeA]))[0].n, 1, 'shown at the site as out of stock');
});

test('the check says which rows go to a product that exists, and how many it has', async () => {
  const { storeA, storeB } = k.ids;
  const p = await k.product(100);
  k.saved(await k.send([[p, 10]]));
  const name = await nameOf(p);
  const { data } = await check(`name,strength,initial_quantity,unit_price\n${name.toLowerCase()},,5,1\nImporta new,5 mg,5,1\n${name},,x,1\n`);
  assert.deepEqual(data[0].product, { id: p, name, strength: null, unit_of_measure: 'pcs', unit_price: 0, track_expiry: false, stock: { [storeA]: 90 }, levels: { low: { [storeA]: 0 }, fill: { [storeA]: 0 } } });
  assert.equal(data[1].product, null);
  assert.deepEqual([data[2].product.id, data[2].errors.length], [p, 1], 'also for a row to correct');
  await commit(row(name, 1, { location_id: storeB }));
  assert.deepEqual((await check(`name,unit_price\n${name},1\n`)).data[0].product.stock, { [storeA]: 90, [storeB]: 1 });
});

test('2,000 rows into 5,000 products take a few seconds', async (ctx) => {
  await k.rows(`INSERT INTO invex.products (name, sku, category_id, track_expiry) SELECT 'Speedy ' || n, 'SPEED-' || n, $1, n % 2 = 0 FROM generate_series(1, 5000) n`, [category_id]);
  await k.rows(`INSERT INTO invex.product_stock (product_id, location_id, quantity) SELECT id, $1, 0 FROM invex.products WHERE sku LIKE 'SPEED-%'`, [k.ids.storeA]);
  const rows = Array.from({ length: 2000 }, (_, i) => (i < 1500 ? row(`Speedy ${i + 1}`, 5, (i + 1) % 2 === 0 && { expiry_date: LATER }) : row(`Speedy new ${i}`, 5)));
  const from = Date.now();
  const { records } = await commit(...rows);
  const took = Date.now() - from;
  assert.deepEqual(records.map((r) => r.items), [2000]);
  assert.ok(took < 5000, `${took} ms`);
  assert.equal((await k.rows(`SELECT count(*)::int AS n FROM invex.product_stock s LEFT JOIN (SELECT product_id, sum(quantity_change) AS n FROM invex.stock_movements GROUP BY 1) m ON m.product_id = s.product_id
    JOIN invex.products p ON p.id = s.product_id WHERE p.name LIKE 'Speedy%' AND s.quantity <> COALESCE(m.n, 0)`))[0].n, 0);
  const listed = Date.now();
  const { text } = await k.t.call(k.token.admin, 'GET', '/records?limit=30');
  const undone = Date.now();
  assert.equal((await k.undo('admin', records[0], 'wrong file')).status, 200);
  ctx.diagnostic(`${took} ms, Records ${undone - listed} ms and ${text.length} letters, Undo ${Date.now() - undone} ms`);
  assert.ok(Date.now() - undone < 5000);
});
