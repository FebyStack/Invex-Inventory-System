// A list that is not saved yet survives a closed app: the app's own code (frontend/src/lib/offline/drafts.ts) against the real
// server. `closed`: the app is opened again, with everything that was only in memory gone.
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
const rows = async (sql, params) => (await t.db.query(sql, params)).rows;
before(async () => {
  t = await start();
  ids = t.ids;
  ana = await addUser(t.db, 'ana', 'staff', ids.storeA);
  ben = await addUser(t.db, 'ben', 'staff', ids.storeA);
  await setPin(t, ana, '4821');
});
after(() => t.stop());
beforeEach(() => setStock(t.db, ids.gadget, ids.storeA, 100));

const stock = async () => (await rows('SELECT quantity FROM invex.product_stock WHERE product_id = $1 AND location_id = $2', [ids.gadget, ids.storeA]))[0].quantity;
async function phone(device = 'homeScreen') {
  const token = randomBytes(32).toString('hex');
  const [{ id }] = await rows('INSERT INTO invex.sessions (user_id, token_hash) VALUES ($1, $2) RETURNING id', [ana, createHash('sha256').update(token).digest('hex')]);
  const browser = openBrowser(device, t.port, `invex_session=${token}`);
  return { browser, session: id, page: await browser.load() };
}
const KEY = () => `stock_out ${ids.storeA}`;
const row = (quantity, more) => ({ key: 1, product_id: ids.gadget, quantity: String(quantity), raw: null, lot: null, ...more });
const list = (quantity, more) => ({ rows: [row(quantity)], reason: 'used', note: '', expired: [], same: {}, started: 1, ...more });
/** Puts `form` on the page and waits until the device has it. */
async function make(page, form, key = KEY()) { page.drafts.putDraft(key, () => form); await page.drafts.draftsKept(); }
const quantities = (page, key = KEY()) => page.drafts.linesOf(key, new Map(page.drafts.openDrafts()).get(key)).map((r) => r.quantity);
const onDevice = async (page) => (await page.db.readLists()).map(([key]) => key);
/** Save on the scan page, up to where the page hears of it. */
async function save({ sync, drafts }, quantity) {
  await drafts.draftsKept();
  drafts.putDraft(KEY(), (f) => ({ ...f, sent: true }));
  const data = { reason: 'used', items: [{ product_id: ids.gadget, quantity }] };
  return sync.saveRecord('stock_out', ids.storeA, data, { title: 'Stock out', lines: [] }, new AbortController().signal, undefined, KEY())
    .catch((e) => { drafts.putDraft(KEY(), (f) => ({ ...f, sent: { ...e.list, data: JSON.stringify(data) } })); throw e; });
}
const notes = ({ waiting, session }) => waiting.notesOf(session.ownerId());

test('a closed app: the list is there again and says so, until it is emptied', async () => {
  const { browser, page } = await phone();
  await make(page, list(3));
  const again = await browser.load();
  assert.deepEqual([quantities(again), again.drafts.isBack(KEY()), again.drafts.unsaved()], [['3'], true, 1]); // unsaved: logging out says so
  assert.deepEqual(toasts, ['A stock out list from before is still here. It is not saved yet.']);
  await make(again, list(0, { rows: [] }));
  assert.deepEqual([again.drafts.isBack(KEY()), again.drafts.unsaved()], [false, 0]);
  assert.deepEqual(quantities(await browser.load()), []);
});

test('without a connection too', async () => {
  const { browser, page } = await phone();
  await make(page, list(3));
  browser.net.down = true;
  assert.deepEqual(quantities(await browser.load()), ['3']);
});

test('no number that Invex may hide by then, and no answer about one', async () => {
  const { page } = await phone();
  const lot = { id: 5, lot: 'L1', expiry: '2030-01-01', quantity: 7654 };
  await make(page, list(2, { rows: [row(2, { lot, label: { code: 'IVX-1', pieces_left: 7654 }, error: 'Only 7654 left', photo: new Blob(['x']) })] }));
  await make(page, { rows: [row(4)], started: 1, product: { id: ids.gadget, name: 'Gadget', on_hand: 7654, lots: [lot] } }, `count ${ids.storeA} 0`);
  const kept = await page.db.readLists();
  assert.equal(kept.length, 2);
  assert.doesNotMatch(JSON.stringify(kept), /7654/);
  const [stored] = kept.find(([key]) => key === KEY())[1].draft.rows;
  assert.deepEqual([stored.lot.lot, stored.photo], ['L1', {}], 'a photo is never kept');
});

test('saving takes the list off the device in the same step, so it never comes back', async () => {
  const { browser, page } = await phone();
  await make(page, list(5));
  let again;
  browser.net.meanwhile = async () => { // the app is closed while the record is on its way
    assert.deepEqual(await onDevice(page), []);
    again = await browser.load();
  };
  await save(page, 5);
  await again.sync.syncNow();
  assert.deepEqual([quantities(again), await stock()], [[], 95]);
  assert.deepEqual(quantities(await browser.load()), []);
});

test('expired boxes that come next stay on the device', async () => {
  const { browser, page } = await phone();
  await make(page, list(5, { expired: [row(2)] }));
  assert.equal((await save(page, 5)).status, 'saved');
  const again = await browser.load();
  assert.deepEqual([quantities(again), again.drafts.openDrafts()[0][1].reason, await stock()], [['2'], 'expired', 95]);
});

test('a list that Invex refused is on the device again, also when the app closes right then', async () => {
  const { browser, page } = await phone();
  await make(page, list(500));
  assert.equal((await save(page, 500)).status, 'refused');
  assert.deepEqual([quantities(await browser.load()), await stock()], [['500'], 100]);
});

test('in a browser where nothing waits: closed before the answer, a saved list does not come back, and one that never arrived does', async () => {
  for (const [how, left, there] of [['lose', 95, []], ['never', 95, ['5']]]) {
    const { browser, page } = await phone('safari');
    await make(page, list(5));
    browser.net[how] = 1;
    await assert.rejects(save(page, 5).finally(() => { browser.net.down = true; }), /did not answer/);
    browser.net.down = false;
    const again = await browser.load();
    assert.deepEqual([quantities(again), await stock()], [there, left], how);
    assert.deepEqual(await onDevice(again), there.length ? [KEY()] : [], how);
    if (how === 'lose') assert.match(notes(again)[0].title, /is saved/);
    else { assert.deepEqual([notes(again), again.drafts.openDrafts()[0][1].sent], [[], undefined]); assert.equal(toasts.length, 1); }
  }
});

test('another person never gets it, and signing out or removing the device empties it', async () => {
  const one = await phone();
  await make(one.page, list(3));
  await rows('UPDATE invex.sessions SET user_id = $1 WHERE id = $2', [ben, one.session]);
  const bens = await one.browser.load();
  assert.deepEqual([bens.session.ownerId(), quantities(bens), await onDevice(bens), notes(bens)], [ben, [], [], []]);

  const two = await phone();
  await make(two.page, list(3));
  await two.page.sync.signOut();
  assert.deepEqual(await onDevice(two.page), []);

  const three = await phone();
  await make(three.page, list(3));
  await rows('DELETE FROM invex.sessions WHERE id = $1', [three.session]);
  const out = await three.browser.load();
  assert.deepEqual([out.session.getUser(), await onDevice(out)], [null, []]);
  assert.deepEqual(out.waiting.notesOf(ana).map((n) => n.title), ['Your stock out list was not saved'], 'they read it when they sign in again');
});

test('moved to another site while the app was closed: the list is gone, and one message says so', async () => {
  const { browser, page } = await phone();
  await make(page, list(3));
  try {
    await rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [ana, ids.storeB]);
    const again = await browser.load();
    assert.deepEqual([quantities(again), await onDevice(again), notes(again).map((n) => n.title)], [[], [], ['Your stock out list was not saved']]);
    assert.equal(notes(await browser.load()).length, 1);
  } finally { await rows('UPDATE invex.users SET location_id = $2 WHERE id = $1', [ana, ids.storeA]); }
});

test('on a shared device Invex asks whose list it is when it is older than ten minutes, or somebody saved something since', async () => {
  const shared = await shareDevice(t);
  const browser = openBrowser('homeScreen', t.port, shared.cookie);
  const page = await browser.load();
  page.leftList.touchList(KEY());
  await make(page, list(3));
  const soon = await browser.load();
  assert.deepEqual([quantities(soon), soon.leftList.isLeft(KEY(), true)], [['3'], false]);
  const [[key, kept]] = await soon.db.readLists();
  await soon.db.keepList({ key, list: { ...kept, at: kept.at - 11 * 60_000 } });
  const late = await browser.load();
  assert.equal(late.leftList.isLeft(KEY()), true);
  await late.db.keepList({ key, list: { ...kept, at: Date.now() - 1000 } });
  late.leftList.finishedList(`stock_in ${ids.storeA}`);
  assert.equal((await browser.load()).leftList.isLeft(KEY(), true), true);
});

test('a second tab does not get the list, so that it is not saved twice', async () => {
  const { browser, page } = await phone();
  await make(page, list(3));
  const other = await browser.load({ tab: true });
  assert.deepEqual(quantities(other), []);
  await make(other, list(8));
  assert.deepEqual(quantities(await browser.load()), ['3']);
});

test('Ask for stock: sent, closed before the answer and sent again is one request', async () => {
  const { browser, page } = await phone();
  const key = `transfer_request ${ids.storeA}`;
  const body = { from_location_id: ids.storeB, items: [{ product_id: ids.gadget, quantity: 2 }] };
  const ask = (p, pin) => new Promise((resolve, reject) => {
    p.drafts.putDraft(key, (f) => f ?? { rows: [row(2)], from: '', note: '', started: 1 });
    const { asked } = new Map(p.drafts.openDrafts()).get(key);
    browser.show(() => {
      const send = p.step.useTransferStep(asked, (sent) => { p.drafts.putDraft(key, (f) => ({ ...f, asked: sent })); return p.drafts.draftsKept(); });
      p.ask ??= send.request(body, pin).then(resolve, reject);
      return null;
    });
  });
  await ask(page);
  const again = await browser.load();
  assert.deepEqual(quantities(again, key), ['2']);
  await ask(again);
  assert.equal((await rows('SELECT count(*)::int AS n FROM invex.transfers WHERE requested_by = $1', [ana]))[0].n, 1);

  const shared = await shareDevice(t);
  const ipad = openBrowser('homeScreen', t.port, shared.cookie);
  const there = await ipad.load();
  there.drafts.putDraft(key, () => ({ rows: [row(2)], from: '', note: '', started: 1 }));
  const kept = [];
  ipad.show(() => {
    const send = there.step.useTransferStep(undefined, async (sent) => { kept.push(sent.text); });
    there.ask ??= send.request(body, { user_id: ana, pin: '4821' });
    return null;
  });
  await there.ask;
  assert.equal(kept.length, 1);
  assert.doesNotMatch(kept[0], /4821|who/, 'the PIN is not in what the page keeps');
});
