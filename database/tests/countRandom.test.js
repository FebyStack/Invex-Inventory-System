// Long random days with fixed seeds: every kind of record at both sites, online, late and out of order, with decisions and undos in
// between. Beside them runs a model that knows one rule: what a site has is what happened there, played again from the start in the order in
// which it was made. Invex, which only ever changes what it has, must say the same after every step.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { countKit, GOOD, LATER, SOON } = require('./countKit');

let k;
before(async () => { k = await countKit(); });
after(() => k.t.stop());

const dice = (seed) => {
  let x = seed;
  const next = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const upTo = (n) => Math.floor(next() * n);
  return { upTo, chance: (part) => next() < part, one: (list) => list[upTo(list.length)] };
};
const isSmall = ({ difference, expected }) => Math.abs(difference) <= 5 && Math.abs(difference) * 10 <= expected;

/** One product at one site. `at` orders what happened: late records by the time they were made, live ones after all of those. */
class Shelf {
  constructor(start) { this.start = start; this.events = []; }

  /** Plays everything again and returns how many there are. A count that stands makes it what was counted. */
  play() {
    let stock = this.start;
    this.events.sort((a, b) => a.at - b.at);
    for (const e of this.events) {
      if (e.type === 'move') stock += e.pieces;
      if (e.type !== 'count') continue;
      e.expected = Math.max(stock - this.reported(e.at), Math.min(e.counted, stock));
      e.difference = e.counted - e.expected;
      if (e.waits && !e.difference) e.waits = false;
      if (!e.waits) stock += e.difference;
    }
    return stock;
  }

  /** Pieces that waited to be written off at that moment. */
  reported(at = Infinity) {
    return this.events.filter((e) => e.type === 'report' && e.at <= at && !(e.decided <= at)).reduce((sum, e) => sum + e.pieces, 0);
  }

  /** What a record made at `at` can take: also what the next count took off, as that one is looked at again. */
  free(at) {
    const stock = this.play();
    const next = this.events.find((e) => e.type === 'count' && !e.waits && e.at > at);
    return stock + Math.max(0, -(next?.difference ?? 0));
  }

  waiting() { return this.events.find((e) => e.type === 'count' && e.waits); }

  drop(event) { this.events.splice(this.events.indexOf(event), 1); }
}

async function run(seed, steps) {
  const { upTo, chance, one } = dice(seed);
  const { storeA, storeB } = k.ids;
  const staff = { [storeA]: 'a', [storeB]: 'b' };
  const other = { [storeA]: storeB, [storeB]: storeA };
  const shelves = new Map();
  for (const [start, lots] of [[60], [25], [0], [50, { L1: [30, GOOD], L2: [20, LATER] }], [64, { L1: [9, SOON], L2: [40, GOOD], L3: [15, LATER] }], [50, { L1: [50, GOOD] }]]) {
    const p = await k.product(lots ?? start);
    if (lots) await k.boxes(p, 9, 'L1');
    await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 0)', [p, storeB]);
    shelves.set(`${p}:${storeA}`, Object.assign(new Shelf(start), { p, site: storeA, lots }));
    shelves.set(`${p}:${storeB}`, Object.assign(new Shelf(0), { p, site: storeB, lots }));
  }
  const all = [...shelves.values()];
  // Late records were made two seconds apart, the last one five minutes before this started, however long it takes.
  const first = Date.now() - (steps * 2 + 300) * 1000;
  let clock = 0;
  let live = 1e6;
  let queue = []; // made, and still on the device
  const road = []; // sent, and not received
  const done = {};
  const seen = (what) => { done[what] = (done[what] ?? 0) + 1; };

  const save = async ({ kind, by, s, data, isLive, at: made }) => {
    const at = isLive ? (live += 1) : made;
    const [item] = data.items;
    const [stock, free, reported, waits] = [s.play(), s.free(at), s.reported(), s.waiting()];
    const r = await k.sync(kind, data, { by, site: s.site, live: isLive, ...(!isLive && { made_at: new Date(first + made * 1000).toISOString() }) });
    const what = `${kind} ${JSON.stringify(data)} at ${at} by ${by}, had ${stock} (free ${free}, reported ${reported}) → ${JSON.stringify(r)}`;
    const [got] = r.record?.items ?? [];
    if (kind === 'count' && waits) {
      assert.equal(r.code, 'COUNT_WAITING', what);
      return seen('a second count waits');
    }
    if (!got && r.status === 'held' && r.code === 'NOT_ENOUGH') {
      // With this record a count after it would take off more than there is: an admin has to look.
      const pieces = Math.min(item.quantity, free);
      const would = { type: 'move', at, pieces: -pieces };
      s.events.push(would);
      assert.ok(s.play() < 0, what);
      s.drop(would);
      return seen('held');
    }
    if (!got) {
      assert.ok(isLive && r.code === 'NOT_ENOUGH' && item.quantity > stock - reported, what);
      return seen('not enough');
    }
    if (kind === 'count') {
      const e = { type: 'count', at, counted: item.counted, id: got.count_id, waits: true };
      s.events.push(e);
      s.play();
      e.waits &&= !(free + e.difference >= 0 && (isSmall(e) || by === 'admin'));
      assert.deepEqual([got.expected, got.difference, got.status], [e.expected, e.difference, e.waits ? 'waiting' : e.difference ? 'corrected' : 'matched'], what);
      return seen(got.status);
    }
    const pieces = item.quantity - (got.short ?? 0);
    if (kind === 'stock_in' || kind === 'transfer_receive') s.events.push({ type: 'move', at, pieces, kind, id: r.record.id });
    else {
      // All that was asked for, or all there is: pieces that wait to be written off may be left out.
      assert.ok(pieces <= free && (!got.short || free - pieces <= reported), what);
      if (got.short) seen('short');
      if (data.reason === 'damaged' && by !== 'admin') {
        // One review for each lot.
        const parts = (await k.reviews(r)).filter((review) => review.kind === 'write_off');
        assert.equal(parts.reduce((sum, review) => sum + review.quantity, 0), pieces, what);
        for (const review of parts) s.events.push({ type: 'report', at, pieces: review.quantity, review: review.id });
        return seen('reported');
      }
      s.events.push({ type: 'move', at, pieces: -pieces, kind, id: r.record.id });
      if (kind === 'transfer_send' && pieces) road.push({ id: r.record.id, s: shelves.get(`${s.p}:${other[s.site]}`), pieces, isLive });
    }
    return seen(kind);
  };

  const decide = async (s) => {
    const review = one(await k.rows(`SELECT id, kind, quantity FROM invex.stock_reviews
      WHERE product_id = $1 AND location_id = $2 AND status = 'waiting' AND kind IN ('count_difference', 'write_off') ORDER BY id`, [s.p, s.site]));
    if (!review) return;
    const approve = chance(0.65);
    const e = review.kind === 'write_off' ? s.events.find((x) => x.review === review.id) : s.waiting();
    const left = review.kind === 'write_off' ? s.play() - e.pieces : s.free(e.at) + e.difference;
    const r = await k.decide(review.id, { action: approve ? 'approve' : 'refuse', note: 'x' });
    // Pieces of a write-off are of one lot: that one can have fewer than the product.
    if (r.status === 409 && approve && (left < 0 || (s.lots && review.kind === 'write_off'))) return void seen('approve refused');
    assert.equal(r.status, 200, `${approve ? 'approve' : 'refuse'} ${JSON.stringify(review)}, leaves ${left} → ${r.text}`);
    if (e.type === 'count') {
      if (approve) e.waits = false; else s.drop(e);
    } else {
      e.decided = (live += 1);
      if (approve) s.events.push({ type: 'move', at: e.decided, pieces: -e.pieces, kind: 'write_off' });
    }
    seen(`${approve ? 'approve' : 'refuse'} ${review.kind}`);
  };

  const undo = async (s) => {
    s.play();
    const e = one(s.events.filter((x) => (x.type === 'count' && !x.waits && x.difference) || ['stock_out', 'stock_in'].includes(x.kind) && x.id));
    if (!e) return;
    const [c] = e.type === 'count' ? await k.rows('SELECT order_id, adjustment_id FROM invex.counts WHERE id = $1', [e.id]) : [];
    const ref = !c ? e : c.order_id ? { kind: 'stock_out', id: c.order_id } : { kind: 'correction', id: c.adjustment_id };
    const r = await k.undo('admin', ref, 'x');
    if (r.status === 200) s.drop(e);
    else assert.ok(r.status === 409 && (e.kind === 'stock_in' || e.difference > 0), `undo ${JSON.stringify(e)} → ${r.text}`); // those pieces are used
    seen(`undo ${e.kind ?? 'count'}${r.status === 200 ? '' : ' refused'}`);
  };

  const same = async () => {
    for (const s of all) {
      const stock = s.play();
      assert.ok(stock >= 0);
      await k.right(s.p, stock, s.site);
      const inOrder = (list) => list.sort((a, b) => a[0] - b[0]);
      const saved = (await k.counts(s.p, s.site)).filter((c) => !['refused', 'undone'].includes(c.status));
      assert.deepEqual(inOrder(saved.map((c) => [c.id, c.expected, c.difference, c.status === 'waiting'])),
        inOrder(s.events.filter((e) => e.type === 'count').map((e) => [e.id, e.expected, e.difference, e.waits])));
    }
  };

  const make = () => {
    const kind = one(['stock_out', 'stock_out', 'stock_out', 'stock_in', 'transfer_send', 'transfer_receive', 'count', 'count', 'count']);
    const isLive = chance(0.3);
    if (kind === 'transfer_receive') {
      const [t] = road.splice(upTo(road.length), 1);
      return t && { kind, s: t.s, by: staff[t.s.site], isLive: isLive || t.isLive, at: clock,
        data: { transfer_id: t.id, items: [{ product_id: t.s.p, quantity: chance(0.8) ? t.pieces : 1 + upTo(t.pieces) }] } };
    }
    const s = one(all);
    const rec = (data, item) => ({ kind, s, by: chance(0.15) ? 'admin' : staff[s.site], isLive, at: clock, data: { ...data, items: [{ product_id: s.p, ...item }] } });
    if (kind === 'stock_in') return rec({ separate_delivery: { reason: 'x' } }, { quantity: 1 + upTo(25), ...(s.lots && { lot: one(['NEW', 'NEWER']), expiry: GOOD }) });
    if (kind === 'transfer_send') return rec({ to_location_id: other[s.site] }, { quantity: 1 + upTo(12) });
    // Mostly nearly right, sometimes far off.
    if (kind === 'count') return rec({}, { counted: Math.max(0, s.play() + (chance(0.7) ? upTo(9) - 4 : upTo(41) - 20)), as_used: chance(0.3) });
    return rec({ reason: chance(0.25) ? 'damaged' : 'used', note: 'x' }, { quantity: 1 + upTo(chance(0.1) ? 90 : 10) });
  };

  for (let n = 0; n < steps; n += 1) {
    clock += 2;
    const roll = upTo(10);
    if (roll === 0) await decide(one(all));
    else if (roll === 2) await decide(one(all.filter((s) => s.waiting())) ?? one(all));
    else if (roll === 1) await undo(one(all));
    else {
      const rec = make();
      if (rec) queue.push({ rec, due: rec.isLive || chance(0.5) ? n : n + upTo(25) });
    }
    const due = queue.filter((q) => q.due <= n || n === steps - 1);
    queue = queue.filter((q) => !due.includes(q));
    for (const { rec } of due) await save(rec);
    await same();
  }
  return done;
}

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`a random day, seed ${seed}`, async (ctx) => {
    const done = await run(seed, 200);
    ctx.diagnostic(JSON.stringify(done));
    for (const what of ['matched', 'corrected', 'waiting', 'approve count_difference', 'stock_out', 'stock_in', 'transfer_send', 'transfer_receive']) assert.ok(done[what], what);
  });
}

test('a random day of lots, online: what leaves is what expires first, what is found has no date', async () => {
  const { upTo, chance, one } = dice(7);
  const p = await k.product({ L1: [9, SOON], L2: [40, GOOD], L3: [15, LATER] });
  let lots = [['L1', 9, SOON], ['L2', 40, GOOD], ['L3', 15, LATER]]; // in the order in which they leave
  const pieces = () => lots.reduce((sum, [, n]) => sum + n, 0);
  const take = (n) => { for (const lot of lots) { const some = Math.min(lot[1], n); lot[1] -= some; n -= some; } };
  const add = (name, n, expiry) => {
    const lot = lots.find((l) => l[0] === name);
    if (lot) lot[1] += n;
    else lots = [...lots, [name, n, expiry]].sort((a, b) => (a[2] ?? '9999').localeCompare(b[2] ?? '9999'));
  };
  for (let n = 0; n < 150; n += 1) {
    const what = one(['stock_out', 'stock_in', 'send', 'count', 'count']);
    if (what === 'count') {
      const counted = Math.max(0, pieces() + upTo(15) - 7);
      const off = counted - pieces();
      const r = await k.count([[p, counted, { as_used: chance(0.3) }]], { by: 'admin' });
      assert.equal(r.record.items[0].difference, off);
      if (off < 0) take(-off);
      if (off > 0) add('No date', off, null);
    } else if (what === 'stock_in') {
      const [name, expiry] = one([['N1', SOON], ['N2', GOOD], ['L3', LATER]]);
      const some = 1 + upTo(12);
      k.saved(await k.move('stock_in', [[p, some, { lot: name, expiry }]]));
      add(name, some, expiry);
    } else {
      const some = Math.min(1 + upTo(12), pieces());
      if (!some) continue;
      if (what === 'send') k.saved(await k.send([[p, some]]));
      else k.saved(await k.move('stock_out', [[p, some]], { reason: 'used' }));
      take(some);
    }
    assert.deepEqual(await k.lots(p, k.ids.storeA), lots.filter((l) => l[1]).map(([name, some, expiry]) => `${some} ${name} ${expiry}`), `${n} ${what}`);
    await k.right(p, pieces());
  }
});
