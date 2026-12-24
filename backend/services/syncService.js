// Records made on a device (POST /api/sync), saved one by one: who may, where, when, once, and what happens to one that
// cannot be saved. What each kind does to the stock is in ./records.
// A user here is req.user, or as much of it as is known: { id, device? }. On a shared device `id` is null until a PIN says
// who made the record (pinService).
const { createHash } = require('node:crypto');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const { call } = require('../src/utils/callProcedure');
const { query, actor } = require('../src/config/db');
const { can, everySite } = require('../src/utils/capabilities');
const { seesSite } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');
const { cleanText } = require('../src/utils/input');
const { logActivity } = require('../src/utils/logger');
const { describeError } = require('../src/utils/describeError');
const stockModel = require('../src/models/stockModel');
const labelModel = require('../models/labelModel');
const barcodeModel = require('../models/productBarcodeModel');
const productModel = require('../models/productModel');
const countModel = require('../models/countModel');
const reviewModel = require('../models/reviewModel');
const transferModel = require('../models/transferModel');
const userModel = require('../models/userModel');
const notificationService = require('./notificationService');
const { confirm } = require('./pinService');
const { undoIn } = require('./recordService');
const countService = require('./countService');
const enteredModel = require('../models/enteredModel');
const entered = require('./entered');
const records = require('./records');
const { kept } = require('./records/fields');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** What was sent, as plain data PostgreSQL can keep: no broken text, not endlessly deep, keys in one order. */
function clean(value, depth = 0, name = '') {
  if (typeof value === 'string') return cleanText(value, name);
  if (value === null || typeof value !== 'object') return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  if (depth > 20) return null;
  if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), clean(item, depth + 1, key)])
    .sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** When it was made, by the server's clock, and what is odd about that (a `clock` review) if anything. */
function readTime(made_at, device_time, now) {
  const text = (value) => (typeof value === 'string' ? clean(value.slice(0, 40)) : null);
  const read = (value) => (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN);
  const off = now - read(device_time);
  const at = read(made_at) + off;
  let reason;
  if (!(now - at < 365 * DAY)) reason = 'unknown';
  else if (at - now > MINUTE) reason = 'future';
  else if (Math.abs(off) > 10 * MINUTE) reason = 'clock_off';
  else if (now - at > DAY) reason = 'late';
  return {
    made_at: reason === 'unknown' ? now : new Date(Math.min(at, now)),
    clock: reason && { reason, details: { made_at: text(made_at), device_time: text(device_time), arrived_at: now } },
  };
}

/** The kind's handler and the checked record, or an HttpError. `who` is the person whose rights count. */
async function check(client, who, raw) {
  const handler = (raw.v ?? 1) === 1 && records.find(raw.kind);
  if (!handler) throw new HttpError(400, 'This version of Invex does not know this kind of record.', { code: 'UNKNOWN_KIND' });
  if (!can(who.role, handler.capability)) throw new HttpError(403, 'Your account cannot do this. Ask an admin.', { code: 'NOT_ALLOWED' });
  const location_id = toId(raw.location_id);
  const { rows: [site] } = await client.query('SELECT is_deleted FROM invex.locations WHERE id = $1', [location_id]);
  if (site?.is_deleted) {
    throw new HttpError(400, `That site was deleted. ${raw.live ? 'Choose another site.' : 'Record the pieces at the site that has them now, then refuse this one.'}`, { code: 'INVALID_SITE' });
  }
  if (location_id && !everySite(who) && location_id !== who.location_id) {
    throw new HttpError(403, 'You can only work at your own site.', { code: 'LOCATION_FORBIDDEN' });
  }
  if (!site) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
  return { handler, record: { kind: raw.kind, location_id, data: handler.validate(raw.data) } };
}

/** How many pieces of each product these reviews write off: a Map of product id → pieces. */
const writtenOff = (reviews) => reviews.filter((review) => review.kind === 'write_off')
  .reduce((sums, { product_id, quantity }) => sums.set(product_id, (sums.get(product_id) ?? 0) + quantity), new Map());

/**
 * Takes the pieces of a write-off review out of the stock, as a stock adjustment by `userId`. 409 when they are gone. `at`: when they left,
 * if not now.
 */
async function writeOff(client, review, userId, { note, at } = {}) {
  const { product_id, location_id, batch_id, label_id, quantity } = review;
  const [{ quantity: stock }] = await stockModel.lockStock(client, [product_id], [location_id]);
  const { rows: [lots] } = await client.query(
    `SELECT COALESCE(sum(quantity), 0)::int AS all, COALESCE(sum(quantity) FILTER (WHERE id = $3), 0)::int AS named
       FROM invex.product_batches WHERE product_id = $1 AND location_id = $2 AND NOT is_deleted`, [product_id, location_id, batch_id]);
  const boxed = label_id ? await labelModel.left(client, label_id, location_id) : Infinity;
  const left = Math.max(0, Math.min(boxed, batch_id ? Math.min(stock, lots.named) : stock - lots.all));
  if (left < quantity) {
    throw new HttpError(409, `Only ${left} of these pieces are left. Count them, then refuse this one.`, { code: 'NOT_ENOUGH', left });
  }
  if (label_id) await labelModel.take(client, label_id, quantity);
  const { rows: [reason] } = await client.query(
    'SELECT id FROM invex.reason_codes WHERE code = $1 ORDER BY is_deleted, id LIMIT 1', [review.reason.toUpperCase()]);
  const { p_adjustment_id } = await call(client, 'sp_adjust_stock',
    [product_id, location_id, 'DECREASE', quantity, reason.id, userId, review.note, batch_id, null]);
  if (at) await client.query('UPDATE invex.stock_adjustments SET adjustment_date = $2::timestamptz::timestamp WHERE id = $1', [p_adjustment_id, at]);
  await reviewModel.decide(client, review.id, { status: 'approved', user_id: userId, note, adjustment_id: p_adjustment_id });
}

/**
 * Runs `work(raw)`. Unless `live`, an item that cannot be saved does not stop the others: it is taken off the list and
 * `left_out` names it, [{ item, product_id, code, message }], with its place in the list as sent. When nothing is left to
 * save, the first error stands, with `left_out`.
 */
async function leaveOut(client, raw, live, work) {
  let items = Array.isArray(raw.data?.items) ? raw.data.items.map((value, item) => ({ value, item })) : [];
  const left_out = [];
  let first;
  for (;;) {
    await client.query('SAVEPOINT items');
    try {
      const done = await work(left_out.length ? { ...raw, data: { ...raw.data, items: items.map((i) => i.value) } } : raw);
      return { ...done, left_out: left_out.sort((a, b) => a.item - b.item) };
    } catch (err) {
      // One item, or `each` of several that belong together.
      const bad = live || !(err instanceof HttpError) ? [] : (err.extra?.each ?? [{ item: err.extra?.item, message: err.message }])
        .flatMap(({ item, ...why }) => (items[item] ? [{ ...items[item], why }] : []));
      if (!bad.length) throw err;
      first ??= err;
      for (const { item, value, why } of bad) left_out.push({ item, product_id: toId(value?.product_id), code: err.extra.code, ...why });
      items = items.filter((i) => !bad.some(({ item }) => item === i.item));
      if (!items.length) {
        first.extra.left_out = left_out.sort((a, b) => a.item - b.item);
        throw first;
      }
      await client.query('ROLLBACK TO SAVEPOINT items');
    }
  }
}

/**
 * Saves a record with the reviews it needs. `user` made it; `who` has the rights: the same person, or the admin who
 * applies a held record (`held`; `picked`: who was chosen for it, not confirmed; `override_reason`: why one person may send and
 * receive). Returns { status, record, reviews, left_out?, back? }, and `after`: { order_id, transfer_id, log } for the caller only.
 * `back`: the names of deleted products that are in Products again, because this left pieces of them. `rest_of`: the order
 * this is the rest of, when it is one that was partly saved before. What was made earlier may be from before a count: that one is compared
 * again (countService.around).
 */
async function apply(client, sent) {
  if (entered.KINDS.has(sent.raw.kind) && toId(sent.raw.location_id)) await enteredModel.oneAtATime(client, toId(sent.raw.location_id));
  if (sent.live) return save(client, sent);
  const { raw, user, held, who, made_at } = sent;
  const items = Array.isArray(raw.data?.items) ? raw.data.items : [];
  const ids = [...new Set(items.map((item) => toId(item?.product_id)).filter(Boolean))];
  const here = { user: held ? who : user, location_id: toId(raw.location_id), ids, made_at };
  const work = () => countService.around(client, here, () => save(client, sent));
  // The other site of a transfer may have counted its pieces already.
  const data = raw.data ?? {};
  const other = await transferModel.otherSite(client, { kind: raw.kind, data: {
    to_location_id: toId(data.to_location_id), transfer_id: toId(data.transfer_id), send_id: typeof data.send_id === 'string' ? data.send_id : null } }, ids);
  if (other) await stockModel.holdStock(client, [...new Set([...ids, ...other.ids])], [here.location_id, other.location_id]);
  const { done, changed } = other ? (await countService.around(client, { ...here, ...other }, work)).done : await work();
  if (changed) Object.assign(done, { status: 'review', reviews: [...done.reviews, 'count_changed'] });
  return done;
}

/** The records that whoever made this one saw, and said that it is something else (entered.js). Of a record itself no more than 100. */
const toldOf = (again, most = 100) => (Array.isArray(again) ? again.filter((id) => isId(id) || /^(order|transfer):\d{1,10}$/.test(id)).slice(0, most) : []);

async function save(client, { user, who, raw, key, live, held, override_reason, now, made_at, clock, unconfirmed, sent_by, made_as, picked, rest_of, told = toldOf(raw.again) }) {
  const approver = can(who.role, 'reviews.decide') ? who.id : null;
  const mode = held ? 'held' : live ? 'live' : 'later';
  const { record, done, back, left_out } = await leaveOut(client, raw, live, async (some) => {
    const { handler, record: checked } = await check(client, who, some);
    // An older app cannot ask whether it is the same one: it sends no `again`.
    if (entered.KINDS.has(checked.kind) && (!live || Array.isArray(raw.again))) {
      // As sent: `checked` puts equal lines together.
      const items = some.data.items.map((item) => ({ ...item, product_id: toId(item?.product_id) }));
      await entered.refuseTwice(client, { ...checked, made_at, items, to: checked.data.to_location_id, told, key });
    }
    const saved = await handler.apply(client, { user, who, record: { ...checked, id: key, made_at }, mode, now, approver, override_reason, sent_by, made_as });
    const back = saved.back ?? (held ? await productModel.bringBack(client, checked.data.items, checked.location_id, who.id, writtenOff(saved.reviews)) : []);
    return { record: checked, done: saved, back };
  });
  const { order, transfer } = done;
  const waiting = new Set();
  const odd = [...(unconfirmed ? [{ kind: 'person', details: {
    ...unconfirmed, kind: record.kind, ...(record.data.reason && { reason: record.data.reason }),
    items: done.result.items.map(({ product_id, name, quantity, counted }) => ({ product_id, name, quantity: counted ?? quantity })) } }] : []), ...(clock ? [{ kind: 'clock', ...clock }] : [])];
  for (const review of [...done.reviews, ...odd]) {
    const aboutBarcode = review.kind === 'pack_size'; // the record itself is right
    const forAdmins = review.kind === 'counted_twice'; // nobody else hears of it
    if (aboutBarcode && can(user.role, 'products.edit')) continue;
    const row = await reviewModel.insert(client, {
      note: record.data.note, ...review, order_id: order?.id, transfer_id: transfer?.id, submission_id: key, location_id: record.location_id,
      user_id: user.id, device_id: user.device?.id, made_at, ...(made_as && { details: { ...review.details, made_as } }),
    });
    if (review.kind === 'count_difference') await countModel.update(client, review.details.count_id, { review_id: row.id });
    // Of an admin themselves they left when it was made, also when that arrives late: a count since then did not see them.
    if (approver && review.kind === 'write_off') await writeOff(client, row, approver, { at: user.id === approver && !made_as ? made_at : null });
    else if (!aboutBarcode && !forAdmins) waiting.add(review.kind);
  }
  if (left_out.length) {
    const rest = { ...raw, data: { ...raw.data, items: left_out.map(({ item }) => raw.data.items[item]) } };
    await hold(client, { user, raw: rest, key, made_at, unconfirmed: unconfirmed ?? picked },
      { ...left_out[0], sent_by, made_as, order_id: order?.id, transfer_id: transfer?.id, rest_of: rest_of ?? order?.id, partly: true, left_out: left_out.map((left, item) => ({ ...left, item })) });
    waiting.add('held');
  }
  return {
    status: waiting.size ? 'review' : 'saved',
    ...(left_out.length && { left_out }),
    ...(back.length && { back }),
    record: {
      kind: record.kind, ...done.result,
      // What POST /api/records/:kind/:id/undo wants to know.
      undo: done.result.undo !== undefined ? done.result.undo : order ? { kind: record.kind, id: String(order.id) }
        : done.reviews.some((review) => review.kind === 'write_off') ? { kind: 'write_off', id: key } : null,
    },
    reviews: [...waiting],
    after: (order || transfer || record.kind === 'count') && {
      order_id: order?.id, transfer_id: transfer?.id,
      log: [user.id, done.log, order ? 'orders' : transfer ? 'transfers' : 'counts', order?.id ?? transfer?.id ?? done.result.items[0].count_id,
        { reference_no: order?.reference_no, itemCount: done.result.items.length }],
    },
  };
}

const word = (value) => (typeof value === 'string' && /^[a-z_]{1,30}$/.test(value) ? value : null);

/** Keeps a record that is not saved, or the items of it that are not (`partly`; `order_id` or `transfer_id`: what was saved, `rest_of`: the order that was saved first), for an admin to look at. */
async function hold(client, { user, raw, key, made_at, clock, unconfirmed }, { code, message, sent_by, made_as, order_id, transfer_id, rest_of, partly, left_out = [] }) {
  const list = Array.isArray(raw.data?.items) ? raw.data.items.slice(0, 100) : [];
  const { rows } = await client.query('SELECT id, invex.fn_product_label(name, strength) AS name FROM invex.products WHERE id = ANY($1::int[])',
    [list.map((item) => toId(item?.product_id)).filter(Boolean)]);
  const names = new Map(rows.map((p) => [p.id, p.name]));
  const wrong = new Map(left_out.map((left) => [left.item, { code: left.code, message: left.message, twice: left.twice }]));
  const items = list.map((item, i) => {
    const product_id = toId(item?.product_id);
    return {
      product_id, name: names.get(product_id) ?? null,
      quantity: Number.isSafeInteger(item?.quantity) ? item.quantity : null,
      ...(raw.kind === 'count' && { counted: Number.isSafeInteger(item?.counted) ? item.counted : null }),
      lot: typeof item?.lot === 'string' ? clean(item.lot.slice(0, 50)) : null,
      ...(typeof item?.label_code === 'string' && { label_code: clean(item.label_code.slice(0, 50)) }),
      ...wrong.get(i),
    };
  });
  const location_id = toId(raw.location_id);
  const about = raw.data ?? {};
  await reviewModel.insert(client, {
    kind: 'held', location_id, submission_id: key, order_id,
    transfer_id: transfer_id ?? await transferModel.idFor(client, {
      transfer_id: toId(about.transfer_id ?? about.request_id), send_id: typeof about.send_id === 'string' ? about.send_id : null, location_id }), reason: code.toLowerCase(),
    user_id: user.id, device_id: user.device?.id, made_at,
    details: {
      kind: word(raw.kind), reason: word(raw.data?.reason), items, message, record: { ...kept(raw, records.find(raw.kind)?.fields), ...(toldOf(raw.again).length && { again: toldOf(raw.again) }) }, ...(partly && { partly }), ...(rest_of && { rest_of }), ...unconfirmed,
      ...(clock && { clock: { reason: clock.reason, ...clock.details } }), ...(sent_by && { sent_by: sent_by.id, sent_by_name: sent_by.full_name || sent_by.username || sent_by.device?.name }),
      ...(made_as && { made_as }),
    },
  });
  return { status: 'held', code, message, reviews: ['held'] };
}

/** A sent record belongs to the shared device it came from, else to the person. */
const ownerOf = (user) => (user.device ? { user_id: null, device_id: user.device.id } : { user_id: user.id, device_id: null });

/** Runs `work` for a record that was not saved before, and keeps its answer; else gives the first answer again. ID_TAKEN when its number belongs to something else. */
async function once({ user, id, key, hash }, work) {
  const owner = ownerOf(user);
  return withTransaction(async (client) => {
    // The same record sent at the same moment waits here until the first one is saved or undone.
    const { rowCount } = await client.query(
      `INSERT INTO invex.submissions (user_id, device_id, key, request_hash, result) VALUES ($1, $2, $3, $4, '{}') ON CONFLICT DO NOTHING`,
      [owner.user_id, owner.device_id, key, hash]);
    if (!rowCount) {
      const first = await sentBefore(client, owner, key, hash);
      if (first.request_hash !== hash) throw new HttpError(409, 'Something else was saved under the number of this record. Save it again.', { code: 'ID_TAKEN' });
      if (first.result && first.own) return { id, ...first.result, duplicate: true };
      return { id, status: 'refused', code: 'ALREADY_SAVED', message: 'This was already saved before. Check the records.' };
    }
    const { after, ...result } = await work(client);
    await client.query('UPDATE invex.submissions SET result = $4 WHERE (user_id = $1 OR device_id = $2) AND key = $3',
      [owner.user_id, owner.device_id, key, result]);
    return { id, ...result, after };
  });
}

/** What was sent under `key` before; the same contents (`hash`) if there are two. */
const sentBefore = async (db, { user_id, device_id }, key, hash) => (await db.query(
  `SELECT request_hash, result, user_id IS NOT DISTINCT FROM $2 AND device_id IS NOT DISTINCT FROM $3 AS own FROM invex.submissions
    WHERE key = $1 AND (user_id = $2 OR device_id = $3 OR result IS NOT NULL) ORDER BY request_hash = $4 DESC LIMIT 1`, [key, user_id, device_id, hash])).rows[0];

/**
 * What became of the record `key`, for whoever sent it without getting an answer: its first answer, or null. Then its
 * number is used up, so that a request that is still on its way can no longer save it.
 */
const settle = (user, key) => withTransaction(async (client) => {
  if (!isId(key)) throw noId();
  const { user_id, device_id } = ownerOf(user);
  const own = [user_id, device_id, key];
  // One that is being saved at this moment is waited for, as in `once`.
  await client.query(`INSERT INTO invex.submissions (user_id, device_id, key, request_hash) VALUES ($1, $2, $3, 'closed') ON CONFLICT DO NOTHING`, own);
  const { rows: [{ result }] } = await client.query('SELECT result FROM invex.submissions WHERE (user_id = $1 OR device_id = $2) AND key = $3', own);
  return result && { id: key, ...result };
}).then(async (result) => result && (await forEars(user, [result]))[0]);

/** The number under which a record is held when its own belongs to something else: the same each time it is sent. */
const otherKey = ({ user, key, hash }) => sha256(JSON.stringify([ownerOf(user), key, hash]));

/** Holds a record that is not saved, once, under its own number or another one. */
async function keep(record, problem) {
  const held = (one) => once(one, (client) => hold(client, one, problem));
  try {
    return await held(record);
  } catch (err) {
    if (err.extra?.code !== 'ID_TAKEN') throw err;
    return held({ ...record, key: otherKey(record) });
  }
}

/** The numbers and the contents by which `once` knows these records again. */
const marksOf = (user, values) => values.map((value) => {
  const record = read(value, user, null, new Date());
  return { key: record.key, other: otherKey(record), hash: record.hash };
});

const isId = (id) => typeof id === 'string' && /^[\w-]{16,64}$/.test(id);

/**
 * What the service needs to know about one record as it was sent. The PIN (`who`) is taken off: it is never kept. `named`: the name that every
 * record brings along, unchecked. It only counts for an account Invex does not know (holdAll).
 */
function read(value, user, device_time, now) {
  const cleaned = clean(value);
  const isRecord = cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned);
  const { who, made_as: named, ...raw } = isRecord ? cleaned : {};
  const sent = isRecord ? raw : cleaned;
  const valid = isId(raw.id);
  const contents = JSON.stringify([raw.kind, raw.location_id, raw.made_at, raw.data]);
  return {
    user, who, named, raw, valid, now, contents: [value?.kind, value?.location_id, value?.made_at, value?.data], id: typeof raw.id === 'string' ? raw.id : null,
    // Without a usable id the contents are the key, so sending it again still adds nothing.
    key: valid ? raw.id : sha256(`${user.device ? `device ${user.device.id}` : user.id}\n${JSON.stringify(sent)}`),
    hash: sha256(contents), live: raw.live === true,
    // Sent the moment it was made: the server's time is right, whatever the device's clock says.
    ...(raw.live === true ? { made_at: now } : readTime(raw.made_at, device_time, now)),
  };
}

// Neither says anything about the record, so the device sends it again. The database is restarting, full or out of reach:
const isGone = (err) => /^(FATAL|PANIC)$/.test(err.severity || '') || /^(08|53|58)...$|^57P..$|^25006$|^E[A-Z]+$/.test(err.code || '')
  || (!err.code && /timeout|terminated|connection/i.test(err.message));
// or it was busy, or stopped this query:
const isPassing = (err) => isGone(err) || /^(40|55)...$|^57014$/.test(err.code || '');

const noId = () => new HttpError(400, 'This record has no valid id.', { code: 'INVALID_ID' });
const refusal = (record, err) => ({ id: record.id, status: 'refused', code: 'INVALID_RECORD', message: err.message, ...err.extra });

/** Who was picked on a shared device when that is not certain: { picked, picked_name }, or nothing on someone's own device. */
async function pickedBy({ user, who }) {
  if (!user.device) return undefined;
  const person = await userModel.ofDevice(toId(who?.user_id), user.device.id);
  return { picked: person?.id ?? null, picked_name: person?.full_name ?? null };
}
const WHY = { WHO_REQUIRED: 'missing', WHO_UNKNOWN: 'unknown', PIN_WRONG: 'wrong', PIN_LOCKED: 'locked', PIN_OLD_APP: 'old_app', PIN_CHANGED: 'changed' };

/**
 * A record from a shared device: the PIN is checked first and by itself, so a wrong one counts whatever becomes of the
 * record. One sent before is only answered again. Made earlier, it is kept without the person too.
 */
async function saveShared(record) {
  const before = (key) => sentBefore({ query }, ownerOf(record.user), key, record.hash);
  const first = await before(record.key);
  if (first && (first.request_hash === record.hash || await before(otherKey(record)))) return saveAs(record);
  let user;
  try {
    if (!record.valid) throw noId();
    user = await confirm(record.user, record.who, record.id, record.contents, { old: true, made_at: record.live ? undefined : record.made_at });
  } catch (err) {
    const expected = err instanceof HttpError;
    if (expected && record.live) return refusal(record, err);
    if (!expected && (record.live || isPassing(err))) throw err;
    if (!expected) logError(err);
    return saveAs({ ...record, unconfirmed: { ...await pickedBy(record), why: WHY[err.extra?.code] ?? 'unreadable' } });
  }
  return saveAs({ ...record, user });
}

const saveOne = (record) => (record.user.device ? saveShared(record) : saveAs(record));

/** Saves a record as made by `record.user`: the audit trail and the activity log name them, and the device. */
const saveAs = (record) => actor.run({ user_id: record.user.id, device_id: record.user.device?.id ?? null }, async () => {
  try {
    return await once(record, async (client) => {
      if (!record.valid) throw noId();
      if (!record.user.device) await confirm(record.user, record.who); // a personal device sends none
      return apply(client, { ...record, who: record.user });
    });
  } catch (err) {
    const expected = err instanceof HttpError;
    const problem = expected ? { code: 'INVALID_RECORD', message: err.message, ...err.extra }
      : { code: 'UNKNOWN_ERROR', message: 'Invex could not save this. An admin will look at it.' };
    if (expected && record.live) return refusal(record, err);
    // The device keeps it and sends it again: at once a later record, which is then held if it still fails.
    if (!expected && (record.live || isPassing(err))) throw err;
    if (!expected) logError(err);
    if (problem.code === 'ID_TAKEN') problem.message = 'Something else was saved under the number of this record. Check that it is not the same one before you apply it.';
    return keep(record, problem);
  }
});

const logError = (err) => console.error('❌ [sync]', describeError(err));

/**
 * Runs `one` for every record in the order sent. A 503 when the database is not there or a live record cannot be answered;
 * one made earlier that goes wrong gets TRY_LATER, so that it does not stop the ones after it.
 */
async function each(values, user, device_time, one) {
  const now = new Date();
  const results = [];
  try {
    for (const value of values) {
      const record = read(value, user, device_time, now);
      try {
        results.push(await one(record));
      } catch (err) {
        if (record.live || isGone(err)) throw err;
        logError(err);
        results.push({ id: record.id, status: 'refused', code: 'TRY_LATER', message: 'Invex could not save this now. It will be sent again.' });
      }
    }
  } catch (err) {
    logError(err);
    throw Object.assign(new HttpError(503, 'Invex could not save this now. It will be sent again.', { code: 'TRY_AGAIN' }), { cause: err });
  } finally {
    // What was saved before an error stays saved.
    results.forEach(({ after }) => { if (after) void logActivity(...after.log); });
    if (results.some((r) => r.record && !r.duplicate)) notificationService.requestScan();
  }
  return results.map(({ after, ...result }) => result);
}

/** A first answer can be given again after an admin decided the count: undoing it is not for `user` then. */
async function withoutDecided(user, results) {
  const ids = results.flatMap((result) => (result.record?.kind === 'count' ? result.record.items : [])).filter((item) => item.undo).map((item) => item.count_id);
  const decided = ids.length && !can(user.role, 'records.undo') ? await countModel.decidedOf(ids) : new Set();
  if (!decided.size) return results;
  return results.map((result) => {
    if (result.record?.kind !== 'count') return result;
    const items = result.record.items.map((item) => (decided.has(item.count_id) ? { ...item, undo: null } : item));
    return { ...result, record: { ...result.record, items, undo: items.some((item) => item.undo) ? result.record.undo : null } };
  });
}

/** These results as `user` may hear them: not how many there are of what is still to be counted (countModel.hidden). */
async function forEars(user, answers) {
  const results = await withoutDecided(user, answers);
  const closed = await countModel.hidden(user);
  if (!closed.size) return results;
  return results.map((result) => {
    if (closed.has(result.product_id)) {
      const message = result.code === 'NOT_ENOUGH' ? `There are not that many pieces of ${closed.get(result.product_id)} here. Count it first.` : result.message;
      return countModel.told('refusal', { ...result, message });
    }
    if (!Array.isArray(result.record?.items)) return result;
    const items = result.record.items.map((item) => (closed.has(item.product_id) ? countModel.told('item', { ...item, too_many: item.short > 0 }) : item));
    return { ...result, record: { ...result.record, items } };
  });
}

/** Saves the records of the signed-in person. Returns one result for each, in order. */
const saveAll = async (user, values, device_time) => forEars(user, await each(values, user, device_time, saveOne));

/**
 * Keeps records for an admin without saving any: `why` is { code, message, sent_by?, unknown? }. Answers id and status only, and the code of a
 * refused one. `unknown`: Invex does not know who made them, so `user` is the admin who hands them in, and each names its maker (`made_as`)
 * or else is called this. Another admin may have handed the same one in already.
 */
const holdAll = async (user, values, device_time, { unknown, ...why }) =>
  (await each(values, user, device_time, async (record) => {
    if (unknown) {
      const made_as = (typeof record.named === 'string' && record.named.trim().slice(0, 100)) || unknown;
      const result = await keep(record, { ...why, made_as });
      return result.code === 'ALREADY_SAVED' ? { id: record.id, status: 'held', duplicate: true } : result;
    }
    const unconfirmed = await pickedBy(record);
    return keep({ ...record, unconfirmed }, why);
  }))
    .map(({ id, status, code, duplicate }) => ({ id, status, ...(status === 'refused' && { code }), ...(duplicate && { duplicate }) }));

/** A held record with the expiry dates an admin filled in, `dates` [{ item, expiry }]: only where none was sent. */
const withDates = (raw, dates = []) => {
  const found = new Map(dates.map(({ item, expiry }) => [item, expiry]));
  if (!found.size || !Array.isArray(raw.data?.items)) return raw;
  return { ...raw, data: { ...raw.data, items: raw.data.items.map((value, item) => (found.has(item) && value && !value.expiry ? { ...value, expiry: found.get(item) } : value)) } };
};

/**
 * An admin decides a review; `pack_size` corrects the number of a `pack_size` review, `dates` see withDates, `override_reason`: why one
 * person may send and receive a transfer, `again`: see toldOf; those that this review names are told already. Returns what an applied record did, the `correction` of an approved count, `counts` that say
 * something else now that pieces stay or a delivery is undone (countService.around), or undefined.
 */
async function decide(id, { action, note, override_reason, pack_size, dates, again }, user) {
  const result = await withTransaction(async (client) => {
    const review = await reviewModel.lock(client, id);
    if (!review || !seesSite(user, review.location_id)) throw new HttpError(404, 'Review not found.');
    const status = reviewModel.statusAfter(review.kind, action);
    if (!status) throw new HttpError(400, 'Choose what to do with this one.', { code: 'INVALID_ACTION' });
    if (review.status !== 'waiting') throw new HttpError(409, await reviewModel.decision(client, review, user.id), { code: 'ALREADY_DECIDED' });
    if (review.kind === 'held' && action === 'refuse' && !note) {
      throw new HttpError(400, 'Say why this record is not saved.', { code: 'NOTE_REQUIRED' });
    }
    if (pack_size !== undefined) {
      if (review.kind !== 'pack_size') throw new HttpError(400, 'This one has no number to correct.', { code: 'INVALID_ACTION' });
      const barcode = await barcodeModel.lock(client, review.details.barcode_id, review.product_id);
      if (!barcode) throw new HttpError(409, 'This barcode is no longer on the product. Mark it as checked.', { code: 'BARCODE_GONE' });
      if (barcode.pack_size !== pack_size) await barcodeModel.setPackSize(client, barcode.id, pack_size);
    }
    if (review.details?.twice) await countModel.seen(client, review.product_id, review.location_id, review.details.twice.map((t) => t.count_id));
    let applied;
    if (action === 'transfer' && !review.details.transfers?.length) throw new HttpError(400, 'This count found no pieces of a transfer.', { code: 'INVALID_ACTION' });
    if (review.kind === 'count_difference') {
      if (action === 'approve') return countService.approve(client, review, user, note);
      applied = { counts: await countService.refuse(client, review, user, action === 'transfer') };
    }
    if (action === 'approve') return void await writeOff(client, review, user.id, { note });
    // Pieces that stay after all, and counts since that left them out.
    if (review.kind === 'write_off') {
      const { counts } = await countService.around(client, { user, location_id: review.location_id, ids: [review.product_id], made_at: review.made_at },
        () => reviewModel.decide(client, id, { status, user_id: user.id, note }));
      return { counts };
    }
    if (review.kind === 'separate_delivery' && action === 'refuse') {
      const { counts } = await undoIn(client, user, 'stock_in', String(review.order_id), note);
      applied = { counts };
    }
    if (action === 'apply') {
      const raw = review.details.record && typeof review.details.record === 'object' ? review.details.record : {};
      // What the review names and what this admin says come first: a long list in the record itself must not push them out.
      const told = [...(review.details.items ?? []).flatMap((item) => item.twice ?? []), ...toldOf(again, Infinity), ...toldOf(raw.again)];
      applied = await apply(client, {
        user: { id: review.user_id, ...(review.device_id && { device: { id: review.device_id } }) }, who: user,
        raw: { ...withDates(raw, dates), again: told }, told, key: review.submission_id, held: true, override_reason, now: review.created_at, made_at: review.made_at,
        picked: 'picked' in review.details && { picked: review.details.picked, picked_name: review.details.picked_name },
        rest_of: review.details.rest_of,
        sent_by: 'sent_by_name' in review.details && { id: review.details.sent_by ?? null, full_name: review.details.sent_by_name }, made_as: review.details.made_as,
      });
      applied.sent_by = review.details.sent_by_name;
      applied.made_as = review.details.made_as;
      applied.maker = { user_id: review.user_id, device_id: review.device_id };
    }
    await reviewModel.decide(client, id, { status, user_id: user.id, note, order_id: applied?.after?.order_id, transfer_id: applied?.after?.transfer_id, back: applied?.back });
    return applied;
  }, { again: true });
  void logActivity(user.id, 'DECIDE_REVIEW', 'stock_reviews', id, { action, pack_size, ...(dates?.length && { dates }) });
  if (action !== 'checked') notificationService.requestScan();
  if (!result?.record) return result;
  const { after, record, reviews, left_out, back, maker } = result;
  if (after) {
    const [who, what, table, recordId, details] = after.log;
    void actor.run(maker, () => logActivity(who, what, table, recordId,
      { ...details, applied_by: user.id, ...(result.sent_by && { sent_by: result.sent_by }), ...(result.made_as && { made_as: result.made_as }) }));
  }
  return { record, reviews, ...(left_out && { left_out }), ...(back && { back }) };
}

/** An admin refuses many held records at once; see reviewModel.refuseHeld. Returns how many. */
async function refuseHeld(filter, upTo, note, user) {
  const refused = await withTransaction((client) => reviewModel.refuseHeld(client, filter, { upTo, user_id: user.id, note }));
  if (refused) void logActivity(user.id, 'REFUSE_HELD', 'stock_reviews', null, { refused, from_user_id: filter.userId, from_device_id: filter.deviceId, note });
  return refused;
}

module.exports = { saveAll, settle, holdAll, marksOf, decide, refuseHeld };
