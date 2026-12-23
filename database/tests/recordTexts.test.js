// What the app says about records that are not saved, or only partly: which held ones an admin can still apply, who made them,
// and what stays after an undo. Node strips the types of the app's own file. Run: pnpm test
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let texts;
before(async () => { texts = { ...await import('../../frontend/src/lib/records.ts'), ...await import('../../frontend/src/lib/format.ts') }; });

const held = (codes, reason = codes[0]) => ({ reason: reason?.toLowerCase() ?? null, details: { items: codes.map((code) => ({ name: 'ITEM', quantity: 1, ...(code && { code }) })) } });

test('a held record is only offered to be applied when something of it can be saved', () => {
  for (const codes of [['LABEL_UNKNOWN'], ['LABEL_PRODUCT'], ['INVALID_RECORD'], ['CATEGORY_DELETED'], ['LABEL_UNKNOWN', 'INVALID_RECORD']]) assert.equal(texts.canApply(held(codes)), false, codes.join());
  for (const codes of [['EXPIRY_REQUIRED'], ['PRODUCT_NOT_FOUND'], ['LOT_DATE_DIFFERS'], ['PRODUCT_NAME_TAKEN'], ['TOO_MANY_PIECES'], ['LABEL_UNKNOWN', 'EXPIRY_REQUIRED']]) assert.equal(texts.canApply(held(codes)), true, codes.join());
  // The whole record is wrong, or nothing is known about it but why it was not sent in time.
  for (const [reason, can] of [['INVALID_RECORD', false], ['NOTE_REQUIRED', false], ['INVALID_SITE', false], ['INVALID_ID', true], ['UNKNOWN_KIND', true], ['SESSION_ENDED', true]]) {
    assert.equal(texts.canApply(held([undefined], reason)), can, reason);
    assert.equal(texts.canApply({ reason: reason.toLowerCase(), details: {} }), can, reason);
  }
  // A product that never was in Invex; a deleted one still has its name.
  assert.equal(texts.canApply({ reason: 'product_not_found', details: { items: [{ name: null, quantity: 1, code: 'PRODUCT_NOT_FOUND' }] } }), false);
});

test('what the last try answered counts more than what was known before', () => {
  const r = held([undefined, undefined], 'SESSION_ENDED');
  assert.equal(texts.canApply(r, { code: 'LABEL_UNKNOWN', left_out: [{ item: 0, code: 'LABEL_UNKNOWN' }, { item: 1, code: 'INVALID_RECORD' }] }), false);
  assert.equal(texts.canApply(r, { code: 'LABEL_UNKNOWN', left_out: [{ item: 0, code: 'LABEL_UNKNOWN' }, { item: 1, code: 'EXPIRY_REQUIRED' }] }), true);
  assert.equal(texts.canApply(r, { code: 'INVALID_RECORD' }), false);
  assert.equal(texts.canApply(r, { code: undefined }), true); // no connection
});

test('an item always says how much, and a record who made it as far as that is known', () => {
  assert.equal(texts.itemText({ name: 'ITEM', quantity: 4, lot: 'L1' }), '4 × ITEM, lot L1');
  assert.equal(texts.itemText({ name: 'ITEM', quantity: null, lot: null, label_code: 'IVX-A' }), '1 box × ITEM, label IVX-A');
  assert.equal(texts.itemText({ name: null, quantity: 0 }), '0 × Unknown product');
  assert.equal(texts.maker({ made_by: 'Ana', device: 'Desk', details: {} }), 'Ana');
  assert.equal(texts.maker({ made_by: null, device: 'Desk', details: { picked_name: 'Ana' } }), 'Ana (not confirmed) on Desk');
  assert.equal(texts.maker({ made_by: null, device: 'Desk', details: null }), 'Someone on Desk');
});

test('the items that were not saved are named: all of a held record, or the ones left out', () => {
  const lines = ['1 × A', '2 × B', '3 × C'];
  assert.deepEqual(texts.notSaved({ status: 'held' }, lines), lines);
  assert.deepEqual(texts.notSaved({ status: 'review', left_out: [{ item: 0 }, { item: 2 }] }, lines), ['1 × A', '3 × C']);
  assert.deepEqual(texts.notSaved({ status: 'saved' }, lines), []);
});

test('after an undo it is said what stays, and which product came back', () => {
  const plain = 'The stock is as it was before.';
  assert.equal(texts.undoneText({ saved_later: [] }), plain);
  assert.equal(texts.undoneText(undefined), plain); // the answer to an earlier try got lost
  const later = [{ reference_no: 'IN-A-00009', items: [{ name: 'ITEM', quantity: 7 }, { name: 'OTHER', quantity: 1 }] }];
  const text = texts.undoneText({ saved_later: later });
  assert.match(text, /stays: 7 × ITEM; 1 × OTHER\./);
  assert.match(text, /IN-A-00009 in Records/);
  assert.doesNotMatch(text, /The stock is as it was/);
  const nothing = { reference_no: null, items: [] }; // an admin decided the rest, and none of it could be saved
  assert.equal(texts.staysText([nothing]), '');
  assert.equal(texts.undoneText({ saved_later: [nothing] }), plain);
  assert.equal(texts.undoneText({ saved_later: [nothing, ...later] }), text);
  assert.match(texts.undoneText({ saved_later: [], back: ['ITEM'] }), /ITEM was deleted\. It is back in Products/);
});

test('after a refusal or an undo it is said what becomes of a count that did not find the pieces', () => {
  const waits = { name: 'Gauze', status: 'waiting', counted: 15, difference: -5, taken_back: 0 };
  const corrected = { ...waits, status: 'corrected' };
  assert.equal(texts.countsText([]), '');
  assert.equal(texts.countsText([waits]), 'A count of Gauze found 15, 5 fewer than Invex expects now. That count now waits in To review for an admin.');
  assert.equal(texts.countsText([corrected]), 'A count of Gauze found 15, 5 fewer than Invex expects now. The stock is corrected to that count.');
  assert.match(texts.countsText([{ ...corrected, counted: 1, difference: 1 }]), /found 1, 1 more than /);
  assert.equal(texts.countsText([{ ...waits, status: 'matched', difference: 0 }]), 'A count of Gauze found 15, as many as Invex expects now. The stock is corrected to that count.');
  assert.equal(texts.countsText([waits, { ...corrected, name: 'Tape' }].map((c) => ({ ...c, counted: null, difference: null, taken_back: null }))),
    'A count of Gauze was compared again. That count now waits in To review for an admin. A count of Tape was compared again. The stock is corrected to that count.', 'no number before it is counted again');
  assert.match(texts.undoneText({ saved_later: [], counts: [waits] }), /^The stock is as it was before\. A count of Gauze/);
  assert.match(texts.undoneText({ saved_later: [], counts: [corrected] }), /^A count of Gauze/, 'a corrected stock is not as it was');
  // It had changed the stock before: that is taken back until an admin decides.
  assert.match(texts.countsText([{ ...waits, taken_back: -3 }]), /for an admin\. Until then the 3 pieces it took off before are in stock again\.$/);
  assert.match(texts.countsText([{ ...waits, taken_back: 1 }]), /for an admin\. Until then the 1 piece it added before is not in stock\.$/);
  assert.match(texts.undoneText({ saved_later: [], counts: [{ ...waits, taken_back: -3 }] }), /^A count of Gauze/);
});

test('a transfer is counted once: a second count, or what was left out of the first, cannot be applied', () => {
  const held = (kind, reason, more) => ({ reason, details: { kind, items: [{ name: 'Gloves', quantity: 2 }], ...more } });
  // Held for another reason, and counted by somebody else meanwhile.
  for (const [status, can] of [['in_transit', true], ['received', false], ['short', false], ['reversed', false]]) assert.equal(texts.canApply({ ...held('transfer_receive', 'same_person'), transfer_status: status }), can, status);
  for (const reason of ['already_received', 'already_reversed']) {
    assert.equal(texts.canApply(held('transfer_receive', reason)), false, reason);
    assert.equal(texts.canApply(held('transfer_send', reason)), true, reason); // then it goes without its request
  }
  assert.equal(texts.canApply(held('transfer_receive', 'invalid_item', { partly: true })), false);
  assert.equal(texts.canApply(held('transfer_send', 'invalid_item', { partly: true })), true);
  for (const reason of ['same_person', 'transfer_not_found', 'transfer_cancelled']) assert.equal(texts.canApply(held('transfer_receive', reason)), true, reason);
  assert.equal(texts.canApply(held('transfer_receive', 'transfer_not_found'), { code: 'ALREADY_RECEIVED' }), false); // as the last try answered
});

test('the name of a field stands in a sentence without the signs around it', () => {
  for (const [label, name] of [['Unit price (₱)', 'Unit price'], ['Name *', 'Name'], ['Reason:', 'Reason'], ['How many have this date?', 'How many have this date'], ['Low level', 'Low level'], ['', '']]) {
    assert.equal(texts.labelText(label), name);
  }
});

test('an undo says where the pieces go', () => {
  assert.equal(texts.undoWhat('stock_in'), 'These pieces leave the stock again.'); // an import too
  assert.equal(texts.undoWhat('correction'), 'What it changed in the stock is taken back.');
  assert.equal(texts.undoWhat('count'), 'This count then changes nothing, and the product can be counted again.'); // it waits still
  for (const kind of ['stock_out', 'write_off']) assert.equal(texts.undoWhat(kind), 'The pieces go back to where they were.');
});

test('a count that waits: what was found, why it waits and what the stock is until then', () => {
  const review = (details, more) => ({ quantity: Math.abs(details.difference), status: 'waiting', details: { counted: 495, expected: 500, difference: -5, reported: 0, as_used: false, week: null, ...details }, ...more });
  const plain = 'Ana counted 495. Invex expected 500: 5 fewer. If you approve it, 5 pieces are taken off. Until then the stock stays as it is.';
  assert.equal(texts.countOffText('Ana', review({ difference: -5 })), plain);
  const twice = [{ counted: 60, expected: 100, counted_by: 'Ben', device: null, made_at: '2026-06-02T01:00:00Z', taken_back_at: '2026-06-02T01:02:00Z' }];
  const before = /^Ben counted 60 on .+, when Invex expected 100, and took it back on .+\. /;
  assert.match(texts.countOffText('Ana', review({ difference: -5, twice })), new RegExp(`${before.source}Then Ana counted 495\\. Invex expected 500: 5 fewer`));
  assert.match(texts.countedTwiceText('Ana', { counted: 100, expected: 100, twice }), new RegExp(`${before.source}Then Ana counted 100, and Invex expected 100\\.`));
  assert.match(texts.countedTwiceText('Ana', { twice }), new RegExp(`${before.source}Nobody counted it again by the end of the next day\\. Count this item\\.$`));
  assert.equal(texts.countOffText('Ana', review({ difference: -5, week: -12 })), plain.replace('5 fewer.', '5 fewer. With the counts of the last 7 days: 12 fewer.'));
  assert.equal(texts.countOffText('Ana', review({ difference: -5, week: -12 }, { status: 'approved' })), 'Ana counted 495. Invex expected 500: 5 fewer. With the counts of the last 7 days: 12 fewer.');
  assert.match(texts.countOffText('Ana', review({ counted: 60, expected: 50, difference: 10, reported: 50 })), /expected 50, without 50 that wait to be written off: 10 more\. If you approve it, 10 pieces are added\./);
  // It had changed the stock before.
  const again = (was, difference = -8) => texts.countOffText('Ana', review({ difference, was: { expected: 498, ...was } }));
  assert.match(again({ difference: -3, approved: true }), /an admin approved 3 fewer\. .*8 fewer\. If you approve it, 8 pieces are taken off\. Until then the 3 pieces it took off before are in stock again\.$/);
  assert.match(again({ difference: 2 }), /Until then the 2 pieces it added before are not in stock\.$/);
  assert.match(again({ difference: 0 }), /Until then the stock stays as it is\.$/);
  // Pieces of a transfer can stand there already: what the review says of it, and what to do.
  const transfers = [{ id: 7, from: { name: 'Site A' }, to: { name: 'Site B' }, pieces: 5 }];
  assert.equal(texts.countOffText('Ana', review({ counted: 505, difference: 5, transfers })), 'Ana counted 505. Invex expected 500: 5 more. 5 pieces of transfer 7 from Site A to Site B were not in any stock then. '
    + 'If the extra pieces are those, the transfer puts them in the stock, now or already: choose "Those of the transfer", and they are not added twice. If they are really extra, add them. Until then the stock stays as it is.');
  assert.match(texts.countOffText('Ana', review({ counted: 503, difference: 3, transfers })), /really extra, add them\. The two numbers are not the same, so count this item again once the transfer is done\. Until/);
  // Only the transfer is new: what Invex expected then is the same.
  assert.match(texts.countOffText('Ana', review({ counted: 502, difference: 2, transfers, was: { expected: 500, difference: 2 } })), /^Ana counted 502\. Invex expected 500: 2 more\. .*Until then the 2 pieces it added before are not in stock\.$/);
  assert.equal(texts.countOffText('Ana', review({ counted: null, difference: null })), 'Ana counted this product, and the number was far from what Invex expected.');
  // Before it is refused.
  assert.equal(texts.refuseCountText(review({ difference: -5 }).details), 'This count then changes nothing, and the product can be counted again.');
  assert.match(texts.refuseCountText({ was: { difference: -3 } }), /^The 3 pieces it took off before stay in stock, and/);
});
