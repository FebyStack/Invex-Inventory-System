// The receiving side counts before it sees the number sent: every route, live update and notification that it can reach is
// read while a transfer is on its way, and none of them may hold that number. A new route is walked by itself.
// Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ExcelJS = require('exceljs');
const { kit, GOOD } = require('./transferKit');
const { routes, pdfText } = require('./api');
const { shareDevice, setPin } = require('./pins');
const { pushBox } = require('./pushBox');
const transferReminder = require('../../backend/services/transferReminder');
const askModel = require('../../backend/models/askModel');
const { runScan } = require('../../backend/services/notificationService');

// Pieces sent (in no box, and as one box), asked for, and left at the sender's: numbers that appear nowhere else.
const [LOOSE, BOX, ASKED, LEFT] = [7919, 6361, 8123, 1187];
const SECRET = new RegExp([LOOSE, BOX, ASKED, LEFT, LOOSE + BOX].flatMap((n) => [n, n.toLocaleString('en-US')]).join('|'));
const DAY = 86_400_000;

let k; let box; let transfer; let p; let q; let label; let device; let other;
const socket = {};
// Without the time of day and the random ids: their digits can be anything.
const quiet = (what, text) => {
  const said = (typeof text === 'string' ? text : JSON.stringify(text)).replace(/\d\d:\d\d:\d\d[.,]\d+|\b[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '');
  assert.equal(said.match(new RegExp(`.{0,40}(${SECRET.source}).{0,20}`))?.[0], undefined, what);
};

before(async () => {
  k = await kit();
  box = await pushBox();
  const { storeB } = k.ids;
  for (const who of ['b', 'b2', 'admin']) await setPin(k.t, k.people[who], '2580');
  device = await shareDevice(k.t, { name: 'Back', site: storeB });
  k.token.device = device.token;
  for (const who of ['b', 'a', 'admin']) { // a shared device gets neither
    socket[who] = await k.t.openSocket(k.token[who]);
    assert.equal((await k.t.call(k.token[who], 'POST', '/push/subscribe', box.subscribe(who))).status, 200);
  }
  p = await k.product({ L1: [LOOSE + LEFT, GOOD] });
  q = await k.product({ L1: [0, GOOD] });
  other = await k.product({ L1: [3, GOOD] }, { site: storeB });
  await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity, low_level, fill_level) VALUES ($1, $2, 0, 2, 4), ($3, $2, 0, 2, 4)', [p, storeB, q]);
  [label] = (await k.t.call(k.token.admin, 'POST', '/labels', { product_id: q, count: 1, pieces: BOX, lot: 'L1', expiry: GOOD })).body.data;
  k.saved(await k.sync('stock_in', { items: [{ product_id: q, label_code: label.code }] }, { by: 'a', site: k.ids.storeA }));
  const asked = await k.request([[p, ASKED]], { by: 'b2' });
  const sending = await k.send([[p, LOOSE], [q, BOX, { label_code: label.code }]], { request_id: asked.id });
  transfer = { ...k.saved(sending), sending };
  await k.rows(`UPDATE invex.transfers SET sent_at = now() - INTERVAL '25 hours' WHERE id = $1`, [transfer.id]);
});
after(async () => { await box?.stop(); await k?.t.stop(); });

const list = async (who) => (await k.t.call(k.token[who], 'GET', '/transfers?limit=200')).text;
const asking = (who) => k.t.call(k.token[who], 'GET', `/transfers/${transfer.id}/sent`);

test('the sending side sees it by itself', async () => {
  for (const seen of [JSON.stringify(await k.details('a', transfer.id)), await list('a')]) assert.match(seen, SECRET);
  assert.match((await k.t.call(k.token.a, 'GET', '/records')).text, SECRET);
  for (const file of ['movement-log', 'transfers']) assert.match((await k.t.call(k.token.a, 'GET', `/export/${file}?format=csv`)).text, SECRET, file);
});

test('who works at every site can count it too: they see it only when they ask for it', async () => {
  const { storeA } = k.ids;
  for (const site of [null, storeA]) { // an account that has a site as well is no different
    await k.rows('UPDATE invex.users SET location_id = $1 WHERE id = $2', [site, k.people.admin]);
    for (const who of ['admin', 'boss']) {
      quiet(`${who} list`, await list(who));
      const seen = await k.details(who, transfer.id);
      quiet(`${who} details`, seen);
      assert.deepEqual([seen.on_the_way, seen.items.map((i) => [i.requested, i.sent])], [null, [[null, null], [null, null]]]);
      const { status, body: { data } } = await asking(who);
      assert.deepEqual([status, data.on_the_way, data.items.map((i) => [i.requested, i.sent])], [200, LOOSE + BOX, [[ASKED, LOOSE], [null, BOX]]]);
      assert.deepEqual([data.actions, data.timeline], [seen.actions, seen.timeline]);
    }
  }
  await k.rows('UPDATE invex.users SET location_id = NULL WHERE id = $1', [k.people.admin]);
  for (const who of ['a', 'b', 'device']) assert.equal((await asking(who)).status, 403, who);
  assert.equal((await k.t.call(k.token.admin, 'GET', '/transfers/999999/sent')).status, 404);
});

// Where who works at every site finds the number: only where they look it up.
const LOOKED_UP = ['/audit-logs', '/export/movement-log', '/products/:id/history', '/records', '/reports/movement-log', '/transfers/:id/sent'];

test('nor does it come to them on any other page: the number is only where it is looked up', async () => {
  const { storeA, storeB } = k.ids;
  const sent = new RegExp([LOOSE, LOOSE + BOX, ASKED].flatMap((n) => [n, n.toLocaleString('en-US')]).join('|')); // the box came in by a stock in, which has its number too
  const ids = [transfer.id, p, q, label.id, storeA, storeB];
  for (const who of ['admin', 'boss']) {
    const loud = new Set();
    for (const route of routes().filter((r) => r.startsWith('GET /api/')).map((r) => r.slice('GET /api'.length))) {
      const urls = route.includes(':') ? ids.map((id) => route.replace(':side', 'front').replace(/:\w+/g, id))
        : ['', `?location_id=${storeA}`, `?location_id=${storeB}`, '?days=7'].map((query) => route + query);
      for (const url of urls) {
        const { text } = await k.t.call(k.token[who], 'GET', url);
        if (sent.test(text.replace(/\d\d:\d\d:\d\d[.,]\d+/g, ''))) loud.add(route);
      }
    }
    assert.deepEqual([...loud].sort(), LOOKED_UP, who);
  }
});

test('no page, list, file or search of the receiving side holds the number', async () => {
  const { storeA, storeB } = k.ids;
  const ids = [transfer.id, p, q, label.id, storeA, storeB, k.people.b2];
  const gets = routes().filter((r) => r.startsWith('GET /api/')).map((r) => r.slice('GET /api'.length));
  assert.ok(gets.includes('/transfers/:id') && gets.length > 50);
  let answered = 0;
  for (const who of ['b', 'b2', 'device']) {
    for (const route of gets) {
      const urls = route.includes(':id') ? ids.map((id) => route.replace(':id', id).replace(':side', 'front').replace(/:\w+/g, id))
        : ['', `?location_id=${storeB}`, `?location_id=${storeA}`, `?product_id=${p}`, `?limit=200&status=in_transit`, '?format=csv'].map((query) => route + query);
      for (const url of urls) {
        const res = await k.t.page(`/api${url}`, { headers: { Authorization: `Bearer ${k.token[who]}` } });
        const bytes = Buffer.from(await res.arrayBuffer());
        if (res.status === 200) answered += 1;
        quiet(`${who} ${url}`, /pdf/.test(res.headers.get('content-type')) ? pdfText(bytes) : bytes.toString('utf8'));
        quiet(`${who} ${url} headers`, JSON.stringify([...res.headers].filter(([name]) => name !== 'content-length')));
      }
    }
  }
  assert.ok(answered > 200, `${answered} pages were read`);
  for (const who of ['b', 'device']) {
    const seen = await k.details(k.token[who], transfer.id);
    assert.deepEqual([seen.on_the_way, seen.items.map((i) => [i.requested, i.sent, i.received])], [null, [[null, null, null], [null, null, null]]]);
    assert.equal('lots' in seen.items[0], false);
    const snapshot = (await k.t.call(k.token[who], 'GET', '/sync/snapshot')).body;
    assert.deepEqual(snapshot.transfers.map((x) => [x.id, x.status, x.items]), [[transfer.id, 'in_transit', [{ product_id: p }, { product_id: q }]]]);
    const travelling = snapshot.labels.find((x) => x.code === label.code);
    assert.deepEqual(travelling, { code: label.code, product_id: q, lot: 'L1', expiry: GOOD, status: 'in_transit' });
  }
});

test('nor do the files for Excel, for admins the one of transfers neither', async () => {
  const cells = async (who, url) => {
    const res = await k.t.page(`/api${url}`, { headers: { Authorization: `Bearer ${k.token[who]}` } });
    assert.equal(res.status, 200, url);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(await res.arrayBuffer()));
    return JSON.stringify(book.worksheets[0].getSheetValues());
  };
  const files = routes().filter((r) => r.startsWith('GET /api/export/')).map((r) => `${r.slice('GET /api'.length)}?format=xlsx`);
  assert.ok(files.includes('/export/transfers?format=xlsx') && files.includes('/export/records?format=xlsx'));
  for (const url of files.filter((f) => !f.includes('forecast'))) quiet(url, await cells('b', url)); // a shared device gets no files
  assert.equal((await k.t.call(k.token.device, 'GET', '/export/transfers')).status, 403);
  for (const who of ['admin', 'boss']) quiet(who, await cells(who, '/export/transfers?format=xlsx'));
  assert.match(await cells('a', '/export/transfers?format=xlsx'), SECRET);
});

test('nor does Ask', async () => {
  const { storeB } = k.ids;
  quiet('orders', await askModel.orders({ days: 30, locationId: storeB, user: { id: k.people.b, role: 'staff', location_id: storeB } }));
  const views = await k.rows(`SELECT table_name FROM information_schema.views WHERE table_schema = 'invex' AND table_name LIKE 'ask\\_v\\_%'`);
  assert.ok(views.length > 8);
  await k.db.query('BEGIN');
  await k.rows(`SELECT set_config('ask.location_id', $1, true), set_config('ask.role', 'staff', true)`, [String(storeB)]);
  for (const { table_name } of views) quiet(table_name, await k.rows(`SELECT * FROM invex.${table_name}`));
  await k.db.query('COMMIT');
});

test('scanning to receive shows no numbers, to admins neither', async () => {
  for (const who of ['b', 'admin', 'device']) {
    for (const code of [label.code]) {
      const r = await k.t.call(k.token[who], 'POST', '/scan/code', { code, location_id: k.ids.storeB, for: 'receive' });
      assert.equal(r.status, 200, r.text);
      quiet(`${who} scan`, r.text);
      assert.equal('on_hand' in r.body.product, false);
      assert.ok(r.body.product.lots.every((lot) => !('quantity' in lot)));
      assert.deepEqual([r.body.label.id, 'pieces' in r.body.label, 'pieces_left' in r.body.label], [label.id, false, false]);
    }
    quiet(`${who} other scan`, (await k.t.call(k.token[who], 'POST', '/scan/code', { code: label.code, location_id: k.ids.storeB })).text);
    const snapshot = (await k.t.call(k.token[who], 'GET', `/sync/snapshot?location_id=${k.ids.storeB}`)).body;
    quiet(`${who} snapshot`, snapshot);
  }
});

test('refusals and what waits for an admin say nothing either', async () => {
  const { storeB } = k.ids;
  const at = { by: 'b', site: storeB };
  const { id } = transfer;
  const answers = [
    await k.receive(id, [[other, 1]]),
    await k.receive(id, [[p, 1], [q, 1, { label_code: 'IVX-AAAABBBBCCCCDDDD' }]]),
    await k.receive(id, [], { site: k.ids.storeA }),
    await k.sync('stock_in', { items: [{ product_id: p, quantity: 1, lot: 'L1', expiry: GOOD }] }, at),
    await k.sync('stock_in', { items: [{ product_id: q, label_code: label.code }] }, at),
    await k.sync('stock_in', { items: [{ product_id: q, label_code: label.code }], separate_delivery: { reason: 'x' } }, at),
    await k.sync('stock_in', { items: [{ product_id: q, label_code: label.code }] }, { ...at, live: false }),
    await k.sync('stock_in', { items: [{ product_id: p, quantity: 1, lot: 'L1', expiry: GOOD }] }, { ...at, live: false }),
    await k.sync('stock_out', { reason: 'used', items: [{ product_id: q, quantity: 1, label_code: label.code }] }, at),
    await k.sync('stock_out', { reason: 'damaged', items: [{ product_id: q, quantity: 1, label_code: label.code }] }, { ...at, live: false }),
    await k.sync('stock_out', { reason: 'used', items: [{ product_id: q, quantity: 9999, label_code: label.code }] }, { ...at, live: false }),
    await k.receive(id, [[p, 1]], { override_reason: 'x', by: null, on: device }),
  ];
  assert.deepEqual(answers.slice(0, 6).map((r) => r.status), Array(6).fill('refused'), JSON.stringify(answers));
  answers.forEach((r, i) => quiet(`answer ${i}`, r));
  for (const who of ['b', 'a']) for (const { id: key } of [...answers, transfer.sending]) {
    const r = await k.t.call(k.token[who], 'POST', '/sync/settle', { id: key });
    assert.equal(r.status, 200, r.text);
    if (who === 'b') quiet('what became of a record', r.text);
    else if (key === transfer.sending.id) assert.match(r.text, SECRET, 'whoever sent it hears it');
  }
  for (const action of ['decline', 'withdraw', 'cancel', 'confirm-back', 'resolve', 'reverse']) {
    const r = await k.step('b', id, action, { reason: 'x', items: [{ product_id: p, outcome: 'lost' }] });
    assert.ok(r.status >= 400, action);
    quiet(action, r.text);
  }
  for (const who of ['b', 'device']) for (const url of ['/reviews?limit=200', '/records?limit=200', '/restock']) quiet(`${who} ${url}`, (await k.t.call(k.token[who], 'GET', url)).text);
});

test('reminders and live updates do not', async () => {
  await transferReminder.remind(new Date());
  await runScan({ silent: true });
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  for (const who of ['b', 'a', 'admin']) {
    const pushes = box.got.filter((g) => g.name === who).map((g) => g.message);
    assert.ok(pushes.length, `${who} was reminded`);
    quiet(`${who} push`, pushes);
    quiet(`${who} live`, socket[who].messages);
  }
  assert.ok(socket.b.messages.some((m) => m.data?.[0]?.type === 'TRANSFER'));
  quiet('bell', (await k.t.call(k.token.b, 'GET', '/notifications')).text);
  quiet('bell of an admin', (await k.t.call(k.token.admin, 'GET', '/notifications')).text);
});

test('after the count everybody there sees the difference', async () => {
  const counted = await k.receive(transfer.id, [[p, 7900], [q, BOX]], { id: randomUUID() });
  assert.deepEqual(counted.record.items.map((i) => [i.sent, i.missing]), [[LOOSE, 19], [BOX, 0]]);
  for (const who of ['b', 'device', 'admin']) assert.match(JSON.stringify(await k.details(k.token[who], transfer.id)), new RegExp(LOOSE));
});

test('one that was cancelled is not counted either: an admin has to ask', async () => {
  const cancelled = k.saved(await k.send([[await k.product(LOOSE), LOOSE]]));
  quiet('cancel', (await k.step('admin', cancelled.id, 'cancel', { reason: 'x' })).text);
  assert.match((await k.step('a', cancelled.id, 'confirm-back')).text, SECRET);
  quiet('cancelled', await k.details('admin', cancelled.id));
});

test('what was asked for but not sent is not among what there is to count', async () => {
  const [p, q] = [await k.product(9), await k.product(9)];
  const { id } = await k.request([[p, 4], [q, 4]]);
  k.saved(await k.send([[p, 4]], { request_id: id }));
  const products = async (who) => (await k.details(who, id)).items.map((i) => i.product_id);
  assert.deepEqual([await products('b'), await products('a')], [[p], [p, q]]);
  k.saved(await k.receive(id, [[p, 4]]));
  assert.deepEqual(await products('b'), [p, q]);
});

test('the dashboard says that something was sent; the number comes with the count', async () => {
  const read = async (who) => (await k.t.call(k.token[who], 'GET', '/reports/dashboard?days=7')).body.data;
  const [p, q] = [await k.product(40), await k.product(40)];
  const of = async (who, product) => {
    const [{ sku }] = await k.rows('SELECT sku FROM invex.products WHERE id = $1', [product]);
    return (await read(who)).recentActivity.filter((m) => m.sku === sku).map((m) => [m.source_type, m.quantity_change, m.uncounted]);
  };
  const out = async (who) => (await read(who)).charts.stockMovementSeries.reduce((sum, day) => sum + day.out, 0);
  const before = { admin: await out('admin'), a: await out('a') };
  const sending = k.saved(await k.send([[p, 31]]));
  assert.deepEqual([await of('admin', p), await of('boss', p), await of('a', p)],
    [[['TRANSFER_OUT', null, 'in_transit']], [['TRANSFER_OUT', null, 'in_transit']], [['TRANSFER_OUT', -31, null]]]);
  assert.deepEqual([await out('admin') - before.admin, await out('a') - before.a], [0, 31]);
  k.saved(await k.receive(sending.id, [[p, 31]]));
  assert.deepEqual([await of('admin', p), await out('admin') - before.admin], [[['TRANSFER_IN', 31, null], ['TRANSFER_OUT', -31, null]], 31]);

  const stopped = k.saved(await k.send([[q, 23]]));
  await k.step('admin', stopped.id, 'cancel', { reason: 'x' });
  await k.step('a', stopped.id, 'confirm-back');
  assert.deepEqual([await of('admin', q), await out('admin') - before.admin], [[['TRANSFER_IN', null, 'cancelled'], ['TRANSFER_OUT', null, 'cancelled']], 31]);
});
