// The PDFs: the restock list and the label sheet, read back with what is in them.
// Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inflateSync } = require('node:zlib');
const { addUser, setLevels, setStock, signIn } = require('./setup');
const { start } = require('./api');
const { restockPdf } = require('../../backend/services/restockPdf');
const { labelPdf } = require('../../backend/services/labelPdf');
const { makePdf } = require('../../backend/src/utils/pdf');

const pages = (pdf) => pdf.toString('latin1').match(/\/Type \/Page\n/g).length;
/** The text of the file: each glyph through the ToUnicode table of its font, as a PDF reader copies it. */
function words(pdf) {
  const text = pdf.toString('latin1');
  const objects = new Map([...text.matchAll(/(\d+) 0 obj\n([^]*?)\nendobj/g)].map((m) => [m[1], m[2]]));
  const stream = (id) => inflateSync(Buffer.from(objects.get(id).split(/\nstream\n/)[1].replace(/\nendstream$/, ''), 'latin1')).toString('latin1');
  const fonts = new Map([...objects.values()].flatMap((o) => [...o.matchAll(/\/(F\d+) (\d+) 0 R/g)]).map(([, name, id]) => {
    const table = [];
    for (const [, ranges] of stream(/ToUnicode (\d+)/.exec(objects.get(id))[1]).matchAll(/beginbfrange\n([^]*?)\nendbfrange/g)) {
      for (const [, from, list] of ranges.matchAll(/<([0-9a-f]+)> <[0-9a-f]+> \[([^\]]*)\]/g)) {
        [...list.matchAll(/<([0-9a-f ]*)>/g)].forEach(([, hex], i) => { table[parseInt(from, 16) + i] = Buffer.from(hex.replaceAll(' ', ''), 'hex').swap16().toString('utf16le'); });
      }
    }
    return [name, table];
  }));
  let out = '';
  for (const o of objects.values()) {
    const id = /\/Type \/Page\b/.test(o) && /Contents (\d+)/.exec(o)?.[1];
    if (!id) continue;
    let table;
    for (const [, font, shown] of stream(id).matchAll(/\/(F\d+) [\d.]+ Tf|\[([^\]]*)\] TJ/g)) {
      if (font) table = fonts.get(font);
      else out += `${[...shown.matchAll(/<([0-9a-f]*)>/g)].map(([, hex]) => hex.match(/.{4}/g).map((g) => table[parseInt(g, 16)]).join('')).join('')}\n`;
    }
  }
  return out;
}

const row = (n, more) => ({ product: { name: `Item ${n}`, strength: '5 mg', sku: `SKU-${n}` }, location_id: 1, location_name: 'Site A', on_hand: 2, expired: 0, amount: 8, state: 'to_order', expected_date: null, ...more });
const label = (n, more) => ({ code: `IVX-${'A'.repeat(14)}${String.fromCharCode(65 + (n / 26))}${String.fromCharCode(65 + (n % 26))}`, name: 'Paracetamol', strength: '500 mg', pieces: 30, lot: 'L-1', expiry: '2028-01-31', ...more });

test('the restock list: sites, states, accents and the peso sign', async () => {
  const text = words(await restockPdf([
    row(1, { product: { name: 'Piñacillin ₱ Ünïqüe', strength: null, sku: 'P-1' }, on_hand: 5, expired: 3 }),
    row(2, { state: 'late', expected_date: '2026-01-12', ordered: 25, received: 6 }), row(3, { location_id: 2, location_name: 'Site B', state: 'ordered', expected_date: '2026-02-01', amount: 0 })], new Date('2026-01-20T02:00:00Z')));
  for (const part of ['Restock list', '20 Jan 2026', 'Site A', 'Site B', 'Piñacillin ₱ Ünïqüe', '5 (3 expired)', 'To order', 'Late, expected 12 Jan', '6 of 25 arrived', 'Ordered, expected 1 Feb', 'Page 1 of 1']) assert.ok(text.includes(part), `${part}\n${text}`);
});

test('characters that cannot be printed are left out', async () => {
  assert.match(words(await restockPdf([row(1, { product: { name: 'A\u000bB\uFFFEC\u0001D', strength: null, sku: 'S-1' } })], new Date())), /ABCD/);
});

test('nothing to order is one page that says so; 500 rows and names of 100 letters go on over pages', async () => {
  const none = await restockPdf([], new Date());
  assert.equal(pages(none), 1);
  assert.match(words(none), /Nothing to order/);
  const many = await restockPdf(Array.from({ length: 500 }, (_, n) => row(n, n % 3 ? {} : { product: { name: `${n} ${'Long name '.repeat(10)}`, strength: '10 mg/5 ml', sku: `S-${n}${'9'.repeat(40)}` } })), new Date());
  const text = words(many);
  assert.ok(pages(many) > 10);
  assert.equal(text.match(/Site A \(continued\)/g).length, pages(many) - 1);
  for (let n = 1; n < 500; n += 1) assert.match(text, new RegExp(`S(KU)?-${n}\\D|S-${n}9`), `row ${n}`);
});

test('labels: 24 on a page, everything on the sticker, nothing of a name lost where it fits', async () => {
  assert.deepEqual([pages(await labelPdf([label(0)])), pages(await labelPdf(Array.from({ length: 24 }, (_, n) => label(n)))), pages(await labelPdf(Array.from({ length: 100 }, (_, n) => label(n))))], [1, 1, 5]);
  const text = words(await labelPdf([label(0), label(1, { name: 'Amoxicillin and clavulanic acid for oral suspension', strength: '400 mg/57 mg per 5 ml', pieces: 1, lot: null, expiry: null })]));
  for (const part of ['Paracetamol', '500 mg', '30 pieces', 'Lot L-1', 'Expires 31 Jan 2028', label(0).code, label(1).code, '1 piece\n']) assert.ok(text.includes(part), `${part}\n${text}`);
  assert.match(text.replace(/\s+/g, ' '), /Amoxicillin and clavulanic acid for oral suspension/);
});

test('a name that is too long for the sticker is cut off, on its own sticker', async () => {
  const drawn = words(await labelPdf([label(0, { name: 'Wort '.repeat(200).trim(), strength: 'x'.repeat(100), lot: 'W'.repeat(50) })]));
  assert.match(drawn, /…/);
  assert.ok(drawn.length < 700, String(drawn.length));
});

test('a letter the font does not have does not stop a PDF', async () => {
  assert.ok((await labelPdf([label(0, { name: '薬 💊 Ω' })])).length > 1000);
  assert.ok((await makePdf({ title: 'x', margin: 10 }, (doc) => doc.text('ok'))).length > 1000);
});

test('over the API: the right type and name, and only what the person may see', async (ctx) => {
  const t = await start();
  ctx.after(() => t.stop());
  const file = (token, url) => t.page(`/api${url}`, { headers: { Authorization: `Bearer ${token}` } });
  const { db, ids } = t;
  const [admin, staff] = [await signIn(db, ids.admin), await signIn(db, await addUser(db, 'staff-b', 'staff', ids.storeB))];
  await setStock(db, ids.widget, ids.storeA, 1);
  await setLevels(db, ids.widget, 5);
  const list = await file(admin, '/restock.pdf');
  assert.deepEqual([list.status, list.headers.get('content-type'), list.headers.get('content-disposition').replace(/\d{4}-\d\d-\d\d/, 'DATE')], [200, 'application/pdf', 'attachment; filename="restock-DATE.pdf"']);
  const text = words(Buffer.from(await list.arrayBuffer()));
  assert.ok(text.includes('Store A') && text.includes('WIDGET'), text);
  assert.ok(!words(Buffer.from(await (await file(staff, '/restock.pdf')).arrayBuffer())).includes('Store A'));

  const { body } = await t.call(admin, 'POST', '/labels', { product_id: ids.widget, count: 2, pieces: 5 });
  const [one, two] = body.data.map((l) => l.id);
  const sheet = await file(admin, `/labels.pdf?ids=${one},${two},${one}`);
  assert.deepEqual([sheet.status, sheet.headers.get('content-disposition')], [200, 'attachment; filename="labels.pdf"']);
  assert.equal(words(Buffer.from(await sheet.arrayBuffer())).match(/IVX-/g).length, 2);
  for (const [ids_, status] of [['', 400], ['x', 400], ['1,', 400], [Array.from({ length: 101 }, (_, i) => i + 1).join(), 400], ['999999', 404]]) assert.equal((await t.call(admin, 'GET', `/labels.pdf?ids=${ids_}`)).status, status, ids_);
  await t.call(admin, 'POST', `/labels/${one}/void`);
  assert.equal((await t.call(admin, 'GET', `/labels.pdf?ids=${one},${two}`)).status, 404);
});
