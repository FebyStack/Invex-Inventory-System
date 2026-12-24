// Who may call what: every route without a sign-in, every route by role and on a shared device, and staff at a site that
// is not theirs.
// A new route must be added to ROUTES below, or the tests fail.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { randomUUID } = require('node:crypto');
const { correct, addUser, setLevels, setStock, signIn } = require('./setup');
const { start, routes } = require('./api');
const { shareDevice, setPin } = require('./pins');

// Handing over what a signed-out device still holds works with that session's cookie (sync.test.js), or signed in.
const HANDOVER = 'POST /api/sync/handover';
const PUBLIC = ['POST /api/auth/login', 'POST /api/auth/refresh', 'POST /api/auth/logout', 'GET /api/health', 'GET *', HANDOVER];

// Written out by role on purpose, not read from capabilities.js: this is the approved table, the code has to match it.
const STAFF_UP = ['staff', 'admin', 'super_admin'];
const ROUTES = [
  [STAFF_UP, `GET /auth/me, PUT /auth/change-password, GET /auth/sessions, DELETE /auth/sessions/:id, POST /auth/guide-seen,
    GET /products, GET /products/next-sku, GET /products/:id, GET /products/:id/stock, GET /products/:id/history,
    GET /products/:id/photos/:side,
    GET /categories, GET /categories/:id, GET /suppliers, GET /suppliers/:id, GET /orders, GET /orders/:id,
    GET /batches, GET /batches/expiring, GET /batches/expired, GET /batches/:id, GET /counts, GET /adjustments, GET /adjustments/:id,
    GET /transfers, GET /transfers/count, GET /transfers/:id, GET /locations, GET /locations/summary, GET /locations/inventory-matrix,
    GET /locations/:id, GET /reports/dashboard, GET /reports/low-stock, GET /dashboard/urgent-batches,
    GET /export/products, GET /export/stock-report, GET /export/movement-log, GET /export/records, GET /export/transfers, GET /reason-codes, GET /reason-codes/:id,
    GET /notifications, POST /notifications/read-all, POST /notifications/:id/read, GET /ask, POST /ask,
    POST /sync, POST /sync/settle, GET /sync/snapshot, GET /reviews, GET /reviews/count, GET /records, POST /records/:kind/:id/undo,
    GET /restock, GET /restock.pdf, GET /push/key, POST /push/subscribe, DELETE /push/subscribe, POST /push/test`],
  [['staff', 'admin'], `PUT /auth/pin, POST /scan/code, POST /scan/photo, PUT /products/:id/barcodes/:barcodeId/pack-size, GET /counts/today,
    POST /transfers/request, POST /transfers/:id/decline, POST /transfers/:id/withdraw, POST /transfers/:id/confirm-back`],
  [['admin'], `POST /products, POST /products/read-photos, PUT /products/:id, DELETE /products/:id, POST /categories, PUT /categories/:id,
    DELETE /categories/:id, POST /suppliers, PUT /suppliers/:id, DELETE /suppliers/:id, PUT /batches/:id/expiry,
    POST /import/products, POST /import/products/commit, POST /reviews/:id/decide, POST /reviews/refuse-held,
    POST /restock/ordered, POST /restock/orders/:id/cancel, POST /restock/levels, GET /restock/suggestions,
    POST /labels, GET /labels, GET /labels.pdf, POST /labels/:id/void,
    POST /transfers/:id/cancel, POST /transfers/:id/resolve, POST /transfers/:id/reverse`],
  [['admin', 'super_admin'], `GET /transfers/:id/sent, GET /devices, POST /devices, POST /devices/:id/confirm, DELETE /devices/:id, PUT /users/:id/pin, POST /users/:id/pin/unlock,
    GET /reports/expiring, GET /reports/stock-summary, GET /reports/movement-log, GET /reports/write-offs, GET /reports/site-comparison,
    GET /export/forecast, GET /forecast, GET /forecast/summary, POST /forecast/summary, GET /activity-logs, GET /activity-logs/facets, GET /audit-logs,
    GET /users, GET /users/:id, POST /users, PUT /users/:id, GET /users/:id/sessions, DELETE /users/:id/sessions,
    DELETE /users/:id/sessions/:sessionId`],
  [['super_admin'], `POST /locations, PUT /locations/:id, DELETE /locations/:id, POST /notifications/scan, GET /system/health, POST /system/backup`],
].flatMap(([roles, list]) => list.split(',').map((route) => [route.trim(), roles]));

// The whole list for a shared device, whoever holds it. The second ones also need somebody's PIN.
const SHARED = ['GET /auth/me', 'POST /sync', 'POST /sync/settle', 'GET /sync/snapshot', 'POST /scan/code', 'POST /scan/photo', 'GET /products/:id/photos/:side',
  'GET /records', 'GET /counts', 'GET /counts/today', 'GET /reviews', 'GET /reviews/count', 'GET /restock', 'GET /transfers', 'GET /transfers/count', 'GET /transfers/:id'];
const SHARED_WITH_PIN = ['PUT /products/:id/barcodes/:barcodeId/pack-size', 'POST /records/:kind/:id/undo', 'POST /reviews/:id/decide',
  ...['request', ':id/decline', ':id/withdraw', ':id/confirm-back', ':id/cancel', ':id/resolve', ':id/reverse'].map((step) => `POST /transfers/${step}`)];

const OFF = ['AI_NOT_CONFIGURED', 'PUSH_OFF']; // a 503 that says the tests have no keys for it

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
  return t.call(token, method, url.replace(':side', 'front').replace(':kind', 'stock_out').replace(/:\w+/g, '999999'), body ?? (method === 'GET' ? undefined : {}));
};

test('every route is in the table', () => {
  const known = [...PUBLIC, ...ROUTES.map(([route]) => route.replace(' ', ' /api'))];
  assert.deepEqual(routes().sort(), known.sort());
});

test('without a sign-in only signing in, refreshing, signing out and the health check answer', async () => {
  const all = routes().filter((route) => !PUBLIC.includes(route) || route === HANDOVER).map((route) => route.replace('/api', ''));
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

test('/ws takes the token outside its address too, and answers no page of another site', async () => {
  const connect = (path, protocols, headers) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${t.port}${path}`, protocols, { headers });
    ws.on('open', () => { resolve(ws.protocol || 'open'); ws.close(); });
    ws.on('unexpected-response', (req, res) => { req.destroy(); resolve(res.statusCode); });
    ws.on('error', () => {});
  });
  assert.equal(await connect('/ws', ['invex', tokens.staff]), 'invex'); // the token is not repeated in the answer
  assert.deepEqual([await connect('/ws', ['invex', 'not-a-token']), await connect('/ws', ['invex'])], [401, 401]);
  const from = (origin, more) => connect(`/ws?token=${tokens.staff}`, [], { origin, ...more });
  assert.deepEqual([await from(`http://127.0.0.1:${t.port}`), await from('https://invex.example', { 'x-forwarded-host': 'invex.example' })], ['open', 'open']);
  for (const other of ['https://other.example', 'null', '::']) assert.equal(await from(other), 403, other);
});

test('only who manages accounts sees sign-in names; for everybody else a person is their name', async () => {
  const { db, ids, call } = t;
  await db.query(`INSERT INTO invex.stock_adjustments (product_id, location_id, adjustment_type, quantity_change, user_id, reason_code_id)
                  SELECT $1, $2, 'INCREASE', 1, u.id, (SELECT min(id) FROM invex.reason_codes) FROM invex.users u WHERE u.id = $3`, [ids.widget, ids.storeA, ids.user]);
  const pages = [];
  for (const url of ['/reports/dashboard', '/reports/movement-log', '/export/movement-log', '/records', '/orders', '/adjustments', '/transfers', '/reviews', '/sync/snapshot']) {
    pages.push((await call(tokens.staff, 'GET', url)).text);
  }
  assert.ok(pages[0].includes('Test User') && pages[2].includes('Test User'));
  for (const page of pages) assert.doesNotMatch(page, /\btester\b/);
});

for (const role of STAFF_UP) {
  test(`${role}: every route answers or refuses as the table says`, async () => {
    for (const [route, roles] of ROUTES) {
      const r = await send(tokens[role], route);
      if (roles.includes(role)) {
        assert.ok(![401, 403].includes(r.status), `${route} → ${r.status} ${r.text}`);
        assert.ok(r.status < 500 || OFF.includes(r.body.code), `${route} → ${r.status} ${r.text}`);
      } else {
        assert.equal(r.status, 403, `${route} → ${r.status} ${r.text}`);
        assert.equal(r.body.code, 'NOT_ALLOWED', route);
        assert.equal(r.body.success, false, route);
      }
    }
  });
}

test('a shared device: every route answers or refuses as the list says, whoever holds it', async () => {
  const { db, ids } = t;
  await setPin(t, ids.admin, '9064');
  const ipad = await shareDevice(t);
  for (const [route] of ROUTES) {
    const r = await send(ipad.token, route);
    if (SHARED.includes(route)) {
      assert.ok(![401, 403].includes(r.status) && (r.status < 500 || OFF.includes(r.body.code)), `${route} → ${r.status} ${r.text}`);
    } else if (SHARED_WITH_PIN.includes(route)) {
      assert.deepEqual([r.status, r.body.code], [400, 'WHO_REQUIRED'], route);
    } else {
      // An admin's PIN opens nothing more.
      const who = await ipad.who(ids.admin, 'x'.repeat(20), '9064');
      for (const reply of [r, ...(route.startsWith('GET') ? [] : [await send(ipad.token, route, { who })])]) {
        assert.deepEqual([reply.status, reply.body.code], [403, 'NOT_ON_SHARED_DEVICE'], `${route} → ${reply.text}`);
      }
    }
  }
  assert.equal([...SHARED, ...SHARED_WITH_PIN].filter((route) => !ROUTES.some(([known]) => known === route)).length, 0);
  // Written another way it is the same route, or none.
  for (const url of ['/USERS', '/users/', '//users', '/sync/../users', '/sync/snapshot/../../users', '/records/../users', '/reviews%2f..%2fusers', '/auth/me/../sessions']) {
    const r = await t.call(ipad.token, 'GET', url);
    assert.ok([403, 404].includes(r.status), `${url} → ${r.status}`);
  }
  await assert.rejects(t.openSocket(ipad.token), /answered 403/); // no live alerts either
  const { rows } = await db.query('SELECT user_id FROM invex.activity_logs WHERE device_id = $1', [ipad.id]);
  assert.deepEqual(rows.filter((row) => row.user_id !== null), []);
});

// Sending is the exception: what they made before their site was taken away must not be lost (it is held, sync.test.js).
test('staff without a site can see their own account and send what their device holds, nothing else', async () => {
  for (const [route, roles] of ROUTES) {
    const r = await send(lost, route);
    if (route.includes(' /auth/') || route.startsWith('POST /sync')) assert.notEqual(r.status, 403, route);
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
    const { results: [{ record: order }] } = (await call(boss, 'POST', '/sync', { device_time: new Date().toISOString(), records: [record('stock_in', storeB,
    { items: [{ product_id: gadget, quantity: 7781, lot: 'SECRET-LOT', expiry: '2099-01-05' }] })] })).body;
  await db.query(`UPDATE invex.orders SET reference_no = 'SECRET-IN', notes = 'SECRET' WHERE id = $1`, [order.id]);
  // Reviews of Store B too: one odd time, one write-off.
  await call(boss, 'POST', '/sync', { records: [{ ...record('stock_out', storeB, { reason: 'other', note: 'SECRET', items: [{ product_id: gadget, quantity: 1 }] }), live: false }] });
  const adjustment = { id: await correct(db, { product_id: gadget, location_id: storeB, adjustment_type: 'DECREASE', quantity_change: 1, notes: 'SECRET', user_id: t.ids.admin }) };
  const transfer = await ok('POST', '/transfers/request', { from_location_id: storeB, to_location_id: storeC, note: 'SECRET', items: [{ product_id: gadget, quantity: 2 }] });
  const { results: [sent] } = await call(boss, 'POST', '/sync', { records: [record('transfer_send', storeB, { to_location_id: storeC, items: [{ product_id: gadget, quantity: 2 }] })] }).then((r) => r.body);
  assert.equal(sent.status, 'saved', JSON.stringify(sent));
  await setLevels(db, gadget, 9000);
  const batch = (await db.query(`SELECT id FROM invex.product_batches WHERE batch_no = 'SECRET-LOT' AND location_id = $1`, [storeB])).rows[0].id;
  await db.query(`UPDATE invex.product_batches SET expiry_date = CURRENT_DATE + 3 WHERE id = $1`, [batch]);
  // A scan after a change above may still run; it leaves a restock alert alone while Store B has something to order.
  await db.query(`INSERT INTO invex.notifications (type, severity, dedup_key, title, body, location_id) VALUES ('RESTOCK', 'warning', 'secret', 'SECRET', 'SECRET', $1)`, [storeB]);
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
  for (const url of ['/orders', '/records', '/reviews', '/adjustments', '/transfers', '/batches', '/batches/expiring', '/notifications', '/locations/summary',
    '/locations/inventory-matrix', '/export/movement-log', '/export/stock-report', '/export/records', '/export/transfers', '/dashboard/urgent-batches', '/restock', `/products/${gadget}/stock`]) {
    assert.ok(seenByAdmin.includes(url), `${url} does not show Store B to an admin`);
  }

  for (const url of [`/orders/${order.id}`, `/adjustments/${adjustment.id}`, `/transfers/${transfer.id}`, `/batches/${batch}`]) {
    assert.equal((await call(tokens.staff, 'GET', url)).status, 404, url);
    assert.equal((await call(boss, 'GET', url)).status, 200, url);
  }

  for (const url of ['/products', '/orders', '/records', '/adjustments', '/batches', '/batches/expiring', `/products/${gadget}/history`,
    '/reports/dashboard', '/reports/low-stock', '/dashboard/urgent-batches', '/restock', '/export/products', '/export/stock-report', '/export/movement-log', '/export/records', '/export/transfers']) {
    const other = await call(tokens.staff, 'GET', `${url}?location_id=${storeB}`);
    assert.ok(other.status === 403 ? other.body.code === 'LOCATION_FORBIDDEN' : !/SECRET|7777/.test(other.text), `${url} → ${other.status}`);
    assert.equal((await call(tokens.staff, 'GET', `${url}?location_id=${storeA}`)).status, 200, url);
    assert.equal((await call(boss, 'GET', `${url}?location_id=${storeB}`)).status, 200, url);
  }
  assert.doesNotMatch((await call(tokens.staff, 'GET', `/transfers?location_id=${storeB}`)).text, /SECRET/);
});

/** A record as a device sends it. */
const record = (kind, location_id, data) => ({ id: randomUUID(), kind, location_id, made_at: new Date().toISOString(), live: true, data });

const stockAt = async (product, location) => (await t.db.query(
  'SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [product, location])).rows[0]?.quantity ?? 0;

/** One request per way of moving stock, or asking for it, besides /sync, all touching `site`. */
const moves = (site, elsewhere) => {
  const { widget } = t.ids;
  return [
    ['/transfers/request', { from_location_id: elsewhere, to_location_id: site, items: [{ product_id: widget, quantity: 1 }] }],
  ];
};

test('stock moves: staff at their own site only, an admin at both, the super admin nowhere', async () => {
  const { db, ids: { widget, storeA, storeB }, call } = t;
  await setStock(db, widget, storeA, 50);
  await setStock(db, widget, storeB, 50);

  for (const [url, body] of moves(storeB, storeA)) {
    const staff = await call(tokens.staff, 'POST', url, body);
    assert.deepEqual([staff.status, staff.body.code], [403, 'LOCATION_FORBIDDEN'], `${url} ${staff.text}`);
    const boss = await call(tokens.super_admin, 'POST', url, body);
    assert.deepEqual([boss.status, boss.body.code], [403, 'NOT_ALLOWED'], url);
  }
  assert.deepEqual([await stockAt(widget, storeA), await stockAt(widget, storeB)], [50, 50]);

  for (const [who, site, elsewhere] of [['staff', storeA, storeB], ['admin', storeA, storeB], ['admin', storeB, storeA]]) {
    for (const [url, body] of moves(site, elsewhere)) {
      const r = await call(tokens[who], 'POST', url, body);
      assert.ok([200, 201].includes(r.status), `${who} ${url} → ${r.status} ${r.text}`);
    }
  }
});

// PostgreSQL reads '1_0' as 10 and '0x1' as 1; JavaScript's parseInt reads 1 and 0. A site id is digits only, or refused.
const oddIds = (id) => [`${id}_0`, ` ${id}`, `${id} `, `+${id}`, `${id}.0`, `${id}e1`, `0x${id}`, `-${id}`, 'abc', '0', '2147483648',
  '99999999999999999999', 0, -id, id + 0.5, 2147483648, true];

test('a site id that is not a plain whole number is refused everywhere, before anything moves', async () => {
  const { db, ids: { widget, gadget, storeA, storeB }, call } = t;
  // The site PostgreSQL would read in `<storeA>_0`.
  await db.query(`INSERT INTO invex.locations (id, name, code, type) VALUES ($1, 'Store Ten', 'TEN', 'store')`, [storeA * 10]);
  for (const site of [storeA, storeB, storeA * 10]) await setStock(db, widget, site, 50);
  const stock = () => Promise.all([storeA, storeB, storeA * 10].map((site) => stockAt(widget, site)));
  const refused = async (who, method, url, body) => {
    const r = await call(tokens[who], method, url, body);
    assert.deepEqual([r.status, r.body?.code], [400, 'INVALID_SITE'], `${who} ${method} ${url} ${JSON.stringify(body)} → ${r.status} ${r.text.slice(0, 200)}`);
  };
  const swap = (body, from, to) => JSON.parse(JSON.stringify(body), (key, value) => (key.endsWith('location_id') && value === from ? to : value));

  for (const who of ['staff', 'admin']) {
    const all = await moves(storeA, storeB, who);
    for (const odd of oddIds(storeA)) {
      for (const [url, body] of all) {
        // A required field answers an empty value (0, false) with its own 400.
        if (odd !== 0) await refused(who, 'POST', url, swap(body, storeA, odd));
        if (odd !== 0 && JSON.stringify(swap(body, storeB, odd)) !== JSON.stringify(body)) await refused(who, 'POST', url, swap(body, storeB, odd));
      }
    }
  }
  assert.deepEqual(await stock(), [50, 50, 50]);

  const lists = ['/products', '/orders', '/records', '/transfers', '/transfers/count', '/adjustments', '/batches', '/batches/expiring', `/products/${widget}/history`, '/reports/dashboard',
    '/reports/low-stock', '/export/products', '/export/stock-report', '/export/movement-log', '/export/records', '/export/transfers'];
  const adminLists = ['/reports/expiring', '/reports/movement-log', '/forecast', '/forecast/summary', '/export/forecast', '/activity-logs'];
  for (const odd of oddIds(storeA).filter((id) => id !== true)) {
    const q = encodeURIComponent(odd);
    for (const url of lists) await refused('staff', 'GET', `${url}?location_id=${q}`);
    for (const url of [...lists, ...adminLists]) await refused('admin', 'GET', `${url}?location_id=${q}`);
    await refused('staff', 'GET', `/locations/${q}`);
    await refused('super_admin', 'PUT', `/locations/${q}`, { name: 'Renamed' });
    await refused('super_admin', 'DELETE', `/locations/${q}`);
  }
  assert.equal((await call(tokens.staff, 'GET', `/products?location_id=${storeA}&location_id=${storeB}`)).status, 400);

  const product = { name: 'New', category_id: 1, unit_price: 1 };
  const person = { username: 'odd-site', full_name: 'Odd', email: 'odd@example.com', password: 'Correct-Horse-1', role: 'staff' };
  const staffId = (await db.query(`SELECT id FROM invex.users WHERE username = 'staff-a'`)).rows[0].id;
  for (const odd of oddIds(storeA).filter(Boolean)) {
    await refused('admin', 'POST', '/products', { ...product, location_id: odd });
    await refused('admin', 'POST', '/forecast/summary', { location_id: odd });
    for (const url of ['/scan/code', '/scan/photo', '/devices']) await refused('admin', 'POST', url, { name: 'Odd', code: 'X-1', location_id: odd });
    await refused('admin', 'POST', '/users', { ...person, location_id: odd });
    await refused('admin', 'PUT', `/users/${staffId}`, { location_id: odd });
    const row = { name: 'Imported', sku: 'ODD-1', unit_price: 1, category_id: 1, location_id: odd };
    assert.equal((await call(tokens.admin, 'POST', '/import/products/commit', { rows: [row] })).status, 400, JSON.stringify(odd));
  }
  assert.equal((await db.query(`SELECT location_id FROM invex.users WHERE id = $1`, [staffId])).rows[0].location_id, storeA);

  // Digits in a string are fine, and mean the same site to the check and to the database.
  const items = [{ product_id: widget, quantity: 1 }];
  assert.equal((await call(tokens.staff, 'POST', '/transfers/request', { from_location_id: String(storeB), to_location_id: `0${storeA}`, items })).status, 201);
  assert.equal((await call(tokens.staff, 'POST', '/transfers/request', { from_location_id: storeA, to_location_id: `0${storeA}`, items })).status, 400); // the same site twice
  assert.equal((await call(tokens.staff, 'GET', `/products/${gadget}/history?location_id=`)).status, 200); // empty = not given
});

test('an account or device id that is not a plain whole number finds nothing', async () => {
  const { db, call } = t;
  const { id } = (await db.query(`SELECT id FROM invex.users WHERE username = 'staff-a'`)).rows[0];
  const device = (await db.query('SELECT max(id) AS id FROM invex.sessions WHERE user_id = $1', [id])).rows[0].id;
  const odd = (n) => oddIds(n).filter((value) => typeof value === 'string').concat(`0x${n.toString(16)}`, `${n}e0`).map(encodeURIComponent);
  for (const n of odd(id)) {
    for (const [method, url, body] of [['GET', ''], ['PUT', '', { full_name: 'X' }], ['GET', '/sessions'], ['DELETE', '/sessions'], ['DELETE', `/sessions/${device}`]]) {
      assert.equal((await call(tokens.admin, method, `/users/${n}${url}`, body)).status, 404, `${method} /users/${n}${url}`);
    }
  }
  for (const n of odd(device)) {
    assert.equal((await call(tokens.admin, 'DELETE', `/users/${id}/sessions/${n}`)).status, 404, n);
    assert.equal((await call(tokens.staff, 'DELETE', `/auth/sessions/${n}`)).status, 404, n);
  }
  assert.equal((await call(tokens.staff, 'GET', '/auth/me')).status, 200);
});

test('an address with two slashes in front leads to the start of Invex, never to another site', async () => {
  for (const path of ['//other.example', '//other.example/scan?x=1', '///other.example', '/\\other.example', '//other.example/%2e%2e']) {
    const res = await t.page(path, { redirect: 'manual' });
    assert.deepEqual([res.status, res.headers.get('location')], [302, '/'], path);
  }
});
