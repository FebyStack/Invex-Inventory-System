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
const isNear = (counted, end) => isSmall({ difference: counted - end, expected: end });
/** What a count should have found: the stock, or the stock without what waits to be written off; between the two only when it is close to one. */
const expectedOf = (counted, stock, reported) => {
  const low = Math.max(0, stock - reported);
  if (counted >= stock) return stock;
  if (counted <= low) return low;
  if (isNear(counted, low) || isNear(counted, stock)) return counted;
  return stock - counted < counted - low ? stock : low;
};

/** `difference` is not more than what was approved, nor the other way. */
const within = (difference, approved = 0) => difference * approved > 0 && Math.abs(difference) <= Math.abs(approved);

/** One product at one site. `at` orders what happened: late records by the time they were made, live ones after all of those. */
class Shelf {
  constructor(start) { this.start = start; this.events = []; this.parcels = []; this.trips = []; this.shut = []; this.asked = 0; this.closed = 0; this.kept = 0; }

  /** The transfers that had pieces to come here, or back here, at that moment. */
  open(at) { return this.parcels.filter((x) => x.since <= at && !(x.until <= at)).map((x) => x.id); }

  /**
   * Plays everything again and returns how many there are. A count that stands makes it what was counted. One that finds more than expected, for a
   * transfer or a number that nobody has seen with it, waits; when a later count stands, only that one matters.
   */
  play() {
    let stock = this.start;
    this.events.sort((a, b) => a.at - b.at);
    for (const e of [...this.events]) {
      if (e.type === 'move') stock += e.pieces;
      if (e.type !== 'count') continue;
      e.expected = expectedOf(e.counted, stock, this.reported(e.at) + e.gone);
      e.difference = e.counted - e.expected;
      // An approval is for as many pieces as were approved: one that goes beyond that is not theirs.
      if (!within(e.difference, e.approved)) e.approved = 0;
      if (e.waits && !e.difference) e.waits = false;
      const open = e.difference > 0 ? this.open(e.at) : [];
      const isNew = e.was && (e.was.difference !== e.difference || open.some((id) => !e.was.open.includes(id)));
      if (!e.waits && isNew && open.some((id) => !(e.approved && e.known.includes(id))) && this.left(e, stock) < 0) this.kept += 1;
      else if (!e.waits && isNew && open.some((id) => !(e.approved && e.known.includes(id)))) {
        if (this.events.some((x) => x.type === 'count' && x.at > e.at)) { this.close(e); this.closed += 1; continue; }
        const other = this.waiting();
        if (other) this.close(other);
        Object.assign(e, { waits: true, approved: 0 });
        this.asked += 1;
      }
      e.was = { difference: e.difference, open: this.open(e.at) };
      if (!e.waits) stock += e.difference;
    }
    return stock;
  }

  /** How many there are now without what `e` changed: there were `stock` before it. */
  left(e, stock) {
    return this.events.slice(this.events.indexOf(e) + 1).reduce((sum, x) => sum + (x.type === 'move' ? x.pieces : x.type === 'count' && !x.waits ? x.was.difference : 0), stock);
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

  /**
   * Is the difference of `e` small, with those of the other counts that Invex got (`got`) since an admin saw one (`seen`: made or approved it)?
   * All of a random day is within 7 days.
   */
  small(e) {
    const others = this.events.filter((x) => x.type === 'count' && !x.waits && x !== e);
    const since = Math.max(0, ...others.map((x) => x.seen ?? 0));
    const net = others.filter((x) => !x.seen && x.got > since).reduce((sum, x) => sum + x.difference, 0);
    e.week = net * e.difference > 0 ? net + e.difference : e.difference;
    return isSmall({ ...e, difference: e.week });
  }

  waiting() { return this.events.find((e) => e.type === 'count' && e.waits); }

  /** It changed nothing, and no later count goes by it. */
  close(count) { this.drop(count); this.shut.push(Object.assign(count, { waits: true })); }

  /**
   * Pieces of a transfer that was sent at `trip.at` came here, or into the other site, at `step.at`. If the last count before that was made after it
   * was sent, the product is counted again, but not where a count that waits, or was closed, found just as many more.
   */
  again(trip, step) {
    const last = [...this.events, ...this.shut].filter((e) => e.type === 'count' && e.at > trip.at && e.at <= step.at).sort((a, b) => a.at - b.at).at(-1);
    if (last && !(last.waits && step.s === this && last.difference === step.pieces)) this.recount = Math.max(this.recount ?? 0, step.at);
  }

  /** Is it to be counted again? */
  isOpen() { return this.recount !== undefined && !this.events.some((e) => e.type === 'count' && (e.waits || e.at > this.recount)); }

  drop(event) { this.events.splice(this.events.indexOf(event), 1); }

  /** Reports that never left after all: refused or taken back. A count that stands goes on without them until it is looked at. */
  withdraw(reports, by) {
    for (const e of this.events) {
      if (e.type === 'count' && !e.waits) for (const r of reports) if (r.at <= e.at && !(r.decided <= e.at)) e.gone += r.pieces;
    }
    reports.forEach((r) => this.drop(r));
    this.settle(by);
  }

  /**
   * The last count says how many there are now, unless one waits: if it left out what is still there, that is a difference like any other. It
   * waits when it is large and nobody who may decide has seen it (`by`, who does this now, or who approved as many), or when there are not
   * that many.
   */
  settle(by) {
    this.play();
    const last = this.events.findLast((e) => e.type === 'count');
    if (this.waiting() || !last?.gone) return;
    const { difference, approved } = last;
    last.gone = 0;
    const stock = this.play();
    const seen = within(last.difference, approved) || (by === 'admin' && last.by === 'admin');
    if (last.difference !== difference && ((!this.small(last) && !seen) || stock < 0)) last.waits = true;
  }
}

async function run(seed, steps) {
  const { upTo, chance, one } = dice(seed);
  const { storeA, storeB } = k.ids;
  const staff = { [storeA]: 'a', [storeB]: 'b' };
  const other = { [storeA]: storeB, [storeB]: storeA };
  const shelves = new Map();
  // Late records were made two seconds apart, the last one five minutes before this started, however long it takes.
  const first = Date.now() - (steps * 2 + 300) * 1000;
  for (const [start, lots] of [[60], [25], [0], [50, { L1: [30, GOOD], L2: [20, LATER] }], [64, { L1: [9, SOON], L2: [40, GOOD], L3: [15, LATER] }], [50, { L1: [50, GOOD] }]]) {
    // The first pieces are a delivery, so that all there is came in some way.
    const p = await k.product(lots ? {} : 0);
    const came = Object.entries(lots ?? { none: [start] }).filter(([, [pieces]]) => pieces);
    if (came.length) k.saved(await k.move('stock_in', came.map(([lot, [pieces, expiry]]) => [p, pieces, expiry && { lot, expiry }]), { live: false, made_at: new Date(first - 60_000).toISOString() }));
    if (lots) await k.boxes(p, 9, 'L1');
    await k.rows('INSERT INTO invex.product_stock (product_id, location_id, quantity) VALUES ($1, $2, 0)', [p, storeB]);
    shelves.set(`${p}:${storeA}`, Object.assign(new Shelf(start), { p, site: storeA, lots }));
    shelves.set(`${p}:${storeB}`, Object.assign(new Shelf(0), { p, site: storeB, lots }));
  }
  const all = [...shelves.values()];
  let clock = 0;
  let live = 1e6;
  let order = 0; // in which Invex gets the counts and the approvals
  let queue = []; // made, and still on the device
  const road = []; // sent, and not received
  const short = []; // received, but not all of it
  const done = {};
  const seen = (what) => { done[what] = (done[what] ?? 0) + 1; };

  /** Pieces of transfer `id` came into the stock of `s`, one of its sites. */
  const came = (id, s, pieces, at) => {
    const trip = s.trips.find((t) => t.id === id);
    trip.steps.push({ s, pieces, at });
    for (const x of trip.shelves) x.again(trip, trip.steps.at(-1));
  };
  /** A count that comes after such a step, and was made before it. */
  const late = (s, count) => { for (const trip of s.trips) for (const step of trip.steps) if (count.at > trip.at && count.at < step.at) s.again(trip, step); };

  const save = async ({ kind, by, s, data, isLive, at: made }) => {
    const at = isLive ? (live += 1) : made;
    const [item] = data.items;
    const [stock, free, reported, waits] = [s.play(), s.free(at), s.reported(), s.waiting()];
    const r = await k.sync(kind, data, { by, site: s.site, live: isLive, ...(!isLive && { made_at: new Date(first + made * 1000).toISOString() }) });
    s.settle(by);
    const what = `${kind} ${JSON.stringify(data)} at ${at} by ${by}, had ${stock} (free ${free}, reported ${reported}) → ${JSON.stringify(r)}`;
    const [got] = r.record?.items ?? [];
    if (kind === 'count' && waits) {
      assert.equal(r.code, 'COUNT_WAITING', what);
      return seen('a second count waits');
    }
    if (r.code === 'TRANSFER_ON_WAY') {
      const e = { type: 'count', at, counted: item.counted, waits: true, gone: 0 };
      s.events.push(e);
      s.play();
      s.drop(e);
      assert.ok(isLive && by === 'admin' && item.of_transfer === undefined && e.difference > 0 && s.open(at).length, what);
      return seen('asked first');
    }
    if (!got) {
      assert.ok(isLive && r.code === 'NOT_ENOUGH' && item.quantity > stock - reported, what);
      return seen('not enough');
    }
    if (kind === 'count') {
      const e = { type: 'count', at, counted: item.counted, id: got.count_id, waits: true, gone: 0, by, got: (order += 1), ...(by === 'admin' && { seen: order }) };
      s.events.push(e);
      s.play();
      const small = s.small(e);
      const open = e.difference > 0 ? s.open(at) : [];
      if (open.length && by === 'admin' && item.of_transfer) {
        assert.equal(got.status, 'closed', what);
        s.close(e);
        late(s, e);
        return seen('closed by who counted');
      }
      e.waits &&= !(free + e.difference >= 0 && (small || by === 'admin') && (!open.length || (by === 'admin' && item.of_transfer === false)));
      if (open.length) seen(`more while a transfer is open: ${got.status}`);
      late(s, e);
      if (got.expected === null) {
        assert.ok(s.isOpen() && by !== 'admin', what);
        Object.assign(got, (await k.counts(s.p, s.site)).find((c) => c.id === got.count_id));
      }
      assert.deepEqual([got.expected, got.difference, got.status], [e.expected, e.difference, e.waits ? 'waiting' : e.difference ? 'corrected' : 'matched'], what);
      if (e.waits) assert.equal((await k.reviews(r)).find((review) => review.kind === 'count_difference').details.week ?? e.difference, e.week, what);
      return seen(got.status);
    }
    // Of a product that is to be counted again staff hear only that it was too many.
    if (got.too_many) got.short = (await k.reviews(r)).find((review) => review.kind === 'short').quantity;
    const pieces = item.quantity - (got.short ?? 0);
    if (kind === 'stock_in' || kind === 'transfer_receive') s.events.push({ type: 'move', at, pieces, kind, id: r.record.id });
    if (kind === 'transfer_receive') {
      const from = shelves.get(`${s.p}:${other[s.site]}`);
      s.parcels.find((x) => x.id === r.record.id).until = at;
      if (pieces) came(r.record.id, s, pieces, at);
      const missing = data.sent - pieces;
      if (missing) {
        for (const x of [s, from]) { x.parcels.push({ id: r.record.id, since: at }); x.play(); }
        short.push({ id: r.record.id, s, from, missing });
      }
    }
    if (['stock_in', 'transfer_receive'].includes(kind)) { /* that is all */ }
    else {
      // All that was asked for, or all there is: pieces that wait to be written off may be left out.
      assert.ok(pieces <= free && (!got.short || free - pieces <= reported), what);
      if (got.short) seen('short');
      if (data.reason === 'damaged' && by !== 'admin') {
        // One review for each lot.
        const parts = (await k.reviews(r)).filter((review) => review.kind === 'write_off');
        assert.equal(parts.reduce((sum, review) => sum + review.quantity, 0), pieces, what);
        for (const review of parts) s.events.push({ type: 'report', at, pieces: review.quantity, review: review.id, kind: 'write_off', id: r.id, maker: by });
        return seen('reported');
      }
      s.events.push({ type: 'move', at, pieces: -pieces, kind, id: r.record.id });
      if (kind === 'transfer_send' && pieces) {
        const to = shelves.get(`${s.p}:${other[s.site]}`);
        road.push({ id: r.record.id, s: to, pieces, isLive });
        to.parcels.push({ id: r.record.id, since: at });
        const trip = { id: r.record.id, at, shelves: [s, to], steps: [] };
        trip.shelves.forEach((x) => x.trips.push(trip));
        to.play();
      }
    }
    return seen(kind);
  };

  const decide = async (s, approve = chance(0.65)) => {
    const review = one(await k.rows(`SELECT id, kind, quantity FROM invex.stock_reviews
      WHERE product_id = $1 AND location_id = $2 AND status = 'waiting' AND kind IN ('count_difference', 'write_off') ORDER BY id`, [s.p, s.site]));
    if (!review) return false;
    const e = review.kind === 'write_off' ? s.events.find((x) => x.review === review.id) : s.waiting();
    const left = review.kind === 'write_off' ? s.play() - e.pieces : s.free(e.at) + e.difference;
    const by = one(['admin', 'admin2']);
    const again = e.type === 'count' && (await k.rows(`SELECT details -> 'was' ->> 'approved' AS yes FROM invex.stock_reviews WHERE id = $1`, [review.id]))[0].yes;
    const known = e.type === 'count' && e.difference > 0 ? s.open(e.at) : [];
    const ofTransfer = known.length > 0 && !approve && chance(0.7);
    const r = await k.decide(review.id, { action: ofTransfer ? 'transfer' : approve ? 'approve' : 'refuse', note: 'x' }, by);
    // Pieces of a write-off are of one lot: that one can have fewer than the product.
    if (r.status === 409 && approve && (left < 0 || (s.lots && review.kind === 'write_off'))) {
      seen('approve refused');
      return true;
    }
    assert.equal(r.status, 200, `${approve ? 'approve' : 'refuse'} ${JSON.stringify(review)}, leaves ${left} → ${r.text}`);
    if (e.type === 'count') {
      if (approve) Object.assign(e, { waits: false, approved: e.difference, approver: by, seen: (order += 1), known }); else if (ofTransfer) s.close(e); else s.drop(e);
      if (ofTransfer) seen('pieces of a transfer');
    } else if (approve) {
      e.decided = (live += 1);
      e.left = { type: 'move', at: e.decided, pieces: -e.pieces, kind: 'written off' };
      s.events.push(e.left);
    } else {
      s.withdraw([e], by);
      if (r.body.result.counts.length) seen(`refuse write_off after a count: ${r.body.result.counts.at(-1).status}`);
    }
    s.settle(by);
    seen(`${approve ? 'approve' : 'refuse'} ${review.kind}${again ? ' again' : ''}`);
    return true;
  };

  /** An admin says what became of missing pieces. */
  const resolve = async () => {
    const [t] = short.splice(upTo(short.length), 1);
    if (!t) return;
    const outcome = one(['found', 'returned', 'lost']);
    const r = await k.step('admin', t.id, 'resolve', { items: [{ product_id: t.s.p, outcome }] });
    assert.equal(r.status, 200, r.text);
    const at = (live += 1);
    for (const x of [t.s, t.from]) x.parcels.findLast((y) => y.id === t.id).until = at;
    if (outcome !== 'lost') came(t.id, outcome === 'found' ? t.s : t.from, t.missing, at);
    if (outcome !== 'lost') (outcome === 'found' ? t.s : t.from).events.push({ type: 'move', at, pieces: t.missing, kind: outcome });
    seen(outcome);
  };

  const undo = async (s) => {
    s.play();
    const e = one(s.events.filter((x) => (x.type === 'count' && x.difference) || ['stock_out', 'stock_in', 'write_off'].includes(x.kind) && x.id));
    if (!e) return;
    const [c] = e.type === 'count' ? await k.rows('SELECT order_id, adjustment_id FROM invex.counts WHERE id = $1', [e.id]) : [];
    const ref = !c ? e : e.waits ? { kind: 'count', id: e.id } : c.order_id ? { kind: 'stock_out', id: c.order_id } : { kind: 'correction', id: c.adjustment_id };
    // Who reported it can take it back for five minutes, until an admin approved a part of it.
    const own = e.type === 'report' && e.maker && e.at >= 1e6 && !s.events.some((x) => x.type === 'report' && x.id === e.id && x.left);
    const by = own ? e.maker : one(['admin', 'admin2']);
    const r = await k.undo(by, ref, 'x');
    if (r.status === 200 && e.type === 'report') {
      // All lots of that record that were not refused, with what was approved of them.
      const reports = s.events.filter((x) => x.type === 'report' && x.id === e.id);
      reports.forEach((x) => x.left && s.drop(x.left));
      s.withdraw(reports, by);
      if (r.body.data.counts.length) seen(`undo write_off after a count: ${r.body.data.counts.at(-1).status}`);
    } else if (r.status === 200) s.drop(e);
    else assert.ok(r.status === 409 && (e.kind === 'stock_in' || (e.difference > 0 && !e.waits)), `undo ${JSON.stringify(e)} → ${r.text}`); // those pieces are used
    s.settle(by);
    seen(`undo ${e.kind ?? (e.waits ? 'count that waits' : 'count')}${r.status === 200 ? '' : ' refused'}`);
  };

  /** Pieces of an import come in like any others, while records from before it are still on their way. */
  const bring = async (s) => {
    const [row] = await k.rows('SELECT name, category_id FROM invex.products WHERE id = $1', [s.p]);
    const pieces = 1 + upTo(25);
    const send = () => k.t.call(k.token.admin, 'POST', '/import/products/commit', { rows: [{ ...row, unit_price: 1, initial_quantity: pieces, location_id: s.site, ...(s.lots && { expiry_date: GOOD }) }] });
    let r = await send();
    while (r.status === 429) { await new Promise((again) => { setTimeout(again, r.body.retry_after_seconds * 1000); }); r = await send(); } // more than a person imports in a minute
    assert.equal(r.status, 201, r.text);
    s.events.push({ type: 'move', at: (live += 1), pieces, kind: 'stock_in', id: r.body.records[0].id });
    seen('import');
  };

  /** Everything there is came in some way: the history of the product says the same as the stock. */
  const moved = async (s, since = '-infinity') => (await k.rows(`SELECT COALESCE(sum(quantity_change), 0)::int AS n FROM invex.stock_movements
    WHERE product_id = $1 AND location_id = $2 AND movement_date::timestamptz > $3::timestamptz`, [s.p, s.site, since]))[0].n;

  const same = async () => {
    for (const s of all) {
      const stock = s.play();
      assert.ok(stock >= 0);
      await k.right(s.p, stock, s.site);
      assert.equal(await moved(s), stock, 'the movements add up to the stock');
      const inOrder = (list) => list.sort((a, b) => a[0] - b[0]);
      const saved = (await k.counts(s.p, s.site)).filter((c) => !['refused', 'closed', 'undone'].includes(c.status));
      assert.deepEqual(inOrder(saved.map((c) => [c.id, c.expected, c.difference, c.status === 'waiting'])),
        inOrder(s.events.filter((e) => e.type === 'count').map((e) => [e.id, e.expected, e.difference, e.waits])));
      // In whose name each correction is, and that every count that waits, and no other, waits once.
      const books = await k.rows(`SELECT c.id, COALESCE(o.user_id, a.user_id) AS user_id FROM invex.counts c LEFT JOIN invex.orders o ON o.id = c.order_id
        LEFT JOIN invex.stock_adjustments a ON a.id = c.adjustment_id WHERE c.product_id = $1 AND c.location_id = $2 AND c.status IN ('corrected', 'approved')`, [s.p, s.site]);
      assert.deepEqual(inOrder(books.map((c) => [c.id, c.user_id])),
        inOrder(s.events.filter((e) => e.type === 'count' && !e.waits && e.difference).map((e) => [e.id, k.people[e.approved ? e.approver : e.by]])));
      const todo = await k.rows('SELECT 1 FROM invex.open_counts WHERE product_id = $1 AND location_id = $2', [s.p, s.site]);
      assert.equal(todo.length > 0, s.isOpen(), 'to be counted again');
      if (todo.length) seen('to be counted again');
      const open = (await k.waiting(s.p, 'count_difference')).filter((r) => saved.some((c) => c.id === r.details.count_id));
      assert.deepEqual(open.map((r) => [r.details.count_id, r.details.difference]), s.events.filter((e) => e.type === 'count' && e.waits).map((e) => [e.id, e.difference]));
    }
  };

  const make = () => {
    const kind = one(['stock_out', 'stock_out', 'stock_out', 'stock_in', 'transfer_send', 'transfer_receive', 'count', 'count', 'count']);
    const isLive = chance(0.3);
    if (kind === 'transfer_receive') {
      const [t] = road.splice(upTo(road.length), 1);
      return t && { kind, s: t.s, by: staff[t.s.site], isLive: isLive || t.isLive, at: clock,
        data: { transfer_id: t.id, sent: t.pieces, items: [{ product_id: t.s.p, quantity: chance(0.7) ? t.pieces : 1 + upTo(t.pieces) }] } };
    }
    const s = one(all);
    const rec = (data, item, by = chance(0.15) ? 'admin' : staff[s.site]) => ({ kind, s, by, isLive, at: clock, data: { ...data, items: [{ product_id: s.p, ...item }] } });
    if (kind === 'stock_in') return rec({ separate_delivery: { reason: 'x' } }, { quantity: 1 + upTo(25), ...(s.lots && { lot: one(['NEW', 'NEWER']), expiry: GOOD }) });
    if (kind === 'transfer_send') return rec({ to_location_id: other[s.site] }, { quantity: 1 + upTo(12) });
    // Mostly nearly right, sometimes far off; what waits to be written off is there, or gone, or partly.
    if (kind === 'count') {
      const gone = one([0, s.reported(), upTo(s.reported() + 1)]);
      return rec({}, { counted: Math.max(0, s.play() - gone + (chance(0.7) ? upTo(9) - 4 : upTo(41) - 20)), as_used: chance(0.3), of_transfer: one([true, false, undefined]) });
    }
    return rec({ reason: chance(0.25) ? 'damaged' : 'used', note: 'x' }, { quantity: 1 + upTo(chance(0.1) ? 90 : 10) });
  };

  for (let n = 0; n < steps; n += 1) {
    clock += 2;
    const roll = upTo(10);
    if (roll === 0) await decide(one(all));
    else if (roll === 2) await decide(one(all.filter((s) => s.waiting())) ?? one(all));
    else if (roll === 1) await undo(one(all));
    else if (roll === 3 && chance(0.4)) await bring(one(all));
    else if (roll === 4 && chance(0.5)) await resolve();
    else {
      const rec = make();
      if (rec) queue.push({ rec, due: rec.isLive || chance(0.5) ? n : n + upTo(25) });
    }
    const due = queue.filter((q) => q.due <= n || n === steps - 1);
    queue = queue.filter((q) => !due.includes(q));
    for (const { rec } of due) await save(rec);
    await same();
  }
  // Then admins decide all that waits, and what was counted last, with what moved since, is what there is. The pieces that waited to be
  // written off then, and were, were all on the shelf when it was counted, or all gone; a few more or less is a small difference.
  for (const s of all) {
    for (let n = 0; await decide(s); n += 1) assert.ok(n < 500);
    await same();
    const [last] = await k.rows(`SELECT counted, stock, made_at::text FROM invex.counts WHERE product_id = $1 AND location_id = $2 AND status NOT IN ('refused', 'closed', 'undone')
      ORDER BY made_at DESC, id DESC LIMIT 1`, [s.p, s.site]);
    if (!last) continue;
    const [{ n: written }] = await k.rows(`SELECT COALESCE(sum(r.quantity), 0)::int AS n FROM invex.stock_reviews r JOIN invex.stock_adjustments a ON a.id = r.adjustment_id
      WHERE r.product_id = $1 AND r.location_id = $2 AND r.status = 'approved' AND r.made_at <= $3 AND a.adjustment_date::timestamptz > $3`, [s.p, s.site, last.made_at]);
    const over = await k.stock(s.p, s.site) - last.counted - await moved(s, last.made_at);
    assert.ok(over === 0 || over === written || (over > 0 && over < written && (isNear(last.counted, last.stock) || isNear(last.counted, last.stock - written))),
      `the last count and what moved since: ${over} too many, ${written} were written off since`);
    if (written) seen('written off after the last count');
  }
  done.asked = all.reduce((sum, s) => sum + s.asked, 0);
  done.kept = all.reduce((sum, s) => sum + s.kept, 0);
  done.closed = all.reduce((sum, s) => sum + s.closed, 0);
  return done;
}

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`a random day, seed ${seed}`, async (ctx) => {
    const done = await run(seed, 200);
    ctx.diagnostic(JSON.stringify(done));
    for (const what of ['matched', 'corrected', 'waiting', 'approve count_difference', 'stock_out', 'stock_in', 'import', 'transfer_send', 'transfer_receive']) assert.ok(done[what], what);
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
