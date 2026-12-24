// The rules behind the pages of part 9: what an export button asks for, who gets which guide and when, and the words of
// the System page. Node strips the types of the app's own files. Run: pnpm test
require('./env');
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { capabilitiesOf } = require('../../backend/src/utils/capabilities');

let app;
before(async () => {
  app = Object.assign({}, await import('../../frontend/src/lib/exports.ts'), await import('../../frontend/src/lib/guide.ts'), await import('../../frontend/src/lib/system.ts'), await import('../../frontend/src/lib/records.ts'), await import('../../frontend/src/lib/activity.ts'));
});

const NONE = { kind: '', location_id: '', user_id: '', from: '', to: '' };
const as = (role) => (capability) => capabilitiesOf(role).includes(capability);

// ---- Exports ----

test('the file of Records has the filters of the page, with the names the server uses', () => {
  assert.equal(app.recordsFile(NONE), '/export/records');
  assert.equal(app.recordsFile({ ...NONE, kind: 'stock_in' }), '/export/records?kind=in');
  assert.equal(app.recordsFile({ ...NONE, kind: 'stock_out', location_id: '2', user_id: '7', from: '2026-01-01', to: '2026-01-31' }),
    '/export/records?location_id=2&user_id=7&from=2026-01-01&to=2026-01-31&kind=out');
  for (const kind of ['write_off', 'correction', 'count']) assert.equal(app.recordsFile({ ...NONE, kind }), `/export/records?kind=${kind}`);
});

test('with only transfers on the page it is the file of transfers, and none when that file cannot follow a filter', () => {
  assert.equal(app.recordsFile({ ...NONE, kind: 'transfer', location_id: '2' }), '/export/transfers?location_id=2');
  assert.equal(app.recordsFile({ ...NONE, kind: 'transfer', from: '2026-01-01', to: '2026-01-31' }), '/export/transfers?from=2026-01-01&to=2026-01-31');
  assert.equal(app.recordsFile({ ...NONE, kind: 'transfer', user_id: '7' }), null);
});

test('the file of transfers has the statuses of the tab, the site and the period', () => {
  assert.equal(app.transfersFile({ status: 'in_transit,short', location_id: '' }), '/export/transfers?status=in_transit%2Cshort');
  assert.equal(app.transfersFile({ status: 'received', location_id: '1' }), '/export/transfers?status=received&location_id=1');
  assert.equal(app.transfersFile({ status: 'received', location_id: '', from: '2026-01-01', to: '' }), '/export/transfers?status=received&from=2026-01-01');
});

// ---- The guide ----

test('staff get 4 cards, admins 5, the super admin 4, a shared iPad the 4 of staff in its own words', () => {
  assert.deepEqual(['staff', 'admin', 'super_admin'].map((role) => app.guideOf(as(role), false).length), [4, 5, 4]);
  for (const [role, shared] of [['staff', false], ['staff', true], ['admin', false]]) { // a phone has another first card, and it ends the same
    const [usual, ...rest] = app.guideOf(as(role), shared);
    const [phone, ...same] = app.guideOf(as(role), shared, true);
    assert.deepEqual([same, /Today/.test(phone.title), phone.lines.includes(usual.lines.at(-1))], [rest, true, true]);
  }
  assert.deepEqual(app.guideOf(as('super_admin'), false, true), app.guideOf(as('super_admin'), false)); // moves no stock
  assert.equal(app.guideOf(as('staff'), true).length, 4);
});

test('a guide says nothing about what somebody cannot do', () => {
  const said = (role, shared = false) => app.guideOf(as(role), shared).flatMap((card) => [card.title, ...card.lines]).join('\n');
  assert.match(said('super_admin'), /backup/i);
  assert.doesNotMatch(said('super_admin'), /Press \+|Restock/);
  assert.match(said('admin'), /To review/);
  assert.doesNotMatch(said('admin'), /Until you decide, the stock stays as it is/); // not true for "Not enough"
  assert.doesNotMatch(said('admin'), /System|Back up now/);
  assert.doesNotMatch(said('staff'), /To review|Cabinet links|System/);
  assert.match(said('staff', true), /your PIN/);
  assert.doesNotMatch(said('staff', true), /Undo|under your name/); // nobody is signed in by name there
});

test('every guide says how Invex gets on the Home Screen, and where notifications are turned on', () => {
  for (const cards of [...['staff', 'admin', 'super_admin'].map((role) => app.guideOf(as(role), false)), app.guideOf(as('staff'), true)]) {
    const text = cards.flatMap((card) => card.lines).join('\n');
    assert.match(text, /Add to Home Screen/);
    assert.match(text, /turn on notifications/i);
  }
});

test('the guide comes once: for a person until it was seen anywhere, on a shared device once', () => {
  assert.equal(app.isGuideDue({ guide_seen_at: null }, false), true);
  assert.equal(app.isGuideDue({ guide_seen_at: '2026-06-01T00:00:00Z' }, false), false);
  assert.equal(app.isGuideDue({ guide_seen_at: null }, true), false, 'skipped without a connection');
  assert.equal(app.isGuideDue({}, false), false, 'kept on the device by an older version of the app: not known');
  assert.equal(app.isGuideDue({ device: { id: 3, name: 'iPad' } }, false), true);
  assert.equal(app.isGuideDue({ device: { id: 3, name: 'iPad' } }, true), false);
});

// ---- System ----

const run = (id, ok) => ({ id, ok });

test('a missing key or folder, no nightly backup and no good one are said in plain words', () => {
  const well = { hour: 2, key: true, folder: true, last_good: run(1, true) };
  assert.deepEqual(app.backupWarnings(well), []);
  assert.match(app.backupWarnings({ ...well, folder: false })[0], /cannot make backups: no folder is set/);
  assert.match(app.backupWarnings({ ...well, key: false })[0], /cannot make backups: no key is set/);
  assert.match(app.backupWarnings({ ...well, key: false, folder: false })[0], /no folder and no key is set/);
  assert.deepEqual(app.backupWarnings({ ...well, hour: null, last_good: null }), ['The nightly backup is off on this server.', 'There is no good backup yet.']);
  assert.deepEqual(app.backupWarnings({ ...well, last_good: { ...run(1, true), message: 'No old backup was deleted.' } }), ['No old backup was deleted.']);
});

test('Back up now waits for its own backup, not for the one before', () => {
  assert.equal(app.endOf(5, { running: run(5, null), last: run(4, true) }), 'running');
  assert.equal(app.endOf(5, { running: null, last: run(4, true) }), 'running');
  assert.equal(app.endOf(5, { running: null, last: run(5, true) }), 'good');
  assert.equal(app.endOf(5, { running: null, last: run(5, false) }), 'failed');
});

test('sizes, times and reasons in words', () => {
  assert.deepEqual([0, 900, 1536, 12 * 1024 ** 2, 3 * 1024 ** 3].map(app.bytesText), ['0 bytes', '900 bytes', '1.5 KB', '12 MB', '3.0 GB']);
  assert.deepEqual([30, 60, 7200, 49 * 3600].map(app.longText), ['0 minutes', '1 minute', '2 hours', '2 days']);
  assert.match(app.pushReason('HTTP 403'), /refused .*403/);
  assert.match(app.pushReason('ENOTFOUND'), /could not be reached/);
  assert.equal(app.outcomeText('timeout'), 'no answer in time');
});

test('the accuracy of the counts: never 100% with one that was off, and no number without counts', () => {
  assert.equal(app.accuracyText({ counts: 0, counts_matched: 0 }), 'No counts');
  assert.equal(app.accuracyText({ counts: 4, counts_matched: 3 }), '75%');
  assert.equal(app.accuracyText({ counts: 1000, counts_matched: 999 }), '99%');
  assert.equal(app.accuracyText({ counts: 3, counts_matched: 3 }), '100%');
});

test('every kind of review the server makes has a name on the page', () => {
  for (const kind of ['short', 'expired_lot', 'lot_changed', 'clock', 'write_off', 'held', 'person', 'no_barcode', 'label_used', 'other_product', 'pack_size', 'transfer_difference', 'separate_delivery', 'count_difference', 'count_changed', 'counted_twice']) {
    assert.ok(app.REVIEW_KIND[kind], kind);
  }
});

// ---- Activity and Data changes ----

test('a line of Activity says in words what was kept with it, also of an older version', () => {
  const said = (action, details) => app.detailsText(action, details);
  assert.equal(said('ASK', '{"question":"gloves?","outcome":"answered","rows":2}'), '“gloves?” · answered, 2 rows');
  assert.equal(said('CREATE_OUT_ORDER', { reference_no: 'OUT-1', itemCount: 1 }), '1 item');
  assert.equal(said('REFUSE_HELD', { refused: 3, note: 'Old tablet' }), '3 records · Old tablet');
  assert.equal(said('CHANGE_LOT_DATE', { product_name: 'Saline', batch_no: 'A1', old_date: null, new_date: '2030-05-01', reason: 'Read wrong', quantity: 4 }), '4 pieces · lot A1 · no date → May 1, 2030 · Read wrong');
  assert.equal(said('UPDATE_PRODUCT', { updatedFields: ['name', 'unit_price'] }), 'name, unit price');
  assert.equal(said('LOGIN', { username: 'ana', full_name: 'Ana', message: 'User logged in successfully.' }), '');
  assert.equal(said('SOMETHING_OLD', 'just a text'), 'just a text');
  assert.equal(said('LOGOUT', null), '');
});

test('what a line is about: the name when it was kept, else the number', () => {
  assert.deepEqual(app.aboutOf({ entity_type: 'products', entity_id: 4, details: { name: 'Saline' } }), ['Saline', 'Product']);
  assert.deepEqual(app.aboutOf({ entity_type: 'product_batches', entity_id: 4, details: null }), ['Lot', 'no. 4']);
  assert.deepEqual(app.aboutOf({ entity_type: null, entity_id: null, details: null }), []);
});

test('a data change shows only the columns that differ', () => {
  assert.deepEqual(app.changesOf({ id: 1, name: 'A', note: null }, { id: 1, name: 'B', note: '' }), [['Name', 'A', 'B']]);
  assert.deepEqual(app.changesOf(null, { id: 1, tags: ['x'], note: null }), [['Id', '—', '1'], ['Tags', '—', '["x"]']]);
  const [seen, day, on] = app.changesOf({ seen_at: null, expiry: '2026-01-31', active: true }, { seen_at: '2026-12-23T20:24:16.015822+08:00', expiry: null, active: false });
  assert.match(seen[2], /^Dec 23, 2026 · \d+:24 [AP]M$/);
  assert.deepEqual([day[1], on[1], on[2]], ['Jan 31, 2026', 'yes', 'no']);
});
