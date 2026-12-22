// Who may call what: every route without a sign-in, every route by role, and staff at a site that is not theirs.
// A new route must be added to ROUTES below, or the tests fail.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { addUser, setStock, signIn } = require('./setup');
const { start, routes } = require('./api');

const PUBLIC = ['POST /api/auth/login', 'POST /api/auth/refresh', 'POST /api/auth/logout', 'GET /api/health', 'GET *'];

// Written out by role on purpose, not read from capabilities.js: this is the approved table, the code has to match it.
const STAFF_UP = ['staff', 'admin', 'super_admin'];
const ROUTES = [
  [STAFF_UP, `GET /auth/me, PUT /auth/change-password, GET /auth/sessions, DELETE /auth/sessions/:id,
    GET /products, GET /products/next-sku, GET /products/:id, GET /products/:id/stock, GET /products/:id/history,
    GET /categories, GET /categories/:id, GET /suppliers, GET /suppliers/:id, GET /orders, GET /orders/:id,
    GET /batches, GET /batches/expiring, GET /batches/:id, GET /adjustments, GET /adjustments/:id,
    GET /transfers, GET /transfers/:id, GET /locations, GET /locations/summary, GET /locations/inventory-matrix,
    GET /locations/:id, GET /reports/dashboard, GET /reports/low-stock, GET /dashboard/urgent-batches,
    GET /export/products, GET /export/stock-report, GET /export/movement-log, GET /reason-codes, GET /reason-codes/:id,
    GET /notifications, POST /notifications/read-all, POST /notifications/:id/read, GET /ask, POST /ask`],
  [['staff', 'admin'], `POST /orders, POST /adjustments, POST /transfers, POST /products/:id/set-stock,
    POST /products/:id/adjust-stock, POST /locations/import-stock`],
  [['admin'], `POST /products, PUT /products/:id, DELETE /products/:id, POST /categories, PUT /categories/:id,
    DELETE /categories/:id, POST /suppliers, PUT /suppliers/:id, DELETE /suppliers/:id, POST /batches, PUT /batches/:id,
    DELETE /batches/:id, POST /import/products, POST /import/products/commit`],
  [['admin', 'super_admin'], `PUT /orders/:id, DELETE /orders/:id, DELETE /adjustments/:id, DELETE /transfers/:id,
    GET /reports/expiring, GET /reports/stock-summary, GET /reports/movement-log, GET /export/forecast, GET /forecast,
    GET /forecast/summary, POST /forecast/summary, GET /activity-logs, GET /activity-logs/facets, GET /audit-logs,
    GET /users, GET /users/:id, POST /users, PUT /users/:id, GET /users/:id/sessions, DELETE /users/:id/sessions,
    DELETE /users/:id/sessions/:sessionId`],
  [['super_admin'], `POST /locations, PUT /locations/:id, DELETE /locations/:id, POST /reason-codes,
    DELETE /reason-codes/:id, POST /notifications/scan`],
].flatMap(([roles, list]) => list.split(',').map((route) => [route.trim(), roles]));

let t;
let tokens;
let lost; // staff without a site

before(async () => {
  t = await start();
  const { db, ids } = t;
  tokens = {
    staff: await signIn(db, await addUser(db, 'staff-a', 'staff', ids.storeA)),
    admin: await signIn(db, ids.admin),
    super_admin: await signIn(db, ids.user),
  };
  lost = await signIn(db, await addUser(db, 'staff-lost', 'staff'));
});
after(() => t.stop());

const send = (token, route, body) => {
  const [method, url] = route.split(' ');
  return t.call(token, method, url.replace(/:\w+/g, '999999'), body ?? (method === 'GET' ? undefined : {}));
};

test('every route is in the table', () => {
  const known = [...PUBLIC, ...ROUTES.map(([route]) => route.replace(' ', ' /api'))];
  assert.deepEqual(routes().sort(), known.sort());
});

test('without a sign-in only signing in, refreshing, signing out and the health check answer', async () => {
  const all = routes().filter((route) => !PUBLIC.includes(route)).map((route) => route.replace('/api', ''));
  assert.ok(all.length > 80);
  for (const route of [...all, 'GET /no-such-page', 'POST /auth/register', 'DELETE /users/1']) {
    assert.equal((await send(null, route)).status, 401, route);
    assert.equal((await send('not-a-token', route)).status, 401, route);
  }
});

test('the health check says ok and nothing else', async () => {
  const r = await t.call(null, 'GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
});

test('/ws needs a sign-in and a site', async () => {
  for (const token of ['', 'not-a-token']) await assert.rejects(t.openSocket(token), /answered 401/);
  await assert.rejects(t.openSocket(lost), /answered 403/);
  (await t.openSocket(tokens.staff)).close();
});

for (const role of STAFF_UP) {
  test(`${role}: every route answers or refuses as the table says`, async () => {
    for (const [route, roles] of ROUTES) {
      const r = await send(tokens[role], route);
      if (roles.includes(role)) {
        assert.ok(![401, 403].includes(r.status), `${route} → ${r.status} ${r.text}`);
        assert.ok(r.status < 500 || r.body.code === 'AI_NOT_CONFIGURED', `${route} → ${r.status} ${r.text}`);
      } else {
        assert.equal(r.status, 403, `${route} → ${r.status} ${r.text}`);
        assert.equal(r.body.code, 'NOT_ALLOWED', route);
        assert.equal(r.body.success, false, route);
      }
    }
  });
}

test('staff without a site can see their own account and nothing else', async () => {
  for (const [route, roles] of ROUTES) {
    const r = await send(lost, route);
    if (route.includes(' /auth/')) assert.notEqual(r.status, 403, route);
    else assert.equal(r.status, 403, route);
    if (roles.includes('staff') && r.status === 403) assert.equal(r.body.code, 'NO_LOCATION_ASSIGNMENT', route);
  }
});

// ---- own site / other site ----

test('staff see nothing of another site in any list, by id, or by asking for it', async () => {
  const { db, ids, call } = t;
  const { storeA, storeB, gadget } = ids;
  const boss = tokens.admin;
  const ok = async (method, url, body) => {
    const r = await call(boss, method, url, body);
    assert.ok(r.status < 300, `${method} ${url} → ${r.status} ${r.text}`);
    return r.body.data;
  };
  // Everything at Store B carries the word SECRET or the number 7777, so one search finds a leak.
  const storeC = (await db.query(`INSERT INTO invex.locations (name, code, type) VALUES ('Store C', 'C', 'store') RETURNING id`)).rows[0].id;
  const reason = (await db.query(`SELECT id FROM invex.reason_codes WHERE code = 'RECOUNT'`)).rows[0].id;
  await db.query('UPDATE invex.products SET reorder_level = 9000 WHERE id = $1', [gadget]);
  const order = await ok('POST', '/orders', { order_type: 'IN', destination_location_id: storeB, reference_no: 'SECRET-IN', notes: 'SECRET',
    items: [{ product_id: gadget, quantity: 7780, unit_price: 1, batch_no: 'SECRET-LOT', expiry_date: '2027-01-05' }] });
  const adjustment = await ok('POST', '/adjustments', { product_id: gadget, location_id: storeB, adjustment_type: 'DECREASE',
    quantity_change: 1, reason_code_id: reason, notes: 'SECRET' });
  const transfer = await ok('POST', '/transfers', { product_id: gadget, from_location_id: storeB, to_location_id: storeC, quantity: 2, notes: 'SECRET' });
  const batch = (await db.query(`SELECT id FROM invex.product_batches WHERE batch_no = 'SECRET-LOT' AND location_id = $1`, [storeB])).rows[0].id;
  await db.query(`UPDATE invex.product_batches SET expiry_date = CURRENT_DATE + 3 WHERE id = $1`, [batch]);
  await db.query(`INSERT INTO invex.notifications (type, severity, dedup_key, title, body, location_id) VALUES ('LOW_STOCK', 'warning', 'secret', 'SECRET', 'SECRET', $1)`, [storeB]);
  const { rows: [{ quantity }] } = await db.query('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [gadget, storeB]);
  assert.equal(quantity, 7777);

  const gets = ROUTES.filter(([route, roles]) => route.startsWith('GET ') && roles.includes('staff') && !/:id|\/auth\/|\/ask/.test(route))
    .map(([route]) => route.slice(4));
  const seenByAdmin = [];
  for (const url of [...gets, `/products/${gadget}`, `/products/${gadget}/stock`, `/products/${gadget}/history`, `/categories/1`]) {
    const mine = await call(tokens.staff, 'GET', url);
    assert.equal(mine.status, 200, url);
    assert.doesNotMatch(mine.text, /SECRET|7777/, `${url} shows Store B to staff of Store A`);
    if (/SECRET|7777/.test((await call(boss, 'GET', url)).text)) seenByAdmin.push(url);
  }
  // The same calls do show it to an admin, so the search above looks for the right thing.
  for (const url of ['/orders', '/adjustments', '/transfers', '/batches', '/batches/expiring', '/notifications', '/locations/summary',
    '/locations/inventory-matrix', '/export/movement-log', '/export/stock-report', '/dashboard/urgent-batches', `/products/${gadget}/stock`]) {
    assert.ok(seenByAdmin.includes(url), `${url} does not show Store B to an admin`);
  }

  for (const url of [`/orders/${order.id}`, `/adjustments/${adjustment.id}`, `/transfers/${transfer.id}`, `/batches/${batch}`]) {
    assert.equal((await call(tokens.staff, 'GET', url)).status, 404, url);
    assert.equal((await call(boss, 'GET', url)).status, 200, url);
  }

  for (const url of ['/products', '/orders', '/adjustments', '/batches', '/batches/expiring', `/products/${gadget}/history`,
    '/reports/dashboard', '/reports/low-stock', '/dashboard/urgent-batches', '/export/products', '/export/stock-report', '/export/movement-log']) {
    const other = await call(tokens.staff, 'GET', `${url}?location_id=${storeB}`);
    assert.ok(other.status === 403 ? other.body.code === 'LOCATION_FORBIDDEN' : !/SECRET|7777/.test(other.text), `${url} → ${other.status}`);
    assert.equal((await call(tokens.staff, 'GET', `${url}?location_id=${storeA}`)).status, 200, url);
    assert.equal((await call(boss, 'GET', `${url}?location_id=${storeB}`)).status, 200, url);
  }
  assert.doesNotMatch((await call(tokens.staff, 'GET', `/transfers?from_location_id=${storeB}`)).text, /SECRET/);
});

const stockAt = async (product, location) => (await t.db.query(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [product, location])).rows[0]?.quantity ?? 0;

/** One request per way of moving stock, all touching `site`. Each changes the widget's stock there. */
const moves = async (site, elsewhere, token) => {
  const { widget } = t.ids;
  const reason = async (code) => (await t.db.query('SELECT id FROM invex.reason_codes WHERE code = $1', [code])).rows[0].id;
  const items = [{ product_id: widget, quantity: 1, unit_price: 1 }];
  const now = await stockAt(widget, site);
  const total = Number((await t.call(token, 'GET', `/products/${widget}`)).body.data.total_stock); // of the sites they see
  return [
    ['/orders', { order_type: 'IN', destination_location_id: site, items }],
    ['/orders', { order_type: 'OUT', source_location_id: site, items }],
    ['/orders', { order_type: 'TRANSFER', source_location_id: site, destination_location_id: elsewhere, items }],
    ['/adjustments', { product_id: widget, location_id: site, adjustment_type: 'INCREASE', quantity_change: 1, reason_code_id: await reason('RECOUNT') }],
    ['/adjustments', { product_id: widget, location_id: site, to_location_id: elsewhere, adjustment_type: 'TRANSFER', quantity_change: 1, reason_code_id: await reason('TRANSFER') }],
    ['/transfers', { product_id: widget, from_location_id: site, to_location_id: elsewhere, quantity: 1 }],
    [`/products/${widget}/set-stock`, { target_quantity: total + 5, location_id: site }],
    [`/products/${widget}/adjust-stock`, { changes: [{ location_id: site, target_quantity: now + 6 }] }],
    ['/locations/import-stock', { product_id: widget, allocations: [{ location_id: site, quantity: 1 }] }],
  ];
};

test('stock moves: staff at their own site only, an admin at both, the super admin nowhere', async () => {
  const { db, ids: { widget, storeA, storeB }, call } = t;
  await setStock(db, widget, storeA, 50);
  await setStock(db, widget, storeB, 50);

  for (const [url, body] of await moves(storeB, storeA, tokens.staff)) {
    const staff = await call(tokens.staff, 'POST', url, body);
    assert.deepEqual([staff.status, staff.body.code], [403, 'LOCATION_FORBIDDEN'], `${url} ${staff.text}`);
    const boss = await call(tokens.super_admin, 'POST', url, body);
    assert.deepEqual([boss.status, boss.body.code], [403, 'NOT_ALLOWED'], url);
  }
  // A mixed request is refused as a whole.
  const mixed = { product_id: widget, allocations: [{ location_id: storeA, quantity: 1 }, { location_id: storeB, quantity: 1 }] };
  assert.equal((await call(tokens.staff, 'POST', '/locations/import-stock', mixed)).status, 403);
  assert.deepEqual([await stockAt(widget, storeA), await stockAt(widget, storeB)], [50, 50]);

  for (const [who, site, elsewhere] of [['staff', storeA, storeB], ['admin', storeA, storeB], ['admin', storeB, storeA]]) {
    for (const [url, body] of await moves(site, elsewhere, tokens[who])) {
      const r = await call(tokens[who], 'POST', url, body);
      assert.ok([200, 201].includes(r.status), `${who} ${url} → ${r.status} ${r.text}`);
    }
  }
});
