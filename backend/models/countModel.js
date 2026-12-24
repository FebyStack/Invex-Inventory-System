const { query } = require('../src/config/db');
const stockModel = require('../src/models/stockModel');
const { withTransaction } = require('../src/utils/transaction');
const { everySite, rolesWith } = require('../src/utils/capabilities');
const photoModel = require('./productPhotoModel');

// Counts (migration 026) and what each site counts on a day.
const TODAY = `(now() AT TIME ZONE 'Asia/Manila')::date`;
const name = (table) => `COALESCE(NULLIF(${table}.full_name, ''), ${table}.username)`;

// ---------------------------------------------------------------- today's

/**
 * Chooses what a site counts today, the first time anybody asks: what moved most in the last 30 days and was not counted for the longest
 * time, of what the site has or had. Everybody who asks at the same moment gets the same list.
 */
const choose = async (locationId) => { if (!await isChosen({ query }, locationId)) await withTransaction((client) => chooseIn(client, locationId)); };
const isChosen = async (db, locationId) => (await db.query(`SELECT 1 FROM invex.count_tasks WHERE location_id = $1 AND day = ${TODAY} LIMIT 1`, [locationId])).rowCount > 0;
async function chooseIn(client, locationId) {
  const { rows: [site] } = await client.query('SELECT daily_counts FROM invex.locations WHERE id = $1 AND NOT is_deleted FOR NO KEY UPDATE', [locationId]);
  if (!site?.daily_counts || await isChosen(client, locationId)) return;
  await client.query(
    `INSERT INTO invex.count_tasks (location_id, day, product_id)
     SELECT $1, ${TODAY}, p.id
       FROM invex.active_products p
       JOIN invex.product_stock s ON s.product_id = p.id AND s.location_id = $1
       LEFT JOIN (SELECT product_id, sum(abs(quantity_change)) FILTER (WHERE movement_date::timestamptz > now() - INTERVAL '30 days') AS pieces
                    FROM invex.stock_movements WHERE location_id = $1 GROUP BY 1) moved ON moved.product_id = p.id
       LEFT JOIN (SELECT product_id, max(made_at) AS at, bool_or(status = 'waiting') AS waits FROM invex.counts
                   WHERE location_id = $1 AND status NOT IN ('refused', 'undone') GROUP BY 1) counted ON counted.product_id = p.id
      WHERE (s.quantity > 0 OR moved.product_id IS NOT NULL) AND counted.waits IS NOT TRUE
        AND (counted.at AT TIME ZONE 'Asia/Manila')::date IS DISTINCT FROM ${TODAY}
      ORDER BY (1 + ln(1 + COALESCE(moved.pieces, 0))) * LEAST(365, COALESCE(extract(epoch FROM now() - counted.at) / 86400, 365)) DESC, p.id
      LIMIT $2`, [locationId, site.daily_counts]);
}

/**
 * These sites have to count a product, because something at `at` says that their stock can be wrong: also when they counted it before
 * that. It is on their list until a count made after it stands (open_counts). One that waits for an admin holds it back meanwhile.
 */
async function ask(client, { product_id, location_ids, at }) {
  const sites = [...location_ids].sort((a, b) => a - b);
  for (const id of sites) await chooseIn(client, id);
  await client.query(
    `INSERT INTO invex.count_tasks (location_id, day, product_id, asked_at, count_id)
     SELECT l.id, ${TODAY}, $1, $3::timestamptz, (SELECT c.id FROM invex.counts c WHERE c.product_id = $1 AND c.location_id = l.id AND c.status NOT IN ('refused', 'closed', 'undone')
                                    AND (c.made_at > $3 OR c.status = 'waiting') ORDER BY c.made_at DESC, c.id DESC LIMIT 1)
       FROM unnest($2::int[]) l(id)
     ON CONFLICT (location_id, day, product_id) DO UPDATE SET count_id = EXCLUDED.count_id, asked_at = GREATEST(count_tasks.asked_at, EXCLUDED.asked_at)`, [product_id, sites, at]);
}

/**
 * Pieces of transfer `t` came into the stock of `site`, one of its two, at `at` (`parts`: [{ product_id, pieces }]). Where the last count
 * before that was made after it was sent, that count may have found or missed them, so these of its `sites` count the product again.
 * Not where it found just as many more: the count waits for an admin, or was closed, and is right with them.
 */
async function askAgain(client, t, { site, parts, at, sites = [t.from_location_id, t.to_location_id] }) {
  const { rows } = await client.query(
    `SELECT p.product_id, l.id AS location_id FROM jsonb_to_recordset($1::jsonb) AS p(product_id int, pieces int) CROSS JOIN unnest($2::int[]) l(id)
      CROSS JOIN LATERAL (SELECT c.status, c.difference FROM invex.counts c WHERE c.product_id = p.product_id AND c.location_id = l.id AND c.status NOT IN ('refused', 'undone')
                             AND c.made_at > $3 AND c.made_at <= $4 ORDER BY c.made_at DESC, c.id DESC LIMIT 1) c
      WHERE NOT (c.status IN ('waiting', 'closed') AND l.id = $5 AND c.difference = p.pieces) ORDER BY 2, 1`,
    [JSON.stringify(parts), sites, t.sent_at, at, site]);
  for (const { product_id, location_id } of rows) await ask(client, { product_id, location_ids: [location_id], at });
}

// What site $1 counts today: { product_id, count_id }: all that is open there, and what was done of today's list.
const TASKS = `(SELECT product_id, NULL::int AS count_id FROM invex.open_counts WHERE location_id = $1
                UNION ALL SELECT t.product_id, t.count_id FROM invex.count_tasks t WHERE t.location_id = $1 AND t.day = ${TODAY} AND t.count_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM invex.open_counts o WHERE o.product_id = t.product_id AND o.location_id = t.location_id))`;

/** What a site counts today: { day, items }, without any number. */
async function today(locationId) {
  await choose(locationId);
  const { rows: [{ day }] } = await query(`SELECT ${TODAY}::text AS day`);
  const { rows: items } = await query(
    `SELECT p.id AS product_id, invex.fn_product_label(p.name, p.strength) AS name, p.sku, p.unit_of_measure, p.is_controlled, photo.version AS photo_version,
            c.id IS NOT NULL AS done, c.status, CASE WHEN c.id IS NOT NULL THEN COALESCE(${name('u')}, v.name) END AS counted_by, c.made_at AS counted_at
       FROM ${TASKS} t JOIN invex.active_products p ON p.id = t.product_id ${photoModel.JOIN}
       LEFT JOIN invex.counts c ON c.id = t.count_id LEFT JOIN invex.users u ON u.id = c.counted_by LEFT JOIN invex.devices v ON v.id = c.device_id
      ORDER BY p.name, p.id`, [locationId]);
  return { day, items };
}

/** The task of the day this count was made is done, unless another count did it before. */
const doTask = (client, { id, product_id, location_id, made_at }) => client.query(
  `UPDATE invex.count_tasks SET count_id = $1 WHERE product_id = $2 AND location_id = $3 AND day = ($4::timestamptz AT TIME ZONE 'Asia/Manila')::date AND (count_id IS NULL OR asked_at < $4)`,
  [id, product_id, location_id, made_at]);

/** A count that does not stand: 'refused' or 'undone'. Its product can be counted again today. */
async function drop(client, id, status) {
  await client.query('UPDATE invex.counts SET status = $2 WHERE id = $1', [id, status]);
  await client.query('UPDATE invex.count_tasks SET count_id = NULL WHERE count_id = $1', [id]);
}

/** A record (recordModel) is undone: so is the count that it was, or whose correction it was. `unseen`: by somebody who may not decide counts (takenBack). */
async function markUndone(client, { source, row_id }, unseen) {
  const column = { orders: 'order_id', stock_adjustments: 'adjustment_id', counts: 'id' }[source];
  const { rows: [count] } = column ? await client.query(`SELECT id FROM invex.counts WHERE ${column} = $1`, [row_id]) : { rows: [] };
  if (!count) return;
  await drop(client, count.id, 'undone');
  if (unseen) await client.query('UPDATE invex.counts SET taken_back_at = clock_timestamp() WHERE id = $1', [count.id]);
}

/** In SQL: a review that waits tells an admin about this row of `counts`, which was taken back. */
const isTold = (count, more = '') => `EXISTS (SELECT 1 FROM invex.stock_reviews r WHERE r.status = 'waiting' AND r.product_id = ${count}.product_id
  AND r.details -> 'twice' @> jsonb_build_array(jsonb_build_object('count_id', ${count}.id))${more})`;

/** All counts of a product at a site that staff took back and that no admin has seen yet (seen), as a review keeps them; none when reviews of later counts tell of each. */
const takenBack = async (client, productId, locationId) => (await client.query(
  `WITH back AS (SELECT * FROM invex.counts WHERE product_id = $1 AND location_id = $2 AND taken_back_at IS NOT NULL)
   SELECT c.id AS count_id, c.counted, c.expected, c.difference, c.made_at, c.taken_back_at, ${name('u')} AS counted_by, v.name AS device
     FROM back c LEFT JOIN invex.users u ON u.id = c.counted_by LEFT JOIN invex.devices v ON v.id = c.device_id
    WHERE EXISTS (SELECT 1 FROM back o WHERE NOT ${isTold('o', " AND r.details ? 'counted'")}) ORDER BY c.taken_back_at, c.id`, [productId, locationId])).rows;

/** An admin counted the product, or (`ids`) decided about a review that tells of these counts. */
const seen = (client, productId, locationId, ids = null) => client.query(
  'UPDATE invex.counts SET taken_back_at = NULL WHERE product_id = $1 AND location_id = $2 AND taken_back_at IS NOT NULL AND ($3::int[] IS NULL OR id = ANY($3))', [productId, locationId, ids]);

/** Where nobody counted again by the end of the day after a count that waited was taken back, and no admin was told: [{ product_id, location_id }]. */
const forgotten = async (client = { query }) => (await client.query(
  `SELECT DISTINCT c.product_id, c.location_id FROM invex.counts c
    WHERE c.taken_back_at IS NOT NULL AND c.order_id IS NULL AND c.adjustment_id IS NULL
      AND (c.taken_back_at AT TIME ZONE 'Asia/Manila')::date + 1 < ${TODAY} AND NOT ${isTold('c')}`)).rows;

// ---------------------------------------------------------------- who may see how many there should be

/**
 * The products whose number `user` may not know now: what their site still has to count today. A Map of id, and of SKU, to the name, for
 * rows that have only one of them. Empty for who sees every site.
 */
async function hidden(user) {
  if (everySite(user) || !user.location_id) return new Map();
  await choose(user.location_id);
  const { rows } = await query(
    `SELECT p.id, p.sku, invex.fn_product_label(p.name, p.strength) AS name FROM invex.open_counts o JOIN invex.products p ON p.id = o.product_id WHERE o.location_id = $1`, [user.location_id]);
  return new Map(rows.flatMap(({ id, sku, name }) => [[id, name], [sku, name]]));
}

/** These rows (with a product_id or a sku), with null for `fields` where the product is `closed` (see hidden). */
const blank = (rows, closed, fields) => rows.map((row) => (closed.has(row.product_id ?? row.sku) ? { ...row, ...Object.fromEntries(fields.map((field) => [field, null])) } : row));

/** The same for rows on their way to `user`. */
const hide = async (user, rows, fields) => blank(rows, await hidden(user), fields);

const keys = (names, more) => ({ ...Object.fromEntries(names.split(' ').map((key) => [key, true])), ...more });
const LOTS = keys('lot expiry');
// What people may be told of a product they still have to count today: what somebody said or did, never how many Invex had. A field that is
// not here comes as null, so a new one stays hidden until it is added.
const TOLD = {
  // of an item in the answer to a record: `quantity` is what was asked for
  item: keys('product_id name quantity too_many sent received missing extra count_id as_used status undo', { lots: LOTS }),
  refusal: keys('id status code message item product_id lot expiry label_code location_name transfers left_out duplicate each twice'),
  review: keys(`id kind status location_id location_name product_id product_name sku unit_of_measure lot expiry label_code reason note order_id reference_no transfer_id transfer_status
    adjustment_id submission_id user_id made_by device_id device made_at created_at decided_by decided_by_name decided_at decision_note pack_size comes_back from_location_id from_location_name`.replace(/\s+/g, ' '), {
    details: keys(`asked asked_lot saved_lot expiry saved_expiry products barcode_id code pack_size saved others count_id as_used product_name label_code received_at location_name
      device_time made_at arrived_at picked picked_name why back`.replace(/\s+/g, ' '), { lots: LOTS }),
  }),
  // of a line in a list of records that took all there was
  line: keys('product_id product_name name sku unit_of_measure photo_version lot expiry label_code status requested outcome too_many'),
};
const only = (spec, value) => {
  if (Array.isArray(value)) return value.map((one) => only(spec, one));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, spec[key] === true ? one : spec[key] ? only(spec[key], one) : null]));
};
/** `value` (an item, refusal, review or line) as people hear it who still have to count its product. */
const told = (what, value) => only(TOLD[what], value);

/**
 * In SQL: did this record take all there was, and more was asked, of a product that its site still has to count today? What it took is then
 * how many there were. `source`: 'ORDER', 'TRANSFER', 'ADJUSTMENT' or 'WRITE_OFF'.
 */
const tookAll = (product, location, source, id) => `EXISTS (SELECT 1 FROM invex.open_shorts z WHERE z.product_id = ${product} AND z.location_id = ${location} AND z.source = ${source} AND z.id = ${id}::text)`;
/** The same for a row of stock_movements, when `param` is true. */
const movedAll = (row, param) => `(${param}::boolean AND ${tookAll(`${row}.product_id`, `${row}.location_id`, `split_part(${row}.source_type, '_', 1)`, `${row}.source_id`)})`;

/** In SQL, for sums: true unless `param` is true and the product of `row` is still to be counted at its site today. */
const known = (row, param) => `NOT (${param}::boolean AND EXISTS (SELECT 1 FROM invex.open_counts o WHERE o.product_id = ${row}.product_id AND o.location_id = ${row}.location_id))`;

// ---------------------------------------------------------------- counts

const approvalOf = (count) => `v.submission_id = ${count}.submission_id AND v.kind = 'count_difference'
  AND v.status = 'approved' AND v.details ->> 'count_id' = ${count}.id::text`;
/** In SQL: `counted_by` of this row of `counts` made it, and did not only hand it in for somebody Invex does not know. */
const theirOwn = (count) => `NOT EXISTS (SELECT 1 FROM invex.stock_reviews h WHERE h.submission_id = ${count}.submission_id AND h.kind = 'held' AND h.details ? 'made_as')`;
/** In SQL: an admin approved this row of `counts` once, or applied it when it was held, whoever has its correction in their name now. */
const decided = (count) => `EXISTS (SELECT 1 FROM invex.stock_reviews v WHERE (${approvalOf(count)})
  OR (v.submission_id = ${count}.submission_id AND v.kind = 'held' AND v.status = 'approved'
    AND v.details -> 'items' @> jsonb_build_array(jsonb_build_object('product_id', ${count}.product_id))))`;

/** Which of these counts an admin approved once: a Set of ids. */
const decidedOf = async (ids) => new Set((await query(`SELECT c.id FROM invex.counts c WHERE c.id = ANY($1::int[]) AND ${decided('c')}`, [ids])).rows.map((c) => c.id));

const insert = async (client, count) => (await client.query(
  // created_at: the caller holds the stock, so these are in the order in which the counts were saved (recent).
  `INSERT INTO invex.counts (location_id, product_id, made_at, counted, stock, reported, as_used, status, submission_id, counted_by, device_id, created_at)
   VALUES ($1, $2, $3, $4, $5, $6, $7, 'matched', $8, $9, $10, clock_timestamp()) RETURNING *`,
  [count.location_id, count.product_id, count.made_at, count.counted, count.stock, count.reported, count.as_used, count.submission_id, count.counted_by, count.device_id])).rows[0];

/** Changes some columns of a count and returns it, with what follows from them. */
const update = async (client, id, changes) => (await client.query(
  `UPDATE invex.counts SET ${Object.keys(changes).map((column, i) => `${column} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...Object.values(changes)])).rows[0];

const get = async (client, id) => (await client.query('SELECT * FROM invex.counts WHERE id = $1 FOR UPDATE', [id])).rows[0];

/** The correction itself, for the books; the pieces are moved by the caller. `lots`: what it did to each lot. Returns its id. */
const insertCorrection = async (client, { product_id, location_id, difference, made_at, lots, user }) => (await client.query(
  `INSERT INTO invex.stock_adjustments (product_id, location_id, adjustment_type, quantity_change, reason_code_id, user_id, device_id, adjustment_date, lots, batch_id)
   VALUES ($1, $2, CASE WHEN $3::int > 0 THEN 'INCREASE' ELSE 'DECREASE' END, abs($3::int), (SELECT id FROM invex.reason_codes WHERE code = 'COUNT'), $4, $5,
           $6::timestamptz::timestamp, $7, $8) RETURNING id`,
  [product_id, location_id, difference, user.id, user.device?.id, made_at, JSON.stringify(lots), lots.length === 1 ? lots[0].batch_id : null])).rows[0].id;

/** Where extra pieces of a product with lots go: nobody knows their date. */
const undatedLot = async (client, productId, locationId) => (await client.query(`SELECT invex.fn_lot_for($1, $2, 'No date', NULL) AS id`, [productId, locationId])).rows[0].id;

const waits = async (client, productId, locationId) => (await client.query(
  `SELECT 1 FROM invex.counts WHERE product_id = $1 AND location_id = $2 AND status = 'waiting'`, [productId, locationId])).rowCount > 0;

/** Does a later count of the same product stand? That one says how many there are. */
const isFollowed = async (client, { id, product_id, location_id, made_at }) => (await client.query(
  `SELECT 1 FROM invex.counts WHERE product_id = $1 AND location_id = $2 AND (made_at, id) > ($3, $4) AND status NOT IN ('refused', 'closed', 'undone') LIMIT 1`,
  [product_id, location_id, made_at, id])).rowCount > 0;

/** An earlier count of the product that waits is not needed any more: this one waits now. */
const closeOther = (client, { id, product_id, location_id }, userId) => client.query(
  `WITH other AS (UPDATE invex.counts SET status = 'closed' WHERE product_id = $1 AND location_id = $2 AND status = 'waiting' AND id <> $3 RETURNING review_id)
   UPDATE invex.stock_reviews SET status = 'checked', decided_by = $4, decided_at = now(), decision_note = 'A later count waits for a decision now.'
    WHERE id IN (SELECT review_id FROM other)`, [product_id, location_id, id, userId]);

/**
 * What a site had of a product at a moment, by what Invex knows now ('infinity': what it has now), and how many of those waited to be
 * written off then: { stock, reported }. Those that were refused or taken back since never left. Two records of one moment were made in the
 * order in which they were saved.
 */
const stockAt = async (client, { product_id, location_id }, at) => (await client.query(
  `SELECT (s.quantity - COALESCE((SELECT sum(m.quantity_change) FROM invex.stock_movements m
             WHERE m.product_id = $1 AND m.location_id = $2 AND m.movement_date::timestamptz > $3::timestamptz), 0))::int AS stock,
          (SELECT COALESCE(sum(r.quantity), 0)::int FROM invex.stock_reviews r LEFT JOIN invex.stock_adjustments a ON a.id = r.adjustment_id WHERE r.kind = 'write_off' AND r.product_id = $1 AND r.location_id = $2
             AND r.made_at <= $3::timestamptz AND (r.status = 'waiting' OR (r.status = 'approved' AND COALESCE(a.adjustment_date::timestamptz, r.decided_at) > $3::timestamptz))) AS reported
     FROM invex.product_stock s WHERE s.product_id = $1 AND s.location_id = $2`, [product_id, location_id, at])).rows[0];

/**
 * Holds the stock of these products at a site, and returns the counts of them that stand or wait and were made after `at`, oldest first.
 * `approved_by`: whose correction it is when an admin decided it, `approved`: the difference that they saw, `twice`: see takenBack,
 * `transfers`: those that the review names (transferModel.openAt).
 */
const COUNT = `SELECT c.*, CASE c.status WHEN 'approved' THEN r.decided_by END AS approved_by, (r.details ->> 'difference')::int AS approved, r.details -> 'twice' AS twice, r.details -> 'transfers' AS transfers FROM invex.counts c LEFT JOIN invex.stock_reviews r ON r.id = c.review_id`;
async function after(client, ids, locationId, at) {
  await stockModel.holdStock(client, ids, [locationId]); // also of a product that never was here: its first pieces can come at this moment
  return (await client.query(
    `${COUNT} WHERE c.product_id = ANY($1::int[]) AND c.location_id = $2 AND c.made_at > $3 AND c.status NOT IN ('refused', 'closed', 'undone')
      ORDER BY c.made_at, c.id FOR UPDATE OF c`, [ids, locationId, at])).rows;
}

/**
 * The last count of each of these products that stands, if pieces it left out were not written off after all (`returned`) and no count of
 * the product waits. `role`: of who counted, if Invex knows them, `on_hand`: how many there are.
 */
const unsettled = async (client, ids, locationId) => (await client.query(
  `SELECT x.*, CASE WHEN ${theirOwn('x')} THEN u.role END AS role, s.quantity AS on_hand FROM (SELECT DISTINCT ON (c.product_id) c.* FROM (${COUNT}) c
           WHERE c.product_id = ANY($1::int[]) AND c.location_id = $2 AND c.status NOT IN ('refused', 'closed', 'undone') ORDER BY c.product_id, c.made_at DESC, c.id DESC) x
     JOIN invex.product_stock s ON s.product_id = x.product_id AND s.location_id = x.location_id LEFT JOIN invex.users u ON u.id = x.counted_by
    WHERE x.returned > 0 AND NOT EXISTS (SELECT 1 FROM invex.counts w WHERE w.product_id = x.product_id AND w.location_id = x.location_id AND w.status = 'waiting')`,
  [ids, locationId])).rows;

/** Those of `counts`, as they were, that say something else now: [{ count_id, product_id, name, status, counted, expected, difference,
 * taken_back }]. `taken_back`: what its correction was, if it waits now: the stock is without that until an admin decides. */
const different = async (client, counts) => (await client.query(
  `SELECT c.id AS count_id, c.product_id, invex.fn_product_label(p.name, p.strength) AS name, c.status, c.counted, c.expected, c.difference,
          CASE WHEN c.status = 'waiting' AND was.status <> 'waiting' THEN was.difference ELSE 0 END AS taken_back
     FROM jsonb_to_recordset($1::jsonb) AS was(id int, status text, difference int)
     JOIN invex.counts c ON c.id = was.id JOIN invex.products p ON p.id = c.product_id
    WHERE (c.status, c.difference) IS DISTINCT FROM (was.status, was.difference) AND c.status <> 'closed' ORDER BY c.made_at, c.id`,
  [JSON.stringify(counts.map(({ id, status, difference }) => ({ id, status, difference })))])).rows;

/**
 * What the other counts of 7 days changed there, all together, since an admin last counted this product or approved a count of it. A device
 * says when a count was made, so that alone takes none out: those count that Invex got in the last 7 days, and those made within 7 days of
 * this one. What an admin saw goes by when Invex got it too. The caller holds the stock.
 */
const recent = async (client, { id, product_id, location_id, made_at }) => (await client.query(
  `WITH others AS (
     SELECT c.difference, c.made_at, c.created_at, GREATEST(CASE WHEN u.role = ANY($5::text[]) AND ${theirOwn('c')} THEN c.created_at END,
              (SELECT max(v.decided_at) FROM invex.stock_reviews v WHERE ${approvalOf('c')})) AS seen_at
       FROM invex.counts c LEFT JOIN invex.users u ON u.id = c.counted_by
      WHERE c.product_id = $1 AND c.location_id = $2 AND c.id <> $3 AND c.status IN ('matched', 'corrected', 'approved'))
   SELECT COALESCE(sum(difference), 0)::float8 AS n FROM others
    WHERE seen_at IS NULL AND created_at > COALESCE((SELECT max(seen_at) FROM others), '-infinity')
      AND (created_at > now() - INTERVAL '7 days' OR made_at BETWEEN $4::timestamptz - INTERVAL '7 days' AND $4::timestamptz + INTERVAL '7 days')`,
  [product_id, location_id, id, made_at, rolesWith('reviews.decide')])).rows[0].n;

/** "Count this item" was asked for (a `short` review, or a `transfer_difference`, which asks both sites) and it was counted. */
async function answerShort(client, { product_id, location_id, made_at, counted_by }) {
  await client.query(
    `UPDATE invex.stock_reviews SET status = 'checked', decided_by = $4, decided_at = now(), decision_note = 'Counted.'
      WHERE kind = 'short' AND status = 'waiting' AND product_id = $1 AND location_id = $2 AND made_at <= $3`, [product_id, location_id, made_at, counted_by]);
  await client.query(
    `UPDATE invex.stock_reviews r SET status = 'checked', decided_by = $3, decided_at = now(), decision_note = 'Counted at both sites.'
       FROM invex.transfers t
      WHERE r.kind = 'transfer_difference' AND r.status = 'waiting' AND r.product_id = $1 AND t.id = r.transfer_id AND $2 IN (t.from_location_id, t.to_location_id)
        AND (SELECT count(DISTINCT c.location_id) FROM invex.counts c WHERE c.product_id = $1 AND c.location_id IN (t.from_location_id, t.to_location_id)
                AND c.status NOT IN ('refused', 'closed', 'undone') AND c.made_at > r.made_at) = 2`, [product_id, location_id, counted_by]);
}

// A filter that is empty is left out. `from` and `to` are days in Manila, both included.
const FILTER = `($1::int IS NULL OR c.location_id = $1) AND ($2::int IS NULL OR c.product_id = $2) AND ($3::text IS NULL OR c.status = $3)
  AND ($4::date IS NULL OR (c.made_at AT TIME ZONE 'Asia/Manila')::date >= $4) AND ($5::date IS NULL OR (c.made_at AT TIME ZONE 'Asia/Manila')::date <= $5)`;

/** Newest first: { total, data }. `by_id`: whose correction it is, `decided`: see above. */
async function list({ locationId, productId, status, from, to }, { limit, offset }) {
  const filter = [locationId, productId, status, from, to];
  const { rows: [{ total }] } = await query(`SELECT count(*)::int AS total FROM invex.counts c WHERE ${FILTER}`, filter);
  const { rows: data } = await query(
    `SELECT c.id, c.product_id, invex.fn_product_label(p.name, p.strength) AS product_name, p.sku, p.unit_of_measure, c.location_id, l.name AS location_name,
            c.counted, c.expected, c.difference, c.stock - c.expected AS reported, c.as_used, c.status, c.made_at, ${name('u')} AS counted_by, v.name AS device,
            c.review_id, c.order_id, c.adjustment_id, CASE c.status WHEN 'approved' THEN r.decided_by ELSE c.counted_by END AS by_id, ${decided('c')} AS decided
       FROM invex.counts c JOIN invex.products p ON p.id = c.product_id JOIN invex.locations l ON l.id = c.location_id
       LEFT JOIN invex.users u ON u.id = c.counted_by LEFT JOIN invex.devices v ON v.id = c.device_id LEFT JOIN invex.stock_reviews r ON r.id = c.review_id
      WHERE ${FILTER} ORDER BY c.made_at DESC, c.id DESC LIMIT $6 OFFSET $7::bigint`, [...filter, limit, offset]);
  return { total, data };
}

module.exports = { TASKS, choose, ask, askAgain, today, hidden, blank, hide, told, tookAll, movedAll, known, decided, decidedOf, doTask, drop, markUndone, takenBack, seen, forgotten, insert, update, get, insertCorrection, undatedLot, waits, isFollowed, closeOther, stockAt, after, unsettled, different, recent, answerShort, list };
