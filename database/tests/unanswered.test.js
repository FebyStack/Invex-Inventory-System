// The app's own saving code against the real server, on a connection that loses requests and answers: what a browser on
// an iPhone or iPad (nothing waits there) does about a list without an answer, and what the app does when the browser
// clears its storage or somebody deletes what waits.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { addUser, setStock, signIn } = require('./setup');
const { start, noDoubles } = require('./api');
const { openBrowser } = require('./browser');
const { shareDevice, setPin } = require('./pins');

let t;
let ids;
let ana;
let ben;
const PIN = { ana: '4821', ben: '7730' };
const rows = async (sql, params) => (await t.db.query(sql, params)).rows;

before(async () => {
  t = await start();
  ids = t.ids;
  ana = await addUser(t.db, 'ana', 'staff', ids.storeA);
  ben = await addUser(t.db, 'ben', 'staff', ids.storeA);
  await setPin(t, ana, PIN.ana);
  await setPin(t, ben, PIN.ben);
});
after(() => t.stop());
beforeEach(async () => {
  noDoubles(false);
  await setStock(t.db, ids.gadget, ids.storeA, 100);
  await t.db.query('DELETE FROM invex.order_items; DELETE FROM invex.orders');
});

const stock = async () => (await rows('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [ids.gadget, ids.storeA]))[0].quantity;
/** Who took how many, in the order saved, without what was undone. */
const taken = async () => (await rows(`SELECT u.full_name, i.quantity FROM invex.orders o JOIN invex.order_items i ON i.order_id = o.id LEFT JOIN invex.users u ON u.id = o.user_id
   WHERE o.order_type = 'OUT' ORDER BY o.id`)).map((r) => `${r.full_name} ${r.quantity}`);

const cookieOf = async (userId) => {
  const token = randomBytes(32).toString('hex');
  await t.db.query('INSERT INTO invex.sessions (user_id, token_hash) VALUES ($1, $2)', [userId, createHash('sha256').update(token).digest('hex')]);
  return `invex_session=${token}`;
};
const phone = async (device) => { const browser = openBrowser(device, t.port, await cookieOf(ana)); return { browser, page: await browser.load() }; };
const ipad = async (device) => {
  const shared = await shareDevice(t);
  await t.db.query('UPDATE invex.sessions SET last_sync_at = NULL WHERE device_id = $1', [shared.id]); // shareDevice asked for the stock already
  const browser = openBrowser(device, t.port, shared.cookie);
  return { browser, page: await browser.load() };
};

/** `form` stands on the scan page, without the page itself. */
const onScreen = ({ browser, page }, form, kind) => {
  let change;
  browser.show(() => { [, change] = page.drafts.useDraft(LIST(kind), form); return null; })();
  change(() => form);
};
const LIST = (kind = 'stock_out') => `${kind} ${ids.storeA}`;
/** Done on the scan page: `quantity` pieces, by `name` with their PIN on a shared device. `sent`: the list was sent before and is still on the screen. */
async function done({ sync }, quantity, { name, sent, left = new AbortController().signal } = {}) {
  const pin = name && { user_id: { ana, ben }[name], pin: PIN[name] };
  const before = await sync.beforeSaving('stock_out', ids.storeA, pin?.user_id, sent);
  if (before) return before;
  return sync.saveRecord('stock_out', ids.storeA, { reason: 'used', items: [{ product_id: ids.gadget, quantity }] },
    { title: 'Stock out', lines: [`${quantity} × Gadget`] }, left, pin);
}
/** The same, on a connection that loses the answer (`lose`) or the request (`never`). Gives the list as the scan page keeps it. */
async function unanswered({ browser, page }, how, quantity, options) {
  browser.net[how] = 1;
  let sent;
  browser.net.down = false;
  const failed = assert.rejects(done(page, quantity, options).finally(() => { browser.net.down = true; }), (e) => { sent = e.list; return /did not answer/.test(e.message); });
  await failed;
  await page.sync.syncNow(); // what the app does next finds no connection
  browser.net.down = false;
  return sent;
}
const notes = ({ waiting, session }) => waiting.notesOf(session.ownerId());

test('shared iPad, in the browser: one person\'s list gets no answer, the next one takes the same: both count, each under their name', async () => {
  const it = await ipad('safari');
  await unanswered(it, 'lose', 1, { name: 'ana' });
  const r = await done(it.page, 1, { name: 'ben' });
  assert.equal(r.status, 'saved', JSON.stringify(r));
  assert.deepEqual([await stock(), await taken()], [98, ['ana 1', 'ben 1']]);
  const [note, ...more] = notes(it.page);
  assert.deepEqual([more.length, note.lines], [0, ['1 × Gadget']]);
  assert.match(note.title, /ana is saved/);
  assert.deepEqual(toasts, []);
});

for (const [when, load] of [['at once', (it) => it.page], ['after the page was loaded again', (it) => it.browser.load()]]) {
  test(`as long as the message that a list is saved is not read, the next one may be the same, ${when}: the person is asked`, async () => {
    const it = await phone('safari');
    await unanswered(it, 'lose', 5);
    const page = await load(it);
    const again = await done(page, 5);
    assert.deepEqual(again.lines, ['5 × Gadget'], 'the message about the first one');
    assert.deepEqual(await taken(), ['ana 5'], 'nothing saved yet');
    page.waiting.tickNote(again.id); // read, or "No, save this one too"
    assert.equal((await done(page, 5)).status, 'saved');
    assert.deepEqual(await taken(), ['ana 5', 'ana 5']);
  });
}

test('the browser keeps nothing: the person is told all the same, and asked before the same list counts again', async () => {
  const it = await phone('safari');
  localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  await unanswered(it, 'lose', 5);
  await it.page.sync.syncNow(); // they left the page
  assert.deepEqual(notes(it.page).map((n) => [n.title, n.lines]), [['Your list is saved', ['5 × Gadget']]]);
  assert.deepEqual((await done(it.page, 5)).lines, ['5 × Gadget']);
  assert.deepEqual(await taken(), ['ana 5']);
});

test('refused after the person left the page: the message gives the reason', async () => {
  const it = await phone('safari');
  const left = new AbortController();
  it.browser.net.meanwhile = () => left.abort();
  const { message } = await done(it.page, 500, { left: left.signal });
  const [note, ...more] = notes(it.page);
  assert.deepEqual([more.length, note.title, note.lines], [0, 'Your list was not saved', ['500 × Gadget']]);
  assert.ok(message && note.text.includes(message), note.text);
  assert.deepEqual(await taken(), []);
});

/** The list on the screen as a page has it, with React and the app's own hook. `rows`: how many of which product. `about`: what else is sent. */
function pageOf({ browser, page }, { kind = 'stock_out', title = 'Stock out', about = { reason: 'used' }, item = (product_id, quantity) => ({ product_id, quantity }) } = {}) {
  const on = { said: [] };
  const drawn = () => new Promise((r) => { setTimeout(r, 20); });
  const dataOf = (rows) => ({ ...about, items: rows.map((row) => item(...row)) });
  on.close = browser.show(() => {
    const [form, change] = page.drafts.useDraft(LIST(kind), NO_ROWS);
    Object.assign(on, { form, change }, page.saveList.useSaveList({
      kind, siteId: ids.storeA, sent: form.sent, change, now: () => ({ data: dataOf(on.form.rows), who: on.who }),
      takeOff: () => change(null), drop: (lines) => change((f) => ({ ...f, rows: f.rows.filter((_, i) => !lines.includes(i)) })), say: (text) => on.said.push(text),
    }));
    return null;
  });
  on.put = async (...rows) => { on.change((f) => ({ ...f, rows })); await drawn(); };
  /** Done, with the PIN of `name` on a shared device. Gives what went wrong. Whether it is recorded already is answered with "No", unless `on.answers` is false. */
  on.done = async (name) => {
    const pin = name && { user_id: { ana, ben }[name], pin: PIN[name] };
    on.who = pin?.user_id;
    const wrong = await on.send(dataOf(on.form.rows), { title, lines: on.form.rows.map(([id, quantity]) => `${quantity} × ${id === ids.gadget ? 'Gadget' : 'Widget'}`) }, pin).then((r) => r?.message, (e) => e.message);
    await drawn();
    if (!on.twice || on.answers === false) return wrong;
    on.answerTwice(false);
    return on.done(name);
  };
  on.drawn = drawn;
  return on;
}
const NO_ROWS = { rows: [] };

/** The question whether something is recorded already: who, and what. */
const asked = (on) => on.twice?.map((r) => [r.by, r.items.map((i) => `${i.quantity} × ${i.name}`)]) ?? null;

test('entered twice without a connection: asked before it is saved on the device, and "No" is not asked again by anybody', async () => {
  noDoubles(true);
  const it = await phone('homeScreen');
  const on = pageOf(it);
  on.answers = false;
  it.browser.net.down = true;
  await on.put([ids.gadget, 3]);
  await on.done();
  assert.equal(on.saved?.result.status, 'waiting');
  on.closeSaved();

  await on.put([ids.gadget, 3]);
  await on.done();
  assert.deepEqual(asked(on), [['ana', ['3 × GADGET']]]);
  assert.deepEqual([on.twice[0].here, on.saved, it.page.sync.getSync().waiting.length], [true, null, 1]);
  assert.equal(on.answerTwice(true), false); // the same: off the screen, nothing saved
  await on.drawn();
  assert.deepEqual([on.form.rows, it.page.sync.getSync().waiting.length], [[], 1]);

  await on.put([ids.gadget, 3]);
  await on.done();
  assert.equal(on.answerTwice(false), true);
  await on.done();
  assert.equal(on.saved?.result.status, 'waiting');
  assert.deepEqual(await taken(), []);
  it.browser.net.down = false;
  await it.page.sync.syncNow();
  assert.deepEqual([await taken(), await stock()], [['ana 3', 'ana 3'], 94]);
  assert.deepEqual(await rows("SELECT 1 FROM invex.stock_reviews WHERE kind = 'held' AND status = 'waiting'"), []);
  on.close();
});

for (const [name, open, person] of [['their own phone', phone, undefined], ['a shared iPad', ipad, 'ana']]) {
  test(`${name}: what a colleague recorded since the last sync is asked about before it is taken again; the rest of the list stays`, async () => {
    noDoubles(true);
    const it = await open('homeScreen');
    const on = pageOf(it);
    on.answers = false;
    const colleague = { id: randomBytes(12).toString('hex'), kind: 'stock_out', location_id: ids.storeA, made_at: new Date().toISOString(), live: true, data: { reason: 'used', items: [{ product_id: ids.gadget, quantity: 4 }] } };
    const { body } = await t.call(await signIn(t.db, ben), 'POST', '/sync', { device_time: new Date().toISOString(), waiting: 0, records: [colleague] });
    assert.equal(body.results[0].status, 'saved');

    await setStock(t.db, ids.widget, ids.storeA, 50);
    await on.put([ids.gadget, 4], [ids.widget, 2]);
    assert.equal(await on.done(person), undefined);
    assert.deepEqual([asked(on), on.saved, await stock()], [[['ben', ['4 × GADGET']]], null, 96]);
    assert.equal(on.answerTwice(null), false); // closed: back to the list
    await on.drawn();
    assert.equal(on.form.rows.length, 2);
    await on.done(person);
    on.answerTwice(true);
    await on.drawn();
    assert.deepEqual(on.form.rows, [[ids.widget, 2]]);
    assert.match(on.said.at(-1), /off the list/);
    await on.done(person);
    assert.equal(on.saved?.result.status, 'saved');
    assert.equal(await stock(), 96);
    on.close();
  });
}

test('two records that say parts of the list: asked one by one, so that yes to one says nothing about the other', async () => {
  noDoubles(true);
  await setStock(t.db, ids.widget, ids.storeA, 50);
  const it = await phone('homeScreen');
  const on = pageOf(it);
  on.answers = false;
  for (const row of [[ids.gadget, 2], [ids.widget, 5]]) { await on.put(row); await on.done(); on.closeSaved(); }
  const before = await taken();
  await on.put([ids.gadget, 2], [ids.widget, 5]);
  await on.done();
  assert.deepEqual(asked(on), [['ana', ['5 × WIDGET']]], 'the newest first');
  assert.equal(on.answerTwice(false), false, 'the other one is asked now');
  await on.drawn();
  assert.deepEqual(asked(on), [['ana', ['2 × GADGET']]]);
  on.answerTwice(true);
  await on.drawn();
  assert.deepEqual([on.form.rows, await taken()], [[[ids.widget, 5]], before]);
  await on.done(); // not asked about the widgets again
  assert.equal(on.saved?.result.status, 'saved', JSON.stringify(asked(on)));
  assert.equal((await rows('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [ids.widget, ids.storeA]))[0].quantity, 40);
  on.close();
});

test('"No, another one" is about that list: with another number it is asked again', async () => {
  noDoubles(true);
  const it = await phone('chrome');
  const on = pageOf(it);
  on.answers = false;
  await on.put([ids.gadget, 3]);
  await on.done();
  await on.put([ids.gadget, 2]);
  await on.done();
  await on.put([ids.gadget, 3]);
  await on.done();
  assert.equal(on.answerTwice(false), true);
  await on.put([ids.gadget, 2]);
  await on.done();
  assert.deepEqual(asked(on), [['ana', ['2 × GADGET']]]);
  assert.deepEqual(await taken(), ['ana 3', 'ana 2']);
  on.close();
});

for (const [name, open, person] of [['', phone, undefined], ['shared iPad, ', ipad, 'ana']]) {
  for (const [what, ...rows] of [['an item is added', 5, 2], ['the amount is changed', 6]]) {
    test(`${name}a list without an answer, then ${what}: never shown as saved, however often Done is pressed`, async () => {
      const it = await open('safari');
      const on = pageOf(it);
      await on.put([ids.gadget, 5]);
      it.browser.net.lose = 1;
      it.browser.net.meanwhile = () => setImmediate(() => { it.browser.net.down = true; });
      assert.match(await on.done(person), /did not answer/);
      await on.put(...rows.map((quantity, i) => [[ids.gadget, ids.widget][i], quantity]));
      for (let i = 0; i < 3; i += 1) assert.match(await on.done(person), /may be saved already/);
      it.browser.net.down = false;
      await on.done(person);
      assert.deepEqual([on.saved, on.form.rows, await taken()], [null, [], ['ana 5']]);
      const [note, ...more] = notes(it.page);
      assert.deepEqual([more.length, note.lines], [0, ['5 × Gadget']]);
      assert.match(note.title, /is saved$/);
      on.close();
    });
  }
}

test('a list without an answer, an item is added and removed again: it is what was sent, so it is saved', async () => {
  const it = await phone('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.lose = 1;
  it.browser.net.meanwhile = () => setImmediate(() => { it.browser.net.down = true; });
  await on.done();
  await on.put([ids.gadget, 5], [ids.widget, 2]);
  await on.done();
  await on.put([ids.gadget, 5]);
  await on.done();
  it.browser.net.down = false;
  await it.page.sync.syncNow(); // it comes by itself
  await on.drawn();
  assert.deepEqual([on.saved.lines, on.form.rows, notes(it.page), await taken()], [['5 × Gadget'], [], [], ['ana 5']]);
  on.closeSaved();
  await on.drawn();
  on.close();
  assert.deepEqual(notes(await it.browser.load()), [], 'told already');
});

test('shared iPad: another person goes on with a list that has no answer: it is saved once, under the first name', async () => {
  const it = await ipad('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.lose = 1;
  it.browser.net.meanwhile = () => setImmediate(() => { it.browser.net.down = true; });
  assert.match(await on.done('ana'), /did not answer/);
  it.browser.net.down = false;
  await on.done('ben');
  assert.deepEqual([on.saved, on.form.rows, await taken()], [null, [], ['ana 5']]);
  assert.deepEqual(notes(it.page).map((n) => n.title), ['The list of ana is saved']);
  on.close();
});

test('a list that never arrived, still on the screen: Done sends it, and what is on its way still is too late', async () => {
  const it = await phone('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.never = 1;
  assert.match(await on.done(), /did not answer/);
  await it.page.sync.syncNow();
  await on.drawn();
  assert.match(on.said.at(-1), /was not saved\. Press Done again/);
  assert.equal(await on.done(), undefined);
  assert.deepEqual([on.saved.result.status, await taken(), notes(it.page)], ['saved', ['ana 5'], []]);
  on.close();
});

test('saved at once: nobody is told a second time when the page is loaded again', async () => {
  const it = await phone('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  await on.done();
  assert.equal(on.saved.result.status, 'saved');
  on.close();
  assert.deepEqual(notes(await it.browser.load()), []);
});

test('two tabs, a list that never arrived: entered again in the other one, it is not counted here without a word', async () => {
  const it = await phone('safari');
  const sent = await unanswered(it, 'never', 5);
  onScreen(it, { rows: [{}], sent });
  const other = await it.browser.load({ tab: true });
  assert.match(notes(other)[0].title, /was not saved/);
  assert.equal((await done(other, 5)).status, 'saved');
  await assert.rejects(done(it.page, 5, { sent }), /was not saved\. If you did not enter it again since, press Done again/);
  assert.deepEqual(await taken(), ['ana 5']);
  assert.equal((await done(it.page, 5, { sent })).status, 'saved', 'they did not');
});

test('a second tab is opened while the first one saves: the first says that nothing was saved, and why', async () => {
  const it = await phone('safari');
  it.browser.net.meanwhile = () => it.browser.load({ tab: true });
  const { status, message } = await done(it.page, 5);
  assert.deepEqual([status, await taken()], ['refused', []]);
  assert.match(message, /^Another tab .*press Done again/);
});

test('the app syncs while the list is on its way: it is saved all the same', async () => {
  const it = await phone('safari');
  it.browser.net.meanwhile = () => it.page.sync.syncNow();
  assert.equal((await done(it.page, 5)).status, 'saved');
});

test('the page is loaded again: it says what became of the list, saved or not, with its items', async () => {
  const it = await phone('safari');
  await unanswered(it, 'lose', 5);
  let page = await it.browser.load();
  assert.deepEqual(notes(page).map((n) => [/^Your list is saved/.test(n.title), n.lines]), [[true, ['5 × Gadget']]]);
  page.waiting.tickNote(notes(page)[0].id);

  await unanswered({ browser: it.browser, page }, 'never', 3);
  page = await it.browser.load();
  assert.deepEqual(notes(page).map((n) => [/^Your list was not saved/.test(n.title), n.lines]), [[true, ['3 × Gadget']]]);
  assert.deepEqual(await taken(), ['ana 5']);
});

test('a list that never arrived, then another one: nobody is told that the first was counted', async () => {
  const it = await phone('safari');
  await unanswered(it, 'never', 5);
  assert.equal((await done(it.page, 3)).status, 'saved');
  assert.deepEqual([await taken(), notes(it.page).map((n) => n.lines), toasts], [['ana 3'], [['5 × Gadget']], []]);
  assert.match(notes(it.page)[0].title, /was not saved/);
});

test('Invex cannot be asked: nothing is saved', async () => {
  const it = await phone('safari');
  await unanswered(it, 'never', 5);
  it.browser.net.down = true;
  await assert.rejects(done(it.page, 3), /^Error: Not saved\. .*press Done again/);
  it.browser.net.down = false;
  assert.deepEqual(await taken(), []);
});

test('signing out: first what became of the list, and the message has to be read', async () => {
  const it = await phone('safari');
  await unanswered(it, 'lose', 5);
  await assert.rejects(it.page.sync.signOut(), /There is a message for you/);
  assert.match(notes(it.page)[0].title, /^Your list is saved/);
});

test('signing out without a site: the page is closed, so the message is for the next time they sign in', async () => {
  const it = await phone('safari');
  await unanswered(it, 'lose', 5);
  try {
    await t.db.query(MOVE, [ana, null]);
    const page = await it.browser.load();
    const owner = page.session.ownerId();
    await page.sync.signOut();
    assert.deepEqual(page.waiting.notesOf(owner).map((n) => n.title), ['Your list is saved']);
  } finally { await t.db.query(MOVE, [ana, ids.storeA]); }
});

for (const device of ['homeScreen', 'chrome']) {
  test(`${device}: a list without an answer waits on the device and is sent again by itself, as before`, async () => {
    const it = await phone(device);
    it.browser.net.lose = 1;
    const r = await done(it.page, 5);
    assert.equal(r.status, 'waiting');
    await it.page.sync.syncNow();
    assert.deepEqual([await taken(), it.page.sync.getSync().waiting.length, it.page.sync.getSync().sent[r.id].status], [['ana 5'], 0, 'saved']);
    assert.ok(!it.browser.net.asked.includes('POST /sync/settle'));
    assert.equal(it.browser.kept.size, 0);
  });
}

// ---- a list on the screen of somebody who is moved or signed out ----

const ROWS = () => ({ rows: [{ product_id: ids.gadget, quantity: '2' }, { product_id: ids.gadget, quantity: '' }] });
const MOVE = 'UPDATE invex.users SET location_id = $2 WHERE id = $1';

for (const [how, title] of [['lose', /^Your list is saved/], ['never', /^Your list was not saved/]]) {
  test(`moved to another site with a list on the screen that has no answer (${how}): one message, and it is true`, async () => {
    const it = await phone('safari');
    const sent = await unanswered(it, how, 5);
    onScreen(it, { ...ROWS(), sent });
    try {
      await t.db.query(MOVE, [ana, ids.storeB]);
      await it.page.sync.syncNow();
      const page = await it.browser.load();
      const [note, ...more] = notes(page);
      assert.deepEqual([more.length, note.lines], [0, ['5 × Gadget']]);
      assert.match(note.title, title);
      assert.match(note.text, /another site, so ask an admin/);
    } finally { await t.db.query(MOVE, [ana, ids.storeA]); }
  });
}

test('the site is taken away while the answer comes in: the page closes at once, so a message says it the next time', async () => {
  const it = await phone('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.lose = 1;
  it.browser.net.meanwhile = () => setImmediate(() => { it.browser.net.down = true; });
  await on.done();
  window.addEventListener('invex:no-location', () => setTimeout(on.close)); // what AppLayout does
  try {
    await t.db.query(MOVE, [ana, null]);
    it.browser.net.down = false;
    await it.page.sync.syncNow();
    await on.drawn();
    assert.deepEqual(notes(await it.browser.load()).map((n) => [n.title, n.lines]), [['Your list is saved', ['5 × Gadget']]]);
  } finally { await t.db.query(MOVE, [ana, ids.storeA]); }
});

test('the app starts again while a list is on its way, or just after the answer: said once afterwards, and it is true', async () => {
  for (const how of [null, 'lose', 'never']) {
    const it = await phone('safari');
    const on = pageOf(it);
    await on.put([ids.gadget, 5]);
    if (how) it.browser.net[how] = 1;
    it.browser.net.meanwhile = () => it.page.session.startsAgain(false);
    await on.done();
    on.close();
    const page = await it.browser.load();
    await on.drawn();
    // One that is not saved is back on the page, so no message may ask to enter it again.
    const back = page.drafts.openDrafts().flatMap(([, draft]) => draft.rows ?? []);
    assert.deepEqual([notes(page).map((n) => [n.title, n.lines]), back], how === 'never' ? [[], [[ids.gadget, 5]]] : [[['Your list is saved', ['5 × Gadget']]], []], String(how));
  }
  assert.deepEqual(await taken(), ['ana 5', 'ana 5'], 'never the last one, the others once');
  const it = await phone('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.lose = 1;
  await on.done();
  await it.page.sync.syncNow();
  await on.drawn();
  assert.ok(on.saved, 'on the screen, and nobody has closed it');
  it.page.session.startsAgain(false);
  assert.deepEqual(notes(await it.browser.load()).map((n) => [n.title, n.lines]), [['Your list is saved', ['5 × Gadget']]]);
  on.close();
});

test('chrome: the app starts again while a list is on its way: it waits on the device, so nobody is told that it was not saved', async () => {
  const it = await phone('chrome');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.lose = 1;
  it.browser.net.meanwhile = () => it.page.session.startsAgain(false);
  await on.done();
  on.close();
  assert.deepEqual([notes(await it.browser.load()), await taken()], [[], ['ana 5']]);
});

for (const [name, open, person, notice] of [['on their own phone', phone, undefined, /There is a message about your records/], ['on a shared iPad', ipad, 'ana', /Some records of this iPad may be missing/]]) {
  test(`ended by an admin while a list has no answer, ${name}: the sign-in page says that something may be missing`, async () => {
    const it = await open('safari');
    const { session } = it.page;
    await unanswered(it, 'never', 5, { name: person });
    const owner = session.ownerId();
    await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE user_id IS NOT DISTINCT FROM $1 AND device_id IS NOT DISTINCT FROM $2', owner > 0 ? [owner, null] : [null, -owner]);
    const page = await it.browser.load();
    assert.match(page.sync.getSync().notice, notice);
    assert.doesNotMatch(page.sync.getSync().notice, /gadget/i);
  });
}

test('moved to another site with a list open: one message for one move, also when the page stays open', async () => {
  const it = await phone('chrome');
  onScreen(it, ROWS());
  try {
    await t.db.query(MOVE, [ana, ids.storeB]);
    for (let i = 0; i < 3; i += 1) await it.page.sync.syncNow(); // "Leave site?" answered with Cancel each time
    const [note, ...more] = notes(it.page);
    assert.deepEqual([more.length, note.lines], [0, ['GADGET: 2', 'GADGET: no amount']]);
    assert.match(note.text, /another site/);
  } finally { await t.db.query(MOVE, [ana, ids.storeA]); }
});

for (const [name, open] of [['on their own phone', phone], ['on a shared iPad', ipad]]) {
  test(`signed out by an admin with a list open, ${name}: a message with the items, for nobody else`, async () => {
    const it = await open('chrome');
    const { session, waiting } = it.page;
    onScreen(it, ROWS());
    const owner = session.ownerId();
    await t.db.query('UPDATE invex.sessions SET ended_at = now() WHERE user_id IS NOT DISTINCT FROM $1 AND device_id IS NOT DISTINCT FROM $2', owner > 0 ? [owner, null] : [null, -owner]);
    for (let i = 0; i < 2; i += 1) await it.page.sync.syncNow();
    const [note, ...more] = waiting.notesOf(owner);
    assert.deepEqual([more.length, note.lines], [0, ['GADGET: 2', 'GADGET: no amount']]);
    assert.match(note.text, /You were signed out/);
    const page = await it.browser.load();
    assert.equal(page.session.getUser(), null);
    assert.doesNotMatch(page.sync.getSync().notice, /gadget/i);
    assert.deepEqual([page.waiting.notesOf(0), page.waiting.notesOf(ben), page.waiting.notesOf(owner).length], [[], [], 1]);
  });
}

for (const [kind, moved, title, text] of [
  ['transfer_send', false, 'Your list to send was not saved', /signed out before/], ['transfer_receive', true, 'Your count of a transfer was not saved', /another site now/],
  ['count', false, 'Your count was not saved', /Count it again/], ['count', true, 'Your count was not saved', /Somebody there has to count it/],
  ['transfer_request', false, 'Your request for stock was not sent', /ask again/], ['transfer_request', true, 'Your request for stock was not sent', /someone there has to ask/],
]) {
  test(`${title}: said when they are ${moved ? 'moved' : 'signed out'}`, async () => {
    const it = await phone('chrome');
    const { session, waiting } = it.page;
    onScreen(it, ROWS(), kind);
    const owner = session.ownerId();
    session.startsAgain(moved);
    const [note, ...more] = waiting.notesOf(owner);
    assert.deepEqual([more.length, note.title, note.lines], [0, title, kind === 'count' ? ['GADGET: 2'] : ['GADGET: 2', 'GADGET: no amount']]);
    assert.match(note.text, text);
  });
}

// ---- sending to another site, and counting what came ----

/** Somebody at Store B sends this many gadgets to Store A. Gives how a count of them is saved. */
async function onItsWay(quantity) {
  const cleo = await addUser(t.db, `cleo-${quantity}`, 'staff', ids.storeB);
  await setStock(t.db, ids.gadget, ids.storeB, quantity);
  const { body } = await t.call(await signIn(t.db, cleo), 'POST', '/sync', { records: [{ id: randomBytes(16).toString('hex'), v: 1, kind: 'transfer_send',
    location_id: ids.storeB, made_at: new Date().toISOString(), live: true, data: { to_location_id: ids.storeA, items: [{ product_id: ids.gadget, quantity }] } }] });
  assert.equal(body.results[0].status, 'saved', JSON.stringify(body));
  const { id } = body.results[0].record;
  return { id, count: { kind: 'transfer_receive', title: 'Receive from Store B', about: { transfer_id: id } } };
}
const statusOf = async (id) => (await rows('SELECT status FROM invex.transfers WHERE id = $1', [id]))[0].status;
const loses = ({ browser }) => { browser.net.lose = 1; browser.net.meanwhile = () => setImmediate(() => { browser.net.down = true; }); };

for (const [name, open, person, sent] of [['their own phone', phone, undefined, 9191], ['a shared iPad', ipad, 'ana', 9292]]) {
  test(`${name}: a count without an answer is in the stock once, and nothing says how many were sent`, async () => {
    const it = await open('safari');
    const [first, second] = [await onItsWay(sent), await onItsWay(sent + 1)];
    let on = pageOf(it, first.count);
    const blind = () => assert.doesNotMatch(JSON.stringify([...it.browser.kept, on.said, on.form, on.error, notes(it.page)]), new RegExp(`\\b(${sent}|${sent - 5}|${sent - 7})\\b`));
    await on.put([ids.gadget, 5]);
    loses(it);
    assert.match(await on.done(person), /did not answer/);
    blind();
    await on.put([ids.gadget, 7]);
    assert.match(await on.done(person), /may be saved already/);
    blind();
    it.browser.net.down = false;
    await on.done(person);
    assert.deepEqual([on.saved, on.form.rows, await stock(), await statusOf(first.id)], [null, [], 105, 'short']);
    const [note, ...more] = notes(it.page);
    assert.deepEqual([more.length, note.lines], [0, ['5 × Gadget']]);
    assert.match(note.text, /^Receive from Store B, .*If something was counted wrong, tell an admin\.$/);
    blind();
    on.close();

    // Another transfer cannot be the same count, so nobody is asked.
    on = pageOf(it, second.count);
    await on.put([ids.gadget, 5]);
    assert.equal(await on.done(person), undefined);
    assert.deepEqual([on.twin, on.saved?.result.status, await stock()], [null, 'saved', 110]);
    on.close();

    // The same transfer again: is this the same list? "No" saves nothing either.
    on = pageOf(it, first.count);
    await on.put([ids.gadget, 5]);
    await on.done(person);
    assert.deepEqual([on.twin?.list.title, on.twin?.lines, on.saved], ['Receive from Store B', ['5 × Gadget'], null]);
    on.answerTwin(false);
    await on.drawn();
    assert.match(await on.done(person), /received/);
    assert.equal(await stock(), 110);
    on.close();
  });
}

test('a sending without an answer leaves the stock once: shown when it is what is on the screen, asked about when it is entered again', async () => {
  const it = await phone('safari');
  const on = pageOf(it, { kind: 'transfer_send', title: 'Send to Store B', about: { to_location_id: ids.storeB } });
  await on.put([ids.gadget, 5]);
  loses(it);
  assert.match(await on.done(), /did not answer/);
  it.browser.net.down = false;
  await on.done();
  assert.deepEqual([on.saved.lines, on.form.rows, notes(it.page), await stock()], [['5 × Gadget'], [], [], 95]);
  on.closeSaved();
  await on.drawn();

  await on.put([ids.gadget, 3]);
  loses(it);
  await on.done();
  on.close();
  it.page.drafts.putDraft(LIST('transfer_send'), () => NO_ROWS); // they left the page
  it.browser.net.down = false;
  await it.page.sync.syncNow();
  assert.deepEqual(notes(it.page).map((n) => [n.title, n.lines]), [['Your list is saved', ['3 × Gadget']]]);
  const again = pageOf(it, { kind: 'transfer_send', title: 'Send to Store B', about: { to_location_id: ids.storeB } });
  await again.put([ids.gadget, 3]);
  await again.done();
  assert.deepEqual([again.twin?.list.title, await stock()], ['Send to Store B', 92]);
  again.answerTwin(true);
  await again.drawn();
  assert.deepEqual([again.form.rows, await stock(), notes(it.page)], [[], 92, []]);
  again.close();
});

// ---- counting ----

const COUNT = { kind: 'count', title: 'Count', about: {}, item: (product_id, counted) => ({ product_id, counted }) };
/** Nothing was counted yet; `daily`: how many products Store A counts a day. */
const nothingCounted = async (daily) => {
  await t.db.query('DELETE FROM invex.count_tasks; DELETE FROM invex.counts; DELETE FROM invex.stock_reviews');
  await t.db.query('UPDATE invex.locations SET daily_counts = $2 WHERE id = $1', [ids.storeA, daily]);
};
const counts = async () => (await rows('SELECT product_id, counted, status FROM invex.counts ORDER BY id')).map((c) => `${c.product_id === ids.gadget ? 'gadget' : 'widget'} ${c.counted} ${c.status}`);

for (const [name, open, person] of [['their own phone', phone], ['a shared iPad', ipad, 'ana']]) {
  test(`${name}: a count without an answer counts once, and nothing on the way says how many Invex expected`, async () => {
    await nothingCounted(5);
    await setStock(t.db, ids.gadget, ids.storeA, 9393);
    const it = await open('safari');
    let on = pageOf(it, COUNT);
    const blind = () => assert.doesNotMatch(JSON.stringify([...it.browser.kept, on.said, on.form, on.error, notes(it.page), it.page.sync.getSync().snapshot]), /\b9393\b/);
    blind(); // it is one of the products to count today
    await on.put([ids.gadget, 9390]);
    loses(it);
    assert.match(await on.done(person), person ? /this count may be saved already.*enter your PIN again/ : /this count may be saved already.*press Save again/);
    blind();
    await on.put([ids.gadget, 9391]); // counted once more meanwhile
    assert.match(await on.done(person), /may be saved already/);
    blind();
    it.browser.net.down = false;
    await on.done(person);
    assert.deepEqual([on.saved, on.form.rows, await stock(), await counts()], [null, [], 9390, ['gadget 9390 corrected']]);
    const [note, ...more] = notes(it.page);
    assert.deepEqual([more.length, note.title, note.lines], [0, person ? 'The count of ana is saved' : 'Your count is saved', ['9390 × Gadget']]);
    assert.match(note.text, /^Count, .*Invex has this count\. Look at the result under Counts\.$/);
    assert.doesNotMatch(JSON.stringify(note), /9393/);
    on.close();

    // Another product cannot be the same count, so nobody is asked. The same product can.
    on = pageOf(it, COUNT);
    await on.put([ids.widget, 0]);
    assert.equal(await on.done(person), undefined);
    assert.equal(on.twin, null);
    on.closeSaved();
    await on.put([ids.gadget, 9390]);
    await on.done(person);
    assert.deepEqual([on.twin?.lines, on.saved, (await counts()).length], [['9390 × Gadget'], null, 2]);
    on.answerTwin(true);
    await on.drawn();
    assert.deepEqual([on.form.rows, notes(it.page), (await counts()).length], [[], [], 2]);
    on.close();
    await nothingCounted(0);
  });
}

test('a count that never arrived: it says so, and Save sends it', async () => {
  await nothingCounted(0);
  const it = await phone('safari');
  const on = pageOf(it, COUNT);
  await on.put([ids.gadget, 99]);
  it.browser.net.never = 1;
  assert.match(await on.done(), /did not answer/);
  await it.page.sync.syncNow();
  await on.drawn();
  assert.equal(on.said.at(-1), 'This count was not saved. Press Save again.');
  assert.equal(await on.done(), undefined);
  assert.deepEqual([on.saved.result.record.items[0].expected, await counts()], [100, ['gadget 99 corrected']]);
  on.close();
});

// ---- deleting what waits ----

test('"Delete and sign out": what was never sent is not sent, what may be in Invex is undone there', async () => {
  const it = await phone('homeScreen');
  const { sync } = it.page;
  it.browser.net.lose = 1;
  const answered = done(it.page, 5);
  while (it.browser.net.lose) await new Promise(setImmediate);
  it.browser.net.down = true; // before the app sends it again
  await answered;
  await done(it.page, 2);
  assert.deepEqual(sync.getSync().waiting.map((e) => Boolean(e.tries)), [true, false]);
  const deleting = sync.getSync().waiting;
  sync.holdBack(deleting); // the question is on the screen
  it.browser.net.down = false;
  await sync.syncNow(); // and the connection comes back
  assert.equal(sync.getSync().waiting.length, 2, 'nothing sends them now');
  await assert.rejects(sync.signOut(deleting), /There is a message for you/);
  assert.equal(await stock(), 100);
  assert.deepEqual([await taken(), sync.getSync().waiting.length, notes(it.page).map((n) => n.lines)], [['ana 5'], 0, [['5 × Gadget']]]);
});

test('"Delete and sign out" without a connection deletes nothing', async () => {
  const it = await phone('homeScreen');
  it.browser.net.down = true;
  await done(it.page, 2);
  const deleting = it.page.sync.getSync().waiting;
  await assert.rejects(it.page.sync.signOut(deleting));
  assert.equal(it.page.sync.getSync().waiting.length, 1);
});

// ---- storage that is cleared ----

test('the storage is cleared while Invex is open: the next sync says what is gone, and the next record is saved as always', async () => {
  for (const all of [false, true]) {
    const it = await phone('homeScreen');
    const { sync } = it.page;
    it.browser.net.down = true;
    await done(it.page, 2);
    await done(it.page, 3);
    it.browser.clear({ all });
    await sync.syncNow();
    assert.deepEqual([sync.getSync().waiting.length, notes(it.page).map((n) => n.lines.length)], [0, [2]], 'also without a connection');
    assert.ok(sync.getSync().snapshot, 'the stock stays on the screen');
    it.browser.net.down = false;
    await sync.syncNow();
    assert.equal((await done(it.page, 1)).status, 'saved');
    const page = await it.browser.load();
    assert.deepEqual([page.session.getUser().id, page.sync.getSync().siteId, notes(page).length], [ana, ids.storeA, 1]);
  }
});

test('a record made right after the storage was cleared is saved at once, and the others are missed', async () => {
  const it = await phone('homeScreen');
  const { sync } = it.page;
  it.browser.net.down = true;
  await done(it.page, 2);
  sync.holdBack(sync.getSync().waiting); // so that it still waits when the connection is back
  it.browser.net.down = false;
  await sync.syncNow();
  sync.holdBack([]);
  it.browser.clear();
  const r = await done(it.page, 1);
  assert.deepEqual([r.status, sync.getSync().waiting.length, Boolean(sync.getSync().snapshot)], ['saved', 0, true]);
  assert.equal(notes(it.page).length, 1);
});

for (const [name, open] of [['a phone', phone], ['a shared iPad', ipad]]) {
  test(`${name} that lost everything but its cookie says so when it is opened, once`, async () => {
    const it = await open('homeScreen');
    assert.deepEqual(notes(it.page), [], 'not on the first day');
    it.browser.clear({ all: true });
    let page = await it.browser.load();
    assert.match(notes(page)[0].title, /This device lost/);
    page.waiting.tickNote(notes(page)[0].id);
    page = await it.browser.load();
    assert.deepEqual(notes(page), []);
  });
}

test('after a restore Invex does not know who made what waits here: an admin who signs in hands it in, with the name', async () => {
  const boss = ids.admin;
  const dan = await addUser(t.db, 'dan', 'staff', ids.storeA);
  const browser = openBrowser('chrome', t.port, await cookieOf(dan));
  const { sync, session } = await browser.load();
  browser.net.down = true;
  await done({ sync }, 3);
  // The database is an older one now.
  await t.db.query('DELETE FROM invex.sessions WHERE user_id = $1', [dan]);
  await t.db.query('DELETE FROM invex.activity_logs WHERE user_id = $1', [dan]);
  await t.db.query('DELETE FROM invex.users WHERE id = $1', [dan]);
  browser.net.down = false; // not before: the record would still be Dan's
  const as = async (userId) => {
    const user = (await t.call(await signIn(t.db, userId), 'GET', '/auth/me')).body.user;
    await sync.signedIn(await signIn(t.db, userId), user);
    await sync.syncNow();
    return (await rows("SELECT details ->> 'made_as' AS made_as, details ->> 'sent_by' AS sent_by FROM invex.stock_reviews WHERE details ->> 'made_as' IS NOT NULL"));
  };
  assert.deepEqual(await as(ana), []);
  const [entry] = sync.getSync().waiting;
  assert.match(entry.message, /An admin has to sign in on this device/);
  // At once, although it failed before and rests.
  assert.deepEqual(await as(boss), [{ made_as: 'dan', sent_by: String(boss) }]);
  assert.equal(sync.getSync().waiting.length, 0);
  assert.equal(session.getUser().id, boss);
});
