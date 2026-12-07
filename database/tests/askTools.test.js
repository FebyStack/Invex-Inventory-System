require('./env');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TOOLS, PAGES, toolsForRole, getTool, toGroqTools, validateArgs, pickColumns } = require('../../backend/services/askTools');

const NAMES = ['stock_of_product', 'low_stock', 'expiring_batches', 'product_movements', 'orders', 'top_movers', 'recent_activity', 'audit_changes', 'open_page', 'query_data', 'general_help'];

test('there are eleven tools with unique names', () => {
  assert.deepEqual(TOOLS.map((t) => t.name), NAMES);
});

test('staff get 9, sub_admin 10, super_admin 11', () => {
  assert.equal(toolsForRole('staff').length, 9);
  assert.equal(toolsForRole('sub_admin').length, 10);
  assert.equal(toolsForRole('super_admin').length, 11);
  assert.ok(toolsForRole('staff').every((t) => !t.private));
});

test('recent_activity and audit_changes are private', () => {
  assert.equal(getTool('recent_activity').private, true);
  assert.equal(getTool('audit_changes').private, true);
  assert.ok(!toolsForRole('sub_admin').some((t) => t.name === 'audit_changes'));
});

test('an unknown role gets none', () => {
  assert.deepEqual(toolsForRole('admin'), []);
});

test('only private tools may show a user name', () => {
  const banned = ['username', 'full_name', 'created_by', 'performed_by', 'changed_by_name', 'email', 'unit_price', 'notes', 'supplier_name', 'details'];
  for (const t of TOOLS.filter((x) => !x.private)) {
    assert.ok(t.columns.every((c) => !banned.includes(c.key)), t.name);
  }
});

test('toGroqTools has the Groq shape', () => {
  for (const item of toGroqTools(toolsForRole('super_admin'), 'super_admin')) {
    assert.equal(item.type, 'function');
    assert.equal(item.function.parameters.type, 'object');
    assert.equal(item.function.parameters.additionalProperties, false);
  }
});

test('optional parameters accept null in the Groq schema, required ones do not', () => {
  const props = (name) => toGroqTools(toolsForRole('super_admin'), 'super_admin').find((t) => t.function.name === name).function.parameters.properties;
  const p = props('orders');
  assert.deepEqual(p.location.type, ['string', 'null']);
  assert.deepEqual(p.days.type, ['integer', 'null']);
  assert.deepEqual(p.type.type, ['string', 'null']);
  assert.ok(p.type.enum.includes(null));
  assert.equal(props('stock_of_product').product.type, 'string');
  assert.equal(props('top_movers').direction.type, 'string');
  assert.ok(!props('top_movers').direction.enum.includes(null));
});

test('validateArgs treats null like a missing key', () => {
  assert.deepEqual(validateArgs(getTool('low_stock'), { location: null }), { ok: true, args: {} });
  assert.deepEqual(validateArgs(getTool('expiring_batches'), { days: null, location: null }), { ok: true, args: { days: 30 } });
  assert.deepEqual(validateArgs(getTool('orders'), { type: null }), { ok: true, args: { days: 30 } });
  assert.deepEqual(validateArgs(getTool('stock_of_product'), { product: null }), { ok: false });
  assert.deepEqual(validateArgs(getTool('top_movers'), { direction: null }), { ok: false });
});

test('every description ends with Bisaya trigger phrases', () => {
  for (const t of TOOLS) assert.match(t.description, /Bisaya: .+\.$/, t.name);
});

test('query_data is the last resort and stock_of_product lists stock phrasings in three languages', () => {
  assert.ok(getTool('query_data').description.startsWith(
    'ONLY when none of the other tools can answer; never for the stock of one product, low stock, expiry, orders, movements or fast/slow sellers'));
  const stock = getTool('stock_of_product').description;
  for (const p of ['naa pa ba', 'pila nalang', 'ilan na lang', 'ilan pa', 'meron pa ba', 'how many', 'left']) assert.ok(stock.includes(p), p);
});

test('open_page offers staff no admin page', () => {
  const open = toGroqTools(toolsForRole('staff'), 'staff').find((t) => t.function.name === 'open_page');
  const pages = open.function.parameters.properties.page.enum;
  for (const p of ['users', 'logs', 'activity-log', 'reason-codes', 'audit-logs']) assert.ok(!pages.includes(p), p);
  assert.ok(pages.includes('import-export'));
  assert.ok(pages.includes('forecast'));
  const admin = toGroqTools(toolsForRole('super_admin'), 'super_admin').find((t) => t.function.name === 'open_page');
  assert.ok(admin.function.parameters.properties.page.enum.includes('audit-logs'));
});

test('activity and the audit trail open the Logs page tabs, not the old routes', () => {
  const route = (key) => PAGES.find((p) => p.key === key).route;
  assert.equal(route('logs'), '/logs');
  assert.equal(route('activity-log'), '/logs');
  assert.equal(route('audit-logs'), '/logs?tab=audit');
  assert.equal(route('forecast'), '/forecast');
  assert.equal(getTool('recent_activity').link(), '/logs');
  assert.equal(getTool('audit_changes').link(), '/logs?tab=audit');
});

test('validateArgs rejects a page the enum lacks', () => {
  const t = getTool('open_page');
  assert.deepEqual(validateArgs(t, { page: 'nowhere' }), { ok: false });
  assert.deepEqual(validateArgs(t, { page: 'Products' }), { ok: true, args: { page: 'products' } });
});

test('validateArgs drops unknown keys and fills defaults', () => {
  assert.deepEqual(validateArgs(getTool('expiring_batches'), { foo: 1 }), { ok: true, args: { days: 30 } });
  assert.deepEqual(validateArgs(getTool('recent_activity'), {}), { ok: true, args: { days: 7, limit: 20 } });
});

test('validateArgs clamps numbers', () => {
  const e = getTool('expiring_batches');
  assert.equal(validateArgs(e, { days: 9999 }).args.days, 365);
  assert.equal(validateArgs(e, { days: -3 }).args.days, 1);
  assert.equal(validateArgs(e, { days: '14' }).args.days, 14);
  assert.equal(validateArgs(e, { days: 'abc' }).args.days, 30);
  assert.equal(validateArgs(getTool('top_movers'), { direction: 'fast', limit: 500 }).args.limit, 20);
});

test('validateArgs checks enums without caring about case', () => {
  assert.equal(validateArgs(getTool('orders'), { type: 'out' }).args.type, 'OUT');
  assert.deepEqual(validateArgs(getTool('orders'), { type: 'SALE' }), { ok: false });
});

test('validateArgs needs required parameters', () => {
  assert.deepEqual(validateArgs(getTool('stock_of_product'), {}), { ok: false });
  assert.deepEqual(validateArgs(getTool('stock_of_product'), { product: '   ' }), { ok: false });
  assert.deepEqual(validateArgs(getTool('top_movers'), {}), { ok: false });
});

test('validateArgs refuses anything that is not an object', () => {
  for (const raw of [null, [], 'x', 5]) assert.deepEqual(validateArgs(getTool('low_stock'), raw), { ok: false });
});

test('validateArgs cuts long strings', () => {
  const r = validateArgs(getTool('stock_of_product'), { product: 'a'.repeat(500) });
  assert.equal(r.args.product.length, 100);
});

test('pickColumns keeps only listed keys in order', () => {
  const t = getTool('low_stock');
  const rows = pickColumns(t, [{ extra: 1, reorder_level: 5, current_stock: 2, location_name: 'A', sku: 'S', product_name: 'P', product_id: 9 }]);
  assert.deepEqual(Object.keys(rows[0]), ['product_name', 'sku', 'location_name', 'current_stock', 'reorder_level']);
});

test('links point at React routes', () => {
  const product = { id: 7 };
  assert.equal(getTool('product_movements').link({ product }), '/stock-history?product_id=7');
  for (const t of TOOLS.filter((x) => x.run)) assert.match(t.link({ product, args: {} }), /^\/[a-z-]+/);
});

test('recent_activity lists activity phrasings in three languages', () => {
  const d = getTool('recent_activity').description;
  for (const p of ['unsay gibuhat sa', 'ano ginawa ng', 'what did', 'kinsay nag-login', 'sino ang gumawa', 'activity sa']) assert.ok(d.includes(p), p);
});
