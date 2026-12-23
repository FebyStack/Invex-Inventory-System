// Migration 021 on a database that already holds data from the version before it. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { rebuild, connect, seed, applyMigration } = require('./setup');

const FILE = '021_product_photos_barcodes.sql';
let db;
let ids;
let before021;
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const contents = async () => ({
  products: await rows(`SELECT id, name, sku, category_id, unit_price, reorder_level, track_expiry, is_deleted, deleted_at, created_at, notes
                          FROM invex.products ORDER BY id`),
  stock: await rows('SELECT product_id, location_id, quantity FROM invex.product_stock ORDER BY id'),
  audit: (await rows('SELECT count(*)::int AS n FROM invex.audit_logs'))[0].n,
});

before(async () => {
  rebuild({ upTo: '020' });
  db = await connect();
  ids = await seed(db);
  await db.query('UPDATE invex.products SET track_expiry = TRUE WHERE id = $1', [ids.widget]);
  await db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [ids.empty]);
  before021 = await contents();
  applyMigration(FILE);
  applyMigration(FILE); // running it twice changes nothing more
});
after(() => db?.end());

test('products keep what they had, and have no photos, barcodes or strength yet', async () => {
  assert.deepEqual(await contents(), before021);
  assert.deepEqual(await rows('SELECT DISTINCT strength, form, maker, is_controlled, front_text, back_text FROM invex.products'),
    [{ strength: null, form: null, maker: null, is_controlled: false, front_text: null, back_text: null }]);
  for (const table of ['product_photos', 'product_barcodes', 'photo_reads']) assert.deepEqual(await rows(`SELECT 1 FROM invex.${table}`), [], table);
});

test('a new product tracks lot and expiry and costs nothing, unless told otherwise', async () => {
  const [made] = await rows(`INSERT INTO invex.products (name, sku, category_id) SELECT 'NEW', 'NEW', category_id FROM invex.products LIMIT 1
                             RETURNING track_expiry, unit_price, is_controlled`);
  assert.deepEqual(made, { track_expiry: true, unit_price: '0.00', is_controlled: false });
});

test('running it again keeps photos, barcodes and reads', async () => {
  await db.query(`INSERT INTO invex.product_photos (product_id, side, image, thumb, updated_by) VALUES ($1, 'front', 'a', 'b', $2)`, [ids.widget, ids.admin]);
  await db.query(`INSERT INTO invex.product_barcodes (product_id, code, pack_size) VALUES ($1, 'BOX', NULL), ($1, 'PIECE', 1)`, [ids.widget]);
  await db.query(`INSERT INTO invex.photo_reads (user_id, purpose, outcome, ms) VALUES ($1, 'product', 'ok', 900)`, [ids.admin]);
  applyMigration(FILE);
  for (const [table, n] of [['product_photos', 1], ['product_barcodes', 2], ['photo_reads', 1]]) {
    assert.equal((await rows(`SELECT 1 FROM invex.${table}`)).length, n, table);
  }
});

test('barcode changes are in the audit trail, photos never are', async () => {
  const seen = await rows(`SELECT DISTINCT table_name FROM invex.audit_logs WHERE table_name LIKE 'product\\_%' OR table_name LIKE 'photo%' ORDER BY 1`);
  assert.deepEqual(seen.map((r) => r.table_name), ['product_barcodes', 'product_stock']);
  const tables = await rows(`SELECT DISTINCT event_object_table AS name FROM information_schema.triggers
                              WHERE trigger_schema = 'invex' AND action_statement LIKE '%fn_audit_row%' ORDER BY 1`);
  assert.equal(tables.some((t) => t.name === 'product_photos'), false);
});

test('the database refuses one code on two products, a pack of nothing, a third side and an unknown purpose', async () => {
  const code = (product, text, pack) => db.query('INSERT INTO invex.product_barcodes (product_id, code, pack_size) VALUES ($1, $2, $3)', [product, text, pack]);
  await assert.rejects(code(ids.gadget, 'BOX', null), /product_barcodes_code_key/);
  for (const pack of [0, -1]) await assert.rejects(code(ids.gadget, 'C', pack), /check/);
  await assert.rejects(db.query(`INSERT INTO invex.product_photos (product_id, side, image, thumb) VALUES ($1, 'top', 'a', 'b')`, [ids.widget]), /check/);
  await assert.rejects(db.query(`INSERT INTO invex.photo_reads (purpose, outcome) VALUES ('fun', 'ok')`), /check/);
});

test('a deleted product frees its barcodes, whichever way it is deleted', async () => {
  await db.query(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, 'G-CODE')`, [ids.gadget]);
  await db.query('CALL invex.sp_soft_delete_product($1, $2)', [ids.widget, ids.admin]);
  await db.query('UPDATE invex.products SET is_deleted = TRUE WHERE id = $1', [ids.gadget]);
  assert.deepEqual(await rows('SELECT code FROM invex.product_barcodes'), []);
});

test('nobody but the app reads or writes the new tables', async () => {
  const roles = (await rows(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'invex_ask_reader')`)).map((r) => r.rolname);
  for (const role of ['public', ...roles]) {
    for (const table of ['product_photos', 'product_barcodes', 'photo_reads']) {
      const [{ ok }] = await rows(`SELECT has_table_privilege($1, 'invex.${table}', 'SELECT, INSERT, UPDATE, DELETE') AS ok`, [role]);
      assert.equal(ok, false, `${role} ${table}`);
    }
  }
});
