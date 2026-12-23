// Who counts must not know how many there should be. While a product is among today's counts and nobody has counted it, every route,
// file, refusal, live update and notification that staff can reach is read, and none of them may hold the number. A new route is walked by
// itself. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { countKit, GOOD, LATER, OLD, ago } = require('./countKit');
const { routes, pdfText } = require('./api');
const { shareDevice, setPin } = require('./pins');
const { pushBox } = require('./pushBox');
const askModel = require('../../backend/models/askModel');
const askService = require('../../backend/services/askService');
const { runScan } = require('../../backend/services/notificationService');
const { tick } = require('../../backend/services/restockService');

// Pieces of today's products, lot by lot, in a labelled box and loose: numbers that appear nowhere else. FILL less the stock is what the
// restock list would order. BEFORE is what an earlier count expected.
const [A, B, EXPIRED, BOX, LOOSE, BEFORE] = [7919, 1187, 613, 6361, 5381, 9203];
const FILL = 50_000;
const NUMBERS = [A, B, EXPIRED, BOX, LOOSE, BEFORE];
NUMBERS.push(A + B, A + B + EXPIRED, FILL - A - B, FILL - BOX, FILL - LOOSE, A + B + EXPIRED + BOX + LOOSE, A + B + BOX + LOOSE);
const SECRET = new RegExp(`(?<![\\d.])(${NUMBERS.flatMap((n) => [n, n.toLocaleString('en-US')]).join('|')})(?!\\d)`);

let k; let box; let p; let q; let loose; let open; let label; let device;
const socket = {};
// Without the time of day and long ids: their digits can be anything.
const quiet = (what, text) => assert.doesNotMatch((typeof text === 'string' ? text : JSON.stringify(text))
  .replace(/\d\d:\d\d:\d\d[.,]\d+/g, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ''), SECRET, what);
const get = async (who, url) => { const r = await k.t.call(k.token[who], 'GET', url); assert.equal(r.status, 200, `${url} ${r.text}`); return r.body; };

before(async () => {
  k = await countKit();
  box = await pushBox();
  const { storeA, storeB } = k.ids;
  for (const who of ['a', 'a2', 'admin']) await setPin(k.t, k.people[who], '2580');
  device = await shareDevice(k.t, { name: 'Front', site: storeA });
  k.token.device = device.token;
  for (const who of ['a', 'admin']) {
    socket[who] = await k.t.openSocket(k.token[who]);
    assert.equal((await k.t.call(k.token[who], 'POST', '/push/subscribe', box.subscribe(who))).status, 200);
  }
  p = await k.product({ L1: [A, GOOD], L2: [B, LATER], L0: [EXPIRED, OLD] });
  q = await k.product({ L1: [BOX, GOOD] });
  loose = await k.product(LOOSE);
  open = [p, q, loose];
  [label] = await k.boxes(q, BOX, 'L1');
  await k.rows(`INSERT INTO invex.categories (name) VALUES ('Secret')`);
  await k.rows(`UPDATE invex.products SET category_id = (SELECT id FROM invex.categories WHERE name = 'Secret'), unit_price = 1 WHERE id = ANY($1)`, [open]);
  await k.rows('UPDATE invex.product_stock SET low_level = $2, fill_level = $2 WHERE product_id = ANY($1) AND location_id = $3', [open, FILL, storeA]);
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) SELECT unnest($1::int[]), $2, 3', [open, storeB]);
  // Counted the day before yesterday: 3 were missing then.
  await k.rows(`INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, status, counted_by) VALUES ($1, $2, now() - INTERVAL '50 hours', $3, $3, 'matched', $4)`,
    [storeA, p, BEFORE, k.people.a]);
  await k.rows(`INSERT INTO invex.count_tasks (location_id, day, product_id) SELECT $1, (now() AT TIME ZONE 'Asia/Manila')::date, unnest($2::int[])`, [storeA, open]);
});
after(async () => { await box?.stop(); await k?.t.stop(); });

test('admins do see it, except where they count', async () => {
  for (const url of ['/products', '/batches', '/restock', '/locations/inventory-matrix']) assert.match(JSON.stringify(await get('admin', `${url}?location_id=${k.ids.storeA}`)), SECRET, url);
});

test('no page, list or file that staff can open holds the number', async () => {
  const { storeA } = k.ids;
  const lots = (await k.rows('SELECT id FROM invex.product_batches WHERE product_id = ANY($1) AND location_id = $2', [open, storeA])).map((l) => l.id);
  const ids = [...open, ...lots, label.id, storeA, k.people.a];
  const gets = routes().filter((r) => r.startsWith('GET /api/')).map((r) => r.slice('GET /api'.length));
  assert.ok(gets.includes('/counts') && gets.length > 50);
  let answered = 0;
  for (const who of ['a', 'a2', 'device']) {
    for (const route of gets) {
      const urls = route.includes(':id') ? ids.map((id) => route.replace(':id', id).replace(':side', 'front').replace(/:\w+/g, id))
        : ['', `?location_id=${storeA}`, `?product_id=${p}`, '?limit=200', '?days=3650', '?format=csv'].map((query) => route + query);
      for (const url of urls) {
        const res = await k.t.page(`/api${url}`, { headers: { Authorization: `Bearer ${k.token[who]}` } });
        const bytes = Buffer.from(await res.arrayBuffer());
        if (res.status === 200) answered += 1;
        quiet(`${who} ${url}`, /pdf/.test(res.headers.get('content-type')) ? pdfText(bytes) : bytes.toString('utf8'));
      }
    }
  }
  assert.ok(answered > 200, `${answered} pages were read`);
});

test('where the number would be there is null, and the rest stays', async () => {
  const { storeA } = k.ids;
  const product = (await get('a', '/products')).data.find((x) => x.id === p);
  assert.deepEqual([product.location_stock, product.earliest_expiry !== null], [null, true]);
  assert.equal((await get('a', `/products/${p}`)).data.total_stock, null);
  assert.deepEqual((await get('a', `/products/${p}/stock`)).data.map((s) => s.quantity), [null]);
  const row = (await get('a', '/locations/inventory-matrix')).data.find((x) => x.id === p);
  assert.deepEqual([row.by_location, row.total], [{ [storeA]: null }, null]);
  assert.deepEqual((await get('a', '/batches')).data.filter((b) => b.product_id === p).map((b) => b.quantity), [null, null, null]);
  assert.deepEqual((await get('a', '/batches/expired')).data.map((b) => [b.product_id, b.quantity, b.reported, b.left]), [[p, null, null, null]]);
  const wanted = (await get('a', '/restock')).data.find((r) => r.product.id === p);
  assert.deepEqual([wanted.on_hand, wanted.expired, wanted.amount, wanted.state], [null, null, null, 'to_order']);
  assert.equal((await get('a', '/reports/low-stock')).data.find((r) => r.product_id === p).current_stock, null);
  for (const who of ['a', 'device']) {
    const [before] = (await get(who, `/counts?product_id=${p}`)).data;
    assert.deepEqual([before.counted, before.expected, before.difference, before.reported], [null, null, null, null], 'an earlier count tells nothing');
  }
  const pdf = await k.t.page('/api/restock.pdf', { headers: { Authorization: `Bearer ${k.token.a}` } });
  assert.match(pdfText(Buffer.from(await pdf.arrayBuffer())), /./);
  const csv = await (await k.t.page('/api/export/stock-report?format=csv', { headers: { Authorization: `Bearer ${k.token.a}` } })).text();
  assert.match(csv, /MOVE001/);
});

test('what the device keeps has no number, for admins neither', async () => {
  for (const who of ['a', 'admin', 'device']) {
    const snapshot = (await k.t.call(k.token[who], 'GET', `/sync/snapshot?location_id=${k.ids.storeA}`)).body;
    quiet(who, { ...snapshot, server_time: null });
    assert.deepEqual(snapshot.counts.items, open.map((product_id) => ({ product_id, done: false })));
    const product = snapshot.products.find((x) => x.id === p);
    assert.deepEqual([product.on_hand, product.lots.map((l) => [l.lot, l.quantity])], [null, [['L0', null], ['L1', null], ['L2', null]]]);
    const kept = snapshot.labels.find((x) => x.code === label.code);
    assert.deepEqual([kept.status, kept.pieces, kept.pieces_left], ['in_stock', null, null]);
    quiet('tasks', (await k.t.call(k.token[who], 'GET', `/counts/today?location_id=${k.ids.storeA}`)).text);
  }
});

test('a scan has no number: to count for nobody, otherwise not for staff', async () => {
  const [{ sku }] = await k.rows('SELECT sku FROM invex.products WHERE id = $1', [p]);
  await k.rows(`INSERT INTO invex.product_barcodes (product_id, code) VALUES ($1, '04006381333931') ON CONFLICT DO NOTHING`, [p]);
  assert.ok(sku);
  for (const code of [label.code, '4006381333931']) {
    for (const who of ['a', 'admin', 'device']) {
      const r = await k.t.call(k.token[who], 'POST', '/scan/code', { code, location_id: k.ids.storeA, for: 'count' });
      assert.equal(r.status, 200, r.text);
      quiet(`${who} count`, r.text);
      assert.equal('on_hand' in r.body.product, false);
      assert.ok(r.body.product.lots.every((lot) => !('quantity' in lot)));
    }
    for (const who of ['a', 'device']) {
      const r = await k.t.call(k.token[who], 'POST', '/scan/code', { code, location_id: k.ids.storeA });
      quiet(`${who} scan`, r.text);
      assert.equal(r.body.product.on_hand, null);
    }
    assert.match((await k.t.call(k.token.admin, 'POST', '/scan/code', { code, location_id: k.ids.storeA })).text, SECRET);
  }
});

test('refusals and answers of other records say nothing either', async () => {
  const answers = [
    await k.move('stock_out', [[p, 99_999]], { reason: 'used' }),
    await k.move('stock_out', [[p, 99_999]], { reason: 'expired' }),
    await k.move('stock_out', [[p, 99_999, { lot: 'L1' }]], { reason: 'used' }),
    await k.move('stock_out', [[q, 99_999, { label_code: label.code }]], { reason: 'used' }),
    await k.move('stock_out', [[loose, 99_999]], { reason: 'damaged' }),
    await k.send([[p, 99_999]]),
  ];
  for (const [i, r] of answers.entries()) {
    assert.deepEqual([r.status, r.code, 'left' in r], ['refused', 'NOT_ENOUGH', false], JSON.stringify(r));
    assert.match(r.message, /^There are not that many pieces of MOVE\d+ here\. Count it first\.$/);
    quiet(`refusal ${i}`, r);
  }
  assert.match(JSON.stringify(await k.move('stock_out', [[p, 99_999]], { reason: 'used', by: 'admin' })), SECRET, 'an admin hears it');
  // One that is saved: what was taken, not what is left. Putting it back keeps the numbers of this test.
  for (const at of [{}, { live: false, made_at: ago(1) }]) {
    const r = await k.move('stock_out', [[p, 1]], { reason: 'used', ...at });
    assert.deepEqual([r.record.items[0].quantity, r.record.items[0].on_hand], [1, null]);
    const again = await k.t.call(k.token.a, 'POST', '/sync/settle', { id: r.id });
    assert.equal(again.body.record.record.items[0].on_hand, null);
    assert.equal((await k.undo('a', r.record.undo)).status, 200);
  }
  for (const url of ['/reviews?limit=200', '/records?limit=200', `/products/${p}/history`, '/notifications']) quiet(url, await get('a', url));
});

test('nor does Ask, whichever way it is asked', async () => {
  const user = { id: k.people.a, role: 'staff', location_id: k.ids.storeA };
  const [{ name }] = await k.rows('SELECT name FROM invex.products WHERE id = $1', [p]);
  for (const [tool, params] of [['stock_of_product', { product: name }], ['run_out', { product: name }], ['run_out', {}], ['low_stock', {}],
    ['expiring_batches', { status: 'expired' }], ['expiring_batches', { days: 365 }], ['top_movers', { direction: 'slow' }], ['product_movements', { product: name }], ['orders', {}]]) {
    const r = await askService.ask({ user, question: `about ${tool}`, choice: { tool, params } });
    assert.ok(['answered', 'no_rows'].includes(r.outcome), `${tool} ${r.outcome}`);
    quiet(tool, r);
  }
  const one = await askService.ask({ user, question: 'how many', choice: { tool: 'stock_of_product', params: { product: name } } });
  assert.equal(one.answer, `${name} is to be counted today. Its number shows after that.`);
  assert.deepEqual([one.rows[0].on_hand, one.rows[0].expired, one.rows[0].low_level], [null, null, FILL]);
  const boss = await askService.ask({ user: { id: k.people.admin, role: 'admin' }, question: 'how many', choice: { tool: 'stock_of_product', params: { product: name } } });
  assert.match(JSON.stringify(boss.rows), SECRET);

  // The views of written questions. Movements can be added up there, as in Records; no view gives the stock itself.
  const views = await k.rows(`SELECT table_name FROM information_schema.views WHERE table_schema = 'invex' AND table_name LIKE 'ask\\_v\\_%'`);
  assert.ok(views.length > 8);
  await k.db.query('BEGIN');
  await k.rows(`SELECT set_config('ask.location_id', $1, true), set_config('ask.role', 'staff', true)`, [String(k.ids.storeA)]);
  for (const { table_name } of views) quiet(table_name, await k.rows(`SELECT * FROM invex.${table_name}`));
  assert.deepEqual(await k.rows('SELECT on_hand, expired FROM invex.ask_v_stock WHERE product = $1', [name]), [{ on_hand: null, expired: null }]);
  assert.deepEqual(await k.rows('SELECT sum(quantity) AS n, count(*)::int AS lots FROM invex.ask_v_batches WHERE product = $1', [name]), [{ n: null, lots: 3 }]);
  await k.db.query('COMMIT');
  assert.ok(await askModel.stockOfProduct(p, k.ids.storeA));
});

test('live updates, the bell and pushes do not', async () => {
  await runScan({ silent: true });
  await k.rows(`UPDATE invex.locations SET open_time = '00:00', close_time = '23:59'`);
  await tick(new Date());
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  for (const who of ['a', 'admin']) {
    quiet(`${who} push`, box.got.filter((g) => g.name === who).map((g) => g.message));
    quiet(`${who} live`, socket[who].messages);
    quiet(`${who} bell`, await get(who, '/notifications?limit=200'));
  }
  assert.ok(socket.a.messages.some((m) => m.type === 'notification:new'));
});

test('once it is counted everybody sees it, and once that is undone nobody does', async () => {
  const counted = await k.count([[loose, LOOSE - 2]], { id: randomUUID() });
  assert.deepEqual([counted.record.items[0].expected, counted.record.items[0].on_hand], [LOOSE, LOOSE - 2]);
  const seen = async () => (await get('a', '/products')).data.find((x) => x.id === loose).location_stock;
  assert.equal(Number(await seen()), LOOSE - 2);
  assert.equal((await get('a', `/counts?product_id=${loose}`)).data[0].expected, LOOSE);
  assert.equal((await k.undo('a', counted.record.undo)).status, 200);
  assert.equal(await seen(), null);
  quiet('the count that was undone', await get('a', `/counts?product_id=${loose}`));
  quiet('its first answer', (await k.t.call(k.token.a, 'POST', '/sync/settle', { id: counted.id })).text);
  // Refused by an admin: count again, without the number.
  const off = await k.count([[q, 5]]);
  assert.equal(off.record.items[0].status, 'waiting');
  const [review] = await k.waiting(q, 'count_difference');
  assert.match(JSON.stringify((await get('a', '/reviews')).data.find((r) => r.id === review.id)), SECRET);
  assert.equal((await k.decide(review.id, { action: 'refuse' })).status, 200);
  quiet('the review', await get('a', '/reviews?limit=200'));
  assert.match(JSON.stringify(await get('admin', '/reviews?limit=200')), SECRET);
});
