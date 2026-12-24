// What the server answers when a request cannot be read, offers another protocol, or the database is away. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Client } = require('pg');
const { signIn, DB } = require('./setup');
const { start, routes } = require('./api');

let t; let admin;
before(async () => { t = await start(); admin = await signIn(t.db, t.ids.admin); });
after(() => t.stop());

test('what cannot be read is refused in our own words, not those of a library', async () => {
  const gzip = { 'Content-Encoding': 'gzip' };
  for (const r of [
    await t.call(admin, 'GET', '/products/%ff'),
    await t.call(admin, 'POST', '/categories', Buffer.from('not packed'), gzip),
    await t.call(admin, 'POST', '/categories', Buffer.from('{}'), { 'Content-Encoding': 'zz' }),
    await t.call(admin, 'POST', '/categories', Buffer.from('{"name":')),
  ]) {
    assert.ok(r.status >= 400 && r.status < 500, r.text);
    assert.equal(r.body.message, 'The request could not be read.');
  }
  assert.equal((await t.call(admin, 'GET', '/products?search[toString]=1')).body.message, 'Give the search only once.');
});

test('a field name of 90,000 characters costs nothing', async () => {
  const started = process.cpuUsage();
  const r = await t.call(admin, 'POST', '/categories', { [`${'['.repeat(90_000)}\n`]: [1] });
  assert.deepEqual([r.status, r.body.message], [400, 'The value must be one value, not a list.']);
  assert.ok(process.cpuUsage(started).user < 500_000, `${process.cpuUsage(started).user} µs`);
});

test('something else than an object in a list is refused, never an error of ours', async () => {
  const { storeA, storeB, widget } = t.ids;
  const now = new Date().toISOString();
  const lists = [
    ['POST', '/import/products/commit', (rows) => ({ rows })],
    ['POST', '/products', (levels) => ({ name: 'Odd', category_id: 1, levels })],
    ['POST', '/products', (barcodes) => ({ name: 'Odd', category_id: 1, barcodes })],
    ['PUT', `/products/${widget}`, (levels) => ({ levels })],
    ['PUT', `/products/${widget}`, (barcodes) => ({ barcodes })],
    ['POST', '/transfers/request', (items) => ({ from_location_id: storeA, to_location_id: storeB, items })],
    ['POST', '/transfers/1/resolve', (items) => ({ items })],
    ['POST', '/reviews/1/decide', (items) => ({ action: 'apply', items })],
  ];
  for (const odd of [null, 0, 7, true, 'text']) {
    for (const [method, url, body] of lists) {
      const r = await t.call(admin, method, url, body([odd]));
      assert.equal(r.status, 400, `${method} ${url} ${JSON.stringify(body([odd]))}: ${r.text}`);
    }
    for (const url of ['/sync', '/sync/handover']) {
      const more = url === '/sync' ? {} : { from_user_id: t.ids.user };
      assert.equal((await t.call(admin, 'POST', url, { device_time: now, records: [odd], ...more })).status, 200, `${url} ${odd}`);
      for (const kind of ['stock_in', 'stock_out', 'count', 'transfer_send', 'transfer_receive', 'write_off']) {
        const record = { id: `odd-${kind}-${String(odd)}-${url.length}-000000`, v: 1, kind, location_id: storeA, made_at: now, data: { reason: 'used', to_location_id: storeB, transfer_id: 1, items: [odd] } };
        assert.equal((await t.call(admin, 'POST', url, { device_time: now, records: [record], ...more })).status, 200, `${url} ${kind} ${odd}`);
      }
    }
  }
});

test('a number in an address is only a number: what PostgreSQL would also read as 1 reaches no route', async () => {
  const { rows: [before] } = await t.db.query('SELECT count(*) FILTER (WHERE is_deleted)::int AS deleted, min(id)::int AS first FROM invex.products');
  assert.equal(before.first, 1);
  for (const route of routes().filter((r) => /:id\b/.test(r))) {
    const [method, path] = route.split(' ');
    for (const id of ['0_1', '0x1', '+1', '%201']) {
      const r = await t.call(admin, method, path.replace('/api', '').replace(':id', id).replace(/:\w+/g, '1'), method === 'GET' || method === 'DELETE' ? undefined : {});
      assert.ok(r.status >= 400 && r.status < 500, `${route} ${id}: ${r.status} ${r.text}`);
    }
  }
  const { rows: [after] } = await t.db.query('SELECT count(*) FILTER (WHERE is_deleted)::int AS deleted, min(id)::int AS first FROM invex.products');
  assert.deepEqual(after, before);
});

test('a request that offers another protocol gets its ordinary answer', async () => {
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: t.port, path: '/api/health', agent: false, headers: { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABkAARAAAAAAAIAAAAA' } },
      (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 200);
  (await t.openSocket(admin)).terminate(); // and the live connection still opens
});

test('with the database away every route says so with 503, and works again when it is back', async () => {
  const other = new Client({ ...DB, database: 'postgres' });
  await other.connect();
  const { rows: [{ pid }] } = await t.db.query('SELECT pg_backend_pid() AS pid');
  try {
    await other.query(`ALTER DATABASE ${DB.database} ALLOW_CONNECTIONS false`);
    await other.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> $2', [DB.database, pid]);
    for (const [method, url, body] of [['GET', '/products'], ['GET', '/auth/me'], ['POST', '/auth/login', { username: 'admin', password: 'x' }], ['GET', '/export/products']]) {
      const r = await t.call(admin, method, url, body);
      assert.deepEqual([r.status, r.body.message], [503, 'Invex cannot reach its database. Try again in a moment.'], url);
    }
  } finally {
    await other.query(`ALTER DATABASE ${DB.database} ALLOW_CONNECTIONS true`);
    await other.end();
  }
  assert.equal((await t.call(admin, 'GET', '/products')).status, 200);
});
