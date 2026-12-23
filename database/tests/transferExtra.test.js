// More came than was sent: both sites count the product, and nobody who counts is told a number. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, GOOD, ago } = require('./countKit');

let k; let A; let B;
before(async () => { k = await countKit(); A = k.ids.storeA; B = k.ids.storeB; });
after(() => k?.t.stop());

const ok = async (who, url) => { const r = await k.t.call(k.token[who], 'GET', url); assert.equal(r.status, 200, r.text); return r.body; };
const today = async (site) => (await ok('admin', `/counts/today?location_id=${site}`)).data.items;
/** Is `product` on the list of this site: true when it is still to be counted, false when that is done, undefined when it is not there. */
const open = async (product, site) => { const item = (await today(site)).find((i) => i.product_id === product); return item && !item.done; };
const review = async (who, id) => (await ok(who, '/reviews?status=&limit=50')).data.find((r) => r.id === id);
/** `sent` pieces are sent, and `counted` come. Returns the answer, and its review. */
const move = async (product, sent, counted, more) => {
  const { id } = k.saved(await k.send([[product, sent]]));
  const r = await k.receive(id, [[product, counted]], more);
  return { r, extra: (await k.reviews(r)).find((x) => x.kind === 'transfer_difference') };
};

test('both sites get it on the list of today, next to what is chosen there, and hear no number', async () => {
  const p = await k.product({ L1: [1000, GOOD] });
  for (let i = 0; i < 6; i += 1) { await k.product(5); await k.product(5, { site: B }); }
  await k.rows('DELETE FROM invex.count_tasks'); // nobody asked for the list yet
  await k.rows('UPDATE invex.locations SET daily_counts = 2');
  const { r, extra } = await move(p, 2, 200);
  const [item] = r.record.items;
  assert.deepEqual([r.reviews, item.quantity, item.extra, item.on_hand], [['transfer_difference'], 200, 198, null], 'and the one who received it is not told how many there are');
  assert.deepEqual([await open(p, A), await open(p, B)], [true, true]);
  for (const site of [A, B]) assert.ok((await today(site)).filter((i) => i.product_id !== p).length >= 1, 'the others are chosen all the same');
  for (const who of ['a', 'b']) assert.equal((await ok(who, '/sync/snapshot')).products.find((x) => x.id === p).on_hand, null);

  const seen = await review('admin', extra.id);
  const { rows: [from] } = { rows: await k.rows('SELECT name FROM invex.locations WHERE id = $1', [A]) };
  assert.deepEqual([seen.from_location_id, seen.from_location_name, seen.details.counted, seen.details.sent], [A, from.name, 200, 2]);
  const told = await review('b', extra.id);
  assert.deepEqual([told.from_location_name, told.quantity, told.details.counted, told.details.sent], [from.name, null, null, null]);

  // Counted at both sites: nobody has to mark it as checked.
  await k.count([[p, 200]], { by: 'admin', site: B });
  assert.deepEqual([await open(p, B), (await review('admin', extra.id)).status], [false, 'waiting']);
  await k.count([[p, 800]], { by: 'admin', site: A });
  const done = await review('admin', extra.id);
  assert.deepEqual([done.status, done.decision_note], ['checked', 'Counted at both sites.']);
  await k.right(p, 800, A);
  await k.right(p, 200, B);
});

test('what was counted before it came is counted again, what was counted after it is not', async () => {
  const before_ = await k.product({ L1: [50, GOOD] });
  await today(A); await today(B);
  await k.rows('INSERT INTO invex.count_tasks (location_id, day, product_id) SELECT l, (now() AT TIME ZONE \'Asia/Manila\')::date, $1 FROM unnest($2::int[]) l ON CONFLICT DO NOTHING', [before_, [A, B]]);
  await k.count([[before_, 50]]);
  assert.equal(await open(before_, A), false);
  await move(before_, 2, 5);
  assert.deepEqual([await open(before_, A), await open(before_, B)], [true, true]);

  const later = await k.product({ L1: [50, GOOD] });
  const { id } = k.saved(await k.send([[later, 2]], { live: false, made_at: ago(40) }));
  await k.count([[later, 45]], { by: 'admin' });
  assert.deepEqual((await k.receive(id, [[later, 7]], { live: false, made_at: ago(20) })).reviews.slice(0, 1), ['transfer_difference']);
  assert.deepEqual([await open(later, A), await open(later, B)], [false, true], 'the count of this site was made after that');
});

test('as many as were sent, or fewer: no list changes', async () => {
  const p = await k.product({ L1: [50, GOOD] });
  await today(A); await today(B);
  await k.rows('DELETE FROM invex.count_tasks WHERE product_id = $1', [p]);
  await move(p, 3, 3);
  await move(p, 3, 1);
  assert.deepEqual([await open(p, A), await open(p, B)], [undefined, undefined]);
});
