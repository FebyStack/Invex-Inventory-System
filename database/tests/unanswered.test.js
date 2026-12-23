// The app's own saving code against the real server, on a connection that loses requests and answers: what a browser on
// an iPhone or iPad (nothing waits there) does about a list without an answer, and what the app does when the browser
// clears its storage or somebody deletes what waits.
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

const LIST = () => `stock_out ${ids.storeA}`;
/** Done on the scan page: `quantity` pieces, by `name` with their PIN on a shared device. `sent`: the list was sent before and is still on the screen. */
async function done({ sync }, quantity, { name, started = Date.now(), sent } = {}) {
  const pin = name && { user_id: { ana, ben }[name], pin: PIN[name] };
  const before = await sync.beforeSaving(LIST(), started, pin?.user_id, sent);
  if (before) return before;
  return sync.saveRecord('stock_out', ids.storeA, { reason: 'used', items: [{ product_id: ids.gadget, quantity }] },
    { title: 'Stock out', lines: [`${quantity} × Gadget`] }, new AbortController().signal, pin);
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
  const r = await done(it.page, 1, { name: 'ben', started: 1 });
  assert.equal(r.status, 'saved', JSON.stringify(r));
  assert.deepEqual([await stock(), await taken()], [98, ['ana 1', 'ben 1']]);
  const [note, ...more] = notes(it.page);
  assert.deepEqual([more.length, note.lines], [0, ['1 × Gadget']]);
  assert.match(note.title, /ana is saved/);
  assert.deepEqual(toasts, []);
});

test('the same person takes the same again later: both count', async () => {
  const it = await phone('safari');
  await unanswered(it, 'lose', 2);
  await it.page.sync.syncNow(); // the connection is back
  assert.match(notes(it.page)[0].title, /^Your list is saved/);
  assert.equal((await done(it.page, 2)).status, 'saved');
  assert.deepEqual(await taken(), ['ana 2', 'ana 2']);
});

test('a list begun before it was known that the one before is saved may be the same: the person is asked', async () => {
  const it = await phone('safari');
  await unanswered(it, 'lose', 5);
  const started = Date.now();
  const again = await done(it.page, 5, { started });
  assert.deepEqual(again.lines, ['5 × Gadget'], 'the message about the first one');
  assert.deepEqual(await taken(), ['ana 5'], 'nothing saved yet');
  it.page.waiting.tickNote(again.id); // "No, save this one too"
  assert.equal((await done(it.page, 5, { started })).status, 'saved');
  assert.deepEqual(await taken(), ['ana 5', 'ana 5']);
});

test('the list is still on the screen: once Invex can be asked, it is known to be saved and is not sent again', async () => {
  const it = await phone('safari');
  const sent = await unanswered(it, 'lose', 5);
  await it.page.draft(LIST(), { rows: [{}], sent: { list: sent } });
  assert.equal(await done(it.page, 6, { sent }), 'known', 'changed meanwhile');
  assert.equal(await done(it.page, 6, { sent }), 'known', 'Done pressed twice');
  assert.equal(it.page.sync.getSync().sent[sent.id].status, 'saved');
  assert.deepEqual([await taken(), notes(it.page)], [['ana 5'], []], 'the page itself says it');
});

test('a list that never arrived, still on the screen: Done sends it, and what is on its way still is too late', async () => {
  const it = await phone('safari');
  const sent = await unanswered(it, 'never', 5);
  await it.page.draft(LIST(), { rows: [{}], sent: { list: sent } });
  assert.equal((await done(it.page, 5, { sent })).status, 'saved');
  assert.deepEqual([await taken(), notes(it.page)], [['ana 5'], []]);
  assert.notEqual(it.page.sync.getSync().sent[sent.id].status, 'saved');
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
  assert.equal((await done(it.page, 3, { started: 1 })).status, 'saved');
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

test('moved to another site with a list open: one message for one move, also when the page stays open', async () => {
  const it = await phone('chrome');
  await it.page.draft(LIST(), ROWS());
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
    await it.page.draft(LIST(), ROWS());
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
