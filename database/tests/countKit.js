// What the count tests share, on top of transferKit.
const assert = require('node:assert/strict');
const { kit, PIN, TODAY, GOOD, LATER, addDays } = require('./transferKit');

const OLD = addDays(TODAY, -3); // an expired lot
const SOON = addDays(TODAY, 20);
const MINUTE = 60_000;
const ago = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();

async function countKit() {
  const k = await kit();
  const { rows, ids } = k;
  const { storeA } = ids;
  /** count([[product, 18, { as_used }]], { by, site, on, live, made_at }) */
  const count = (items, { by = 'a', site = storeA, ...more } = {}) =>
    k.sync('count', { items: items.map(([product_id, counted, extra]) => ({ product_id, counted, ...extra })) }, { by, site, ...more });
  const move = (kind, items, { by = 'a', site = storeA, reason, note, ...more } = {}) =>
    k.sync(kind, { reason, note, items: items.map(([product_id, quantity, extra]) => ({ product_id, quantity, ...extra })) }, { by, site, ...more });
  /** The answer of a count of one product, in short: 'corrected 18 of 20'. */
  const short = (r) => { const [i] = r.record?.items ?? [{}]; return r.record ? `${i.status} ${i.counted} of ${i.expected}` : `${r.status} ${r.code}`; };
  const counts = (product, site = storeA) => rows(
    'SELECT id, counted, stock, reported, expected, difference, status, order_id, adjustment_id, review_id FROM invex.counts WHERE product_id = $1 AND location_id = $2 ORDER BY made_at, id', [product, site]);
  const waiting = (product, kind) => rows(`SELECT id, kind, quantity, details, submission_id FROM invex.stock_reviews WHERE product_id = $1 AND status = 'waiting' AND ($2::text IS NULL OR kind = $2) ORDER BY id`, [product, kind]);
  const undo = (who, { kind, id }, reason) => k.t.call(k.token[who], 'POST', `/records/${kind}/${id}/undo`, { reason });
  /** The stock is this, the lots say the same, and no box has more than its lot. */
  const right = async (product, pieces, site = storeA) => {
    assert.equal(await k.stock(product, site), pieces);
    assert.deepEqual(await rows('SELECT * FROM invex.vw_batch_drift WHERE product_id = $1', [product]), []);
    assert.deepEqual(await rows(`SELECT l.id FROM invex.box_labels l LEFT JOIN invex.product_batches b ON b.id = l.batch_id JOIN invex.product_stock s ON s.product_id = l.product_id AND s.location_id = l.location_id
       WHERE l.status = 'in_stock' AND l.product_id = $1 AND l.pieces_left > COALESCE(b.quantity, s.quantity)`, [product]), [], 'a box never holds more than its lot');
  };
  /** Boxes with a label that are in stock already: their labels. */
  const boxes = async (product_id, pieces, lot, n = 1, site = storeA) => {
    const batch_id = lot && (await rows('SELECT id FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND batch_no = $3', [product_id, site, lot]))[0].id;
    const r = await k.t.call(k.token.admin, 'POST', '/labels', { product_id, count: n, pieces, in_stock: { location_id: site, batch_id } });
    assert.equal(r.status, 201, r.text);
    return r.body.data;
  };
  const left = async (label) => (await rows('SELECT status, pieces_left FROM invex.box_labels WHERE id = $1', [label.id])).map((b) => `${b.status} ${b.pieces_left}`)[0];
  const lots = (product, site = storeA) => k.lots(product, site);
  return { ...k, count, move, short, counts, waiting, undo, right, boxes, left, lots };
}

module.exports = { countKit, PIN, TODAY, GOOD, LATER, OLD, SOON, ago, addDays };
