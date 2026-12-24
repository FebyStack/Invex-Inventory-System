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
const anyOf = (numbers) => new RegExp(`(?<![\\d.])(${numbers.flatMap((n) => [n, n.toLocaleString('en-US')]).join('|')})(?!\\d)`);
const SECRET = anyOf(NUMBERS);

let k; let box; let p; let q; let loose; let open; let label; let device;
const socket = {};
// Without the time of day and long ids: their digits can be anything.
const quiet = (what, text, secret = SECRET) => assert.doesNotMatch((typeof text === 'string' ? text : JSON.stringify(text))
  .replace(/\d\d:\d\d:\d\d[.,]\d+/g, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ''), secret, what);
const get = async (who, url) => { const r = await k.t.call(k.token[who], 'GET', url); assert.equal(r.status, 200, `${url} ${r.text}`); return r.body; };

/** Reads everything that people of the site and their shared device can open, about these products. Returns how many pages answered. */
async function walk(products, secret = SECRET, more = []) {
  const { storeA } = k.ids;
  const lots = (await k.rows('SELECT id FROM invex.product_batches WHERE product_id = ANY($1) AND location_id = $2', [products, storeA])).map((l) => l.id);
  const ids = [...new Set([...products, ...lots, storeA, k.people.a, ...more])];
  const gets = routes().filter((r) => r.startsWith('GET /api/')).map((r) => r.slice('GET /api'.length));
  assert.ok(gets.includes('/counts') && gets.length > 50);
  let answered = 0;
  for (const who of ['a', 'a2', 'device']) {
    for (const route of gets) {
      const urls = route.includes(':id') ? ids.map((id) => route.replace(':id', id).replace(':side', 'front').replace(/:\w+/g, id))
        : ['', `?location_id=${storeA}`, `?product_id=${products[0]}`, '?limit=200', '?days=3650', '?format=csv'].map((query) => route + query);
      for (const url of urls) {
        const res = await k.t.page(`/api${url}`, { headers: { Authorization: `Bearer ${k.token[who]}` } });
        const bytes = Buffer.from(await res.arrayBuffer());
        if (res.status === 200) answered += 1;
        quiet(`${who} ${url}`, /pdf/.test(res.headers.get('content-type')) ? pdfText(bytes) : bytes.toString('utf8'), secret);
      }
    }
  }
  return answered;
}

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
  const answered = await walk(open, SECRET, [label.id]);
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
    assert.deepEqual([r.status, r.code, r.left], ['refused', 'NOT_ENOUGH', null], JSON.stringify(r));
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
  // What runs out: the same answer whether there is a lot or little of it, and it says that some are not in it.
  const [{ id: order }] = await k.rows(`INSERT INTO invex.orders (order_type, user_id, source_location_id, order_date) VALUES ('OUT', $1, $2, CURRENT_DATE - 30) RETURNING id`, [k.people.a, k.ids.storeA]);
  await k.rows('INSERT INTO invex.order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 900, 1)', [order, loose]);
  const [{ quantity: had }] = await k.rows('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [loose, k.ids.storeA]);
  const holds = (n) => k.rows('UPDATE invex.product_stock SET quantity = $3 WHERE product_id = $1 AND location_id = $2', [loose, k.ids.storeA, n]);
  const runsOut = async (who = user, question = 'what runs out') => {
    const r = await askService.ask({ user: who, question, choice: { tool: 'run_out', params: { horizon: 90 } } });
    return [r.outcome, r.answer, r.rows.map((row) => row.sku)];
  };
  await holds(LOOSE * 10);
  const much = await runsOut();
  await holds(60);
  assert.deepEqual(await runsOut(), much);
  assert.match(much[1], / Products still to be counted today are left out\.$/);
  const [, all, skus] = await runsOut({ id: k.people.admin, role: 'admin' });
  assert.ok(skus.length && !all.includes('left out'), all);
  await holds(had);
  await k.rows('DELETE FROM invex.order_items WHERE order_id = $1', [order]);
  await k.rows('DELETE FROM invex.orders WHERE id = $1', [order]);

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

test('a correction of an earlier count says what it changed, not what there was', async () => {
  const r = await k.product(BEFORE);
  const counted = await k.count([[r, BEFORE - 3]]);
  assert.equal(counted.record.items[0].status, 'corrected');
  await k.rows(`UPDATE invex.count_tasks SET day = day - 1 WHERE product_id = $1`, [r]);
  await k.rows(`INSERT INTO invex.count_tasks (location_id, day, product_id) VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2)`, [k.ids.storeA, r]);
  const secret = anyOf([BEFORE, BEFORE - 3]);
  for (const who of ['a', 'a2', 'device']) {
    for (const url of [`/counts?product_id=${r}`, '/records', '/reviews']) quiet(`${who} ${url}`, await get(who, url), secret);
  }
  for (const url of [`/adjustments?product_id=${r}`, `/products/${r}/history`]) {
    const [row] = (await get('a', url)).data;
    assert.equal(Math.abs(row.quantity_change), 3);
    quiet(url, row, secret);
  }
  quiet('its answer', (await k.t.call(k.token.a, 'POST', '/sync/settle', { id: counted.id })).text, secret);
  assert.match(JSON.stringify(await get('admin', `/counts?product_id=${r}`)), secret);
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

// ---- records that ask for more than there is ----

// What there is, what is asked for, and every number that leads from one to the other.
const [HAS, ASKED, SOME] = [4567, 99_999, 10];
const FOUND = anyOf([HAS, ASKED - HAS, ASKED + HAS, HAS + SOME, HAS - SOME, ASKED - HAS - SOME]);

test('a record of more than there is does not say how many there were, whoever makes it, whatever it is and whenever it arrives', async () => {
  const { storeA, storeB } = k.ids;
  const [fresh, late] = [{}, { live: false }];
  const mine = [];
  const make = async (kind) => {
    const id = await k.product(kind === 'loose' ? HAS : { L1: [HAS, kind === 'expired' ? OLD : GOOD] });
    mine.push(id);
    await k.rows('UPDATE invex.product_stock SET low_level = 5, fill_level = 10 WHERE product_id = $1', [id]);
    await k.rows(`INSERT INTO invex.count_tasks (location_id, day, product_id) VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2)`, [storeA, id]);
    return id;
  };
  const makers = [{ by: 'a' }, { by: 'a', on: device }];
  const answers = [];
  const hear = async ({ on }, r, what) => {
    quiet(`${what} ${JSON.stringify(r)}`, r, FOUND);
    quiet(`${what}, asked again`, (await k.t.call(on?.token ?? k.token.a, 'POST', '/sync/settle', { id: r.id })).text, FOUND);
    answers.push(r);
  };
  const undone = [];
  for (const maker of makers) {
    const from = maker.on ? 'device' : 'a';
    // Out of the stock, for every reason: what is there, one lot of it, one box of it.
    for (const reason of ['used', 'other', 'damaged', 'expired']) {
      for (const how of ['loose', 'lot', 'box', 'first']) {
        if (reason === 'expired' && how === 'loose') continue;
        const id = await make(how === 'loose' ? 'loose' : reason);
        const more = how === 'lot' ? { lot: 'L1' } : how === 'box' ? { label_code: (await k.boxes(id, HAS, 'L1'))[0].code } : {};
        const what = `${from} ${reason} ${how}`;
        const no = await k.move('stock_out', [[id, ASKED, more]], { reason, note: 'why', ...maker, ...fresh });
        assert.deepEqual([no.status, no.code, no.left ?? null], ['refused', 'NOT_ENOUGH', null], `${what} ${JSON.stringify(no)}`);
        await hear(maker, no, `${what} now`);
        const r = await k.move('stock_out', [[id, ASKED, more]], { reason, note: 'why', ...maker, ...late });
        assert.equal(r.status, 'review', `${what} ${JSON.stringify(r)}`);
        assert.ok(r.reviews.includes('short'));
        const [item] = r.record.items;
        assert.deepEqual([item.product_id, item.quantity, item.too_many, item.short, item.on_hand], [id, ASKED, true, null, null], what);
        assert.ok(item.lots.every((lot) => lot.quantity === null), what);
        await hear(maker, r, `${what} later`);
        undone.push([maker, r.record.undo]);
      }
    }
    // To the other site.
    const away = await make();
    const no = await k.send([[away, ASKED]], { ...maker, ...fresh });
    assert.equal(no.code, 'NOT_ENOUGH');
    await hear(maker, no, `${from} transfer now`);
    const sent = await k.send([[away, ASKED]], { ...maker, ...late });
    assert.deepEqual([sent.status, sent.record.items[0].too_many], ['review', true]);
    await hear(maker, sent, `${from} transfer later`);
    // Into the stock, from outside and from the other site.
    for (const at of [fresh, late]) {
      const more = await make();
      const kept = await k.move('stock_in', [[more, ASKED, { lot: 'L1', expiry: GOOD }]], { ...maker, ...at });
      assert.deepEqual([kept.status, kept.record.items[0].quantity, kept.record.items[0].on_hand], ['saved', ASKED, null], JSON.stringify(kept));
      await hear(maker, kept, `${from} stock in`);
      const other = await make();
      await k.move('stock_in', [[other, SOME, { lot: 'B1', expiry: GOOD }]], { by: 'b', site: storeB });
      const coming = await k.send([[other, SOME]], { by: 'b', site: storeB, to: storeA });
      const got = await k.receive(coming.record.id, [[other, SOME]], { ...maker, site: storeA, ...at });
      assert.deepEqual([got.status, got.record.items[0].received, got.record.items[0].on_hand], ['saved', SOME, null]);
      await hear(maker, got, `${from} received`);
    }
  }
  const transfers = (await k.rows('SELECT id FROM invex.transfers')).map((t) => t.id);
  const orders = (await k.rows('SELECT id FROM invex.orders')).map((o) => o.id);
  const looked = mine.slice(0, 5);

  // While they stand and wait: what was taken is what there was.
  await walk(looked, FOUND, [...transfers, ...orders]);
  const own = (await get('a', '/reviews?limit=200')).data.filter((r) => mine.includes(r.product_id));
  assert.deepEqual([...new Set(own.map((r) => r.kind))].sort(), ['expired_lot', 'short', 'write_off'].filter((kind) => own.some((r) => r.kind === kind)));
  assert.ok(own.length > 10 && own.every((r) => r.quantity === null && r.product_name && r.made_by));
  assert.deepEqual([own.find((r) => r.kind === 'short').details.asked, own.find((r) => r.kind === 'short').details.had], [ASKED, null], 'what they said themselves stays');
  const lines = (await get('a', '/records?limit=200')).data.flatMap((r) => r.items).filter((i) => i.too_many);
  assert.ok(lines.length > 10 && lines.every((i) => i.quantity === null && i.short === null && i.product_name));
  assert.match(JSON.stringify([await get('admin', '/reviews?limit=200'), await get('admin', '/records?limit=200')]), FOUND, 'admins see it');
  for (const file of ['records', 'transfers']) {
    const [staff, admin] = await Promise.all(['a', 'admin'].map(async (who) => (await k.t.call(k.token[who], 'GET', `/export/${file}?location_id=${storeA}`)).text));
    assert.ok(staff.split('\n').length > 2, file);
    quiet(`${file} for staff`, staff, FOUND);
    if (file === 'records') assert.match(admin, FOUND, 'admins see it in the file too');
  }
  const name = async (id) => (await k.rows('SELECT name FROM invex.products WHERE id = $1', [id]))[0].name;
  const user = { id: k.people.a, role: 'staff', location_id: storeA };
  const ask = async () => {
    for (const [tool, params] of [['product_movements', { product: await name(mine[0]) }], ['orders', {}], ['top_movers', { direction: 'fast' }], ['run_out', {}]]) {
      const r = await askService.ask({ user, question: `about ${tool} ${randomUUID()}`, choice: { tool, params } });
      assert.ok(['answered', 'no_rows'].includes(r.outcome), `${tool} ${r.outcome}`);
      quiet(tool, r, FOUND);
    }
    await k.db.query('BEGIN');
    await k.rows(`SELECT set_config('ask.location_id', $1, true), set_config('ask.role', 'staff', true)`, [String(storeA)]);
    for (const { table_name } of await k.rows(`SELECT table_name FROM information_schema.views WHERE table_schema = 'invex' AND table_name LIKE 'ask\\_v\\_%'`)) {
      quiet(table_name, await k.rows(`SELECT * FROM invex.${table_name}`), FOUND);
    }
    await k.db.query('COMMIT');
  };
  await ask();

  // Once they are undone it is the number again.
  for (const [{ on }, { kind, id }] of undone) {
    const who = on ? await on.who(k.people.a, `undo:${kind}:${id}`, '2580', [null]) : undefined;
    const r = await k.t.call(on?.token ?? k.token.a, 'POST', `/records/${kind}/${id}/undo`, { who });
    assert.equal(r.status, 200, r.text);
    quiet(`undo ${kind} ${id}`, r.text, FOUND);
  }
  for (const id of (await k.rows(`SELECT id FROM invex.transfers WHERE status = 'in_transit'`)).map((t) => t.id)) {
    const off = await k.step('admin', id, 'cancel', { reason: 'Too many' });
    assert.equal(off.status, 200, off.text);
    const back = await k.step('a', id, 'confirm-back');
    assert.equal(back.status, 200, back.text);
    quiet(`transfer ${id} is back`, back.text, FOUND);
  }
  assert.equal(await k.stock(mine[0], storeA), HAS);
  await walk(looked, FOUND, [...transfers, ...orders]);
  await ask();

  // Written off by an admin, or all of it used at once: what was taken, and how much that is a day, is what there was.
  const [gone, used] = [await make(), await make()];
  const off = await k.move('stock_out', [[gone, ASKED]], { reason: 'damaged', note: 'why', by: 'a', live: false });
  assert.equal((await k.decide((await k.reviews(off)).find((r) => r.kind === 'write_off').id, { action: 'approve' })).status, 200);
  await k.move('stock_out', [[used, ASKED]], { reason: 'used', by: 'a', live: false });
  assert.deepEqual([await k.stock(gone), await k.stock(used)], [0, 0]);
  await k.rows(`UPDATE invex.orders SET order_date = order_date - INTERVAL '40 days' WHERE id IN (SELECT order_id FROM invex.order_items WHERE product_id = $1)`, [used]);
  await walk([gone, used], FOUND);
  const [{ id: correction }] = await k.rows('SELECT id FROM invex.stock_adjustments WHERE product_id = $1', [gone]);
  quiet('the correction', await get('a', `/adjustments/${correction}`), FOUND);
  assert.equal((await get('admin', `/adjustments/${correction}`)).data.quantity_change, HAS);
  await ask();
  const run_out = (who) => askService.ask({ user: who, question: `run out ${randomUUID()}`, choice: { tool: 'run_out', params: {} } });
  const ofUsed = async (who) => (await run_out(who)).rows.filter((r) => r.product_name.startsWith('MOVE')).map((r) => r.avg_daily_usage);
  assert.ok((await ofUsed(user)).every((n) => n === null));
  assert.ok((await ofUsed({ id: k.people.admin, role: 'admin' })).some((n) => n > 0), 'admins see it');
  await runScan({ silent: true });
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  quiet('live', socket.a.messages, FOUND);
  quiet('push', box.got.filter((g) => g.name === 'a').map((g) => g.message), FOUND);
  assert.ok(answers.length > 40);
});
