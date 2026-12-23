// The app's own saving code against the real server, on a connection that loses requests and answers: what a browser on
// an iPhone or iPad (nothing waits there) does about a list without an answer.
// Run: pnpm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { addUser, setStock } = require('./setup');
const { start } = require('./api');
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
const onScreen = ({ browser, page }, form) => {
  let change;
  browser.show(() => { [, change] = page.drafts.useDraft(LIST(), form); return null; })();
  change(() => form);
};
const LIST = () => `stock_out ${ids.storeA}`;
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

/** The list on the screen as a page has it, with React and the app's own hook. `rows`: how many of which product. */
function pageOf({ browser, page }) {
  const on = { said: [] };
  const drawn = () => new Promise((r) => { setTimeout(r, 20); });
  const dataOf = (rows) => ({ reason: 'used', items: rows.map(([product_id, quantity]) => ({ product_id, quantity })) });
  on.close = browser.show(() => {
    const [form, change] = page.drafts.useDraft(LIST(), NO_ROWS);
    Object.assign(on, { form, change }, page.saveList.useSaveList({
      kind: 'stock_out', siteId: ids.storeA, sent: form.sent, change, now: () => ({ data: dataOf(on.form.rows), who: on.who }),
      takeOff: () => change(null), say: (text) => on.said.push(text),
    }));
    return null;
  });
  on.leave = () => { on.change(null); on.close(); }; // the page asks first, and then clears the list
  on.put = async (...rows) => { on.change((f) => ({ ...f, rows })); await drawn(); };
  /** Done, with the PIN of `name` on a shared device. Gives what went wrong. */
  on.done = async (name) => {
    const pin = name && { user_id: { ana, ben }[name], pin: PIN[name] };
    on.who = pin?.user_id;
    const wrong = await on.send(dataOf(on.form.rows), { title: 'Stock out', lines: on.form.rows.map(([id, quantity]) => `${quantity} × ${id === ids.gadget ? 'Gadget' : 'Widget'}`) }, pin).then((r) => r?.message, (e) => e.message);
    await drawn();
    return wrong;
  };
  on.drawn = drawn;
  return on;
}
const NO_ROWS = { rows: [] };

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
  const other = await it.browser.load();
  assert.match(notes(other)[0].title, /was not saved/);
  assert.equal((await done(other, 5)).status, 'saved');
  await assert.rejects(done(it.page, 5, { sent }), /was not saved\. If you did not enter it again since, press Done again/);
  assert.deepEqual(await taken(), ['ana 5']);
  assert.equal((await done(it.page, 5, { sent })).status, 'saved', 'they did not');
});

test('a second tab is opened while the first one saves: the first says that nothing was saved, and why', async () => {
  const it = await phone('safari');
  it.browser.net.meanwhile = () => it.browser.load();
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

test('the app starts again while a list is on its way, or just after the answer: one message afterwards, and it is true', async () => {
  for (const [how, title] of [[null, /^Your list is saved/], ['lose', /^Your list is saved/], ['never', /^Your list was not saved/]]) {
    const it = await phone('safari');
    const on = pageOf(it);
    await on.put([ids.gadget, 5]);
    if (how) it.browser.net[how] = 1;
    it.browser.net.meanwhile = () => it.page.session.startsAgain(false);
    await on.done();
    on.close();
    const page = await it.browser.load();
    const [note, ...more] = notes(page);
    assert.deepEqual([more.length, note?.lines], [0, ['5 × Gadget']], String(how));
    assert.match(note.title, title);
  }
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

// ---- the page is left ----

for (const [how, title] of [[null, /^Your list is saved/], ['lose', /^Your list is saved/], ['never', /^Your list was not saved/]]) {
  test(`the page is left while the list is on its way (${how ?? 'answered'}): it is not on the page any more, and a message says what became of it`, async () => {
    const it = await phone('safari');
    const on = pageOf(it);
    await on.put([ids.gadget, 5]);
    if (how) it.browser.net[how] = 1;
    let back;
    it.browser.net.meanwhile = () => { on.leave(); back = pageOf(it); void back.put([ids.gadget, 3]); };
    await on.done();
    await it.page.sync.syncNow();
    await back.drawn();
    const [note, ...more] = notes(it.page);
    back.change((form) => ({ ...form })); // what is kept, not only what is on the screen
    await back.drawn();
    assert.deepEqual([more.length, note.lines, back.saved, back.form.rows], [0, ['5 × Gadget'], null, [[ids.gadget, 3]]]);
    assert.match(note.title, title);
    back.close();
  });
}

test('the page is left with a list that has no answer: a message, and another list on the page stays', async () => {
  const it = await phone('safari');
  const on = pageOf(it);
  await on.put([ids.gadget, 5]);
  it.browser.net.lose = 1;
  it.browser.net.meanwhile = () => setImmediate(() => { it.browser.net.down = true; });
  await on.done();
  on.leave();
  const back = pageOf(it);
  assert.deepEqual(back.form.rows, []);
  await back.put([ids.gadget, 3]);
  it.browser.net.down = false;
  await it.page.sync.syncNow();
  await back.drawn();
  assert.deepEqual([notes(it.page).map((n) => n.lines), back.form.rows, await taken()], [[['5 × Gadget']], [[ids.gadget, 3]], ['ana 5']]);
  back.close();
});
