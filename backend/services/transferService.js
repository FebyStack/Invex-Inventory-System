// Transfers: what somebody may see and do, and every step that needs a connection. Sending and receiving are records
// (services/records/transferSend, transferReceive). Between the two the pieces are at neither site: `bring` puts them in one.
const countModel = require('../models/countModel');
const transferModel = require('../models/transferModel');
const labelModel = require('../models/labelModel');
const activityLogModel = require('../models/activityLogModel');
const productModel = require('../models/productModel');
const stockModel = require('../src/models/stockModel');
const { can, everySite } = require('../src/utils/capabilities');
const { seesSite } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const notificationService = require('./notificationService');
const transferReminder = require('./transferReminder');
const { putBack, used } = require('./putBack');
const { readable } = require('./recordService');
const { readItems, readText, invalid } = require('./records/stock');

const DAY = 24 * 60 * 60_000;
const OUTCOMES = ['found', 'returned', 'lost'];
const ON_THE_WAY = ['in_transit', 'cancelling'];

// Why a transfer in this state cannot take the step somebody asked for.
const WHY_NOT = {
  requested: ['NOT_SENT', 'This transfer is only asked for. Nothing was sent yet.'],
  declined: ['TRANSFER_DECLINED', 'This request was declined.'],
  in_transit: ['ALREADY_SENT', 'This transfer is already on its way.'],
  short: ['ALREADY_RECEIVED', 'Someone already received this transfer.'],
  received: ['ALREADY_RECEIVED', 'Someone already received this transfer.'],
  cancelling: ['TRANSFER_CANCELLED', 'This transfer was cancelled.'],
  cancelled: ['TRANSFER_CANCELLED', 'This transfer was cancelled.'],
  reversed: ['ALREADY_REVERSED', 'This transfer was already taken back.'],
};
const wrongState = ({ status }) => new HttpError(409, WHY_NOT[status][1], { code: WHY_NOT[status][0] });
const notFound = () => new HttpError(404, 'Transfer not found.', { code: 'TRANSFER_NOT_FOUND' });

// ---------------------------------------------------------------- reading

/**
 * What this person may do now, for the buttons. On a shared device nobody is known yet: what any of its people could do. The
 * steps themselves check it again.
 */
function actionsOf(user, t) {
  const device = Boolean(user.device);
  const manage = device || can(user.role, 'transfers.manage');
  if (!can(user.role, 'transfers.move')) return [];
  const [from, to] = [seesSite(user, t.from.id), seesSite(user, t.to.id)];
  const is = (id) => !device && user.id === id;
  const senders = [t.sent_by_id, ...t.also_sent];
  const sender = senders.includes(null) || senders.some(is);
  return Object.entries({
    send: t.status === 'requested' && from && !is(t.requested_by_id),
    decline: t.status === 'requested' && from,
    withdraw: t.status === 'requested' && (manage || is(t.requested_by_id)),
    receive: t.status === 'in_transit' && to && !sender,
    override: t.status === 'in_transit' && to && sender && manage,
    cancel: t.status === 'in_transit' && manage,
    confirm_back: t.status === 'cancelling' && from,
    resolve: t.status === 'short' && manage,
    reverse: t.status === 'received' && manage && !t.reversal_of && t.items.some((i) => i.received > 0 || i.outcome === 'found'),
  }).filter(([, may]) => may).map(([action]) => action);
}

/** What happened to it, oldest first. `handed_by`: who handed the record over for them. */
function timelineOf(t) {
  const step = (what, at, by, on = null, reason = null, product_name = null, handed_by = null) => at && { what, by, at, device: on, reason, product_name, handed_by };
  const stopped = t.status === 'declined' ? 'declined' : t.sent_at ? 'cancelled' : 'withdrawn';
  return [
    step('requested', t.requested_at, t.requested_by, t.requested_device),
    step('sent', t.sent_at, t.sent_by, t.sent_device, null, null, t.sending_handed_by),
    step(stopped, t.stopped_at, t.stopped_by, t.stopped_device, t.stop_reason),
    step('confirmed_back', t.back_at, t.back_by, t.back_device),
    step('received', t.received_at, t.received_by, t.received_device, t.override_reason, null, t.receipt_handed_by),
    ...t.items.map((i) => step(i.outcome, i.resolved_at && new Date(i.resolved_at), i.resolved_by, null, null, i.product_name)),
    step('reversed', t.reversed_at, t.reversed_name, t.reversed_device, t.reverse_reason),
  ].filter(Boolean).sort((a, b) => a.at - b.at);
}

/** May this person know how much was sent? Whoever can count it, so who works at every site too, only once it was counted. */
const seesNumbers = (user, t) => (user.location_id === t.from.id && !everySite(user)) || Boolean(t.received_at);

/** A transfer as the API shows it. `asked`: somebody who works at every site wants the number before the count. */
function show(user, t, asked = false) {
  const hidden = Boolean(t.sent_at) && !asked && !seesNumbers(user, t);
  // Asked for but not sent: nothing to count, so it is not on the list of who receives (nor in the snapshot).
  const items = readable(user, t.from.id, t.items.filter((i) => !hidden || i.sent !== null).map(({ resolved_by, resolved_at, lots, ...i }) => ({
    ...i, ...(lots && { lots: hidden ? null : lots }), requested: hidden ? null : i.requested, sent: hidden ? null : i.sent, missing: i.received === null ? null : i.sent - i.received,
  })));
  const away = (i) => (ON_THE_WAY.includes(t.status) ? i.sent : t.status === 'short' && !i.outcome ? i.sent - i.received : 0);
  return {
    id: t.id, status: t.status, from: t.from, to: t.to, note: t.note,
    requested_by: t.requested_by, requested_by_id: t.requested_by_id, requested_at: t.requested_at,
    sent_by: t.sent_by, sent_by_id: t.sent_by_id, sending_handed_by: t.sending_handed_by, sent_at: t.sent_at,
    received_by: t.received_by, received_by_id: t.received_by_id, receipt_handed_by: t.receipt_handed_by, received_at: t.received_at,
    reversal_of: t.reversal_of, reversed_by: t.reversed_by,
    late: t.status === 'in_transit' && Date.now() - t.sent_at >= DAY,
    on_the_way: hidden || items.some((i) => i.too_many) ? null : t.items.reduce((sum, i) => sum + away(i), 0),
    items, actions: actionsOf(user, t),
  };
}

const list = async (user, filter, page) => {
  const { total, data } = await transferModel.list(filter, page);
  return { total, data: data.map((t) => show(user, t)) };
};

/** The same for a file, each item with its `lots`: null for who may not know the numbers. */
const forExport = async (user, filter, limit) => (await transferModel.forExport(filter, limit)).map((t) => show(user, t));

async function get(user, id, asked) {
  const t = await transferModel.get(id);
  if (!t || !seesSite(user, t.from.id, t.to.id)) throw notFound();
  return { ...show(user, t, asked), timeline: timelineOf(t) };
}

/** How many wait for this person. Who works at every site has only the ones that nobody else can decide. */
const toDo = (user, locationId) => (everySite(user) ? transferModel.waitingForAdmin(locationId) : transferModel.waitingAt(locationId));

// ---------------------------------------------------------------- moving the pieces

const moved = (type, row, batch_id, quantity) => ({
  type, product_id: row.product_id, quantity,
  // Pieces that were in no lot: a product that tracks expiry has rules for them (fn_sync_batches), another one no lots at all.
  lots: batch_id ? [{ batch_id, quantity: type === 'IN' ? quantity : -quantity }] : row.track_expiry ? null : [],
});

/** Locks the stock of what is in `parts` at these sites. The catalog goes first: a deleted product may come back. */
async function lockProducts(client, parts, sites) {
  const ids = [...new Set(parts.map(({ row }) => row.product_id))];
  await productModel.lockIfDeleted(client, ids);
  await stockModel.lockStock(client, ids, sites);
}

/**
 * Puts pieces of a transfer in the stock of one of its sites: in the lot they were in there (hidden meanwhile, it shows again),
 * unless its date was corrected since; else in the one with their name and date, made when it is new. `parts`: [{ row
 * (transferModel.lots), pieces }]; notes the lot in `row[lot]`: `to_batch_id` at the receiving site, `batch_id` back at the sending
 * one. `at`: when that was, for the counts of both sites (countModel.askAgain);
 * without it now, once nobody else can count these products. Returns the names of deleted products that are in
 * Products again (productModel.bringBack). The caller holds the transfer `t`.
 */
async function bring(client, t, locationId, parts, lot, userId, at) {
  await lockProducts(client, parts, [locationId]);
  for (const { row } of parts) {
    const name = row.lot ?? (row.track_expiry ? 'No date' : null);
    if (name) {
      row[lot] = (await client.query(
        `SELECT COALESCE((SELECT id FROM invex.product_batches WHERE id = $5 AND expiry_date IS NOT DISTINCT FROM $4::date), invex.fn_lot_for($1, $2, $3, $4)) AS id`,
        [row.product_id, locationId, name, row.expiry, row[lot]])).rows[0].id;
    }
  }
  await putBack(client, { location_id: locationId }, parts.map(({ row, pieces }) => moved('OUT', row, row[lot], pieces)));
  await countModel.askAgain(client, t, { site: locationId, parts: sums(parts), at: at ?? new Date() });
  return productModel.bringBack(client, parts.map(({ row }) => row), locationId, userId);
}

/** How many pieces of each product: [{ product_id, pieces }]. */
function sums(parts) {
  const sum = new Map();
  for (const { row, pieces } of parts) sum.set(row.product_id, (sum.get(row.product_id) ?? 0) + pieces);
  return [...sum].map(([product_id, pieces]) => ({ product_id, pieces }));
}

const boxes = (parts, lot) => parts.filter(({ row }) => row.label_id).map(({ row, pieces }) => ({ id: row.label_id, batch_id: row[lot], pieces }));

// ---------------------------------------------------------------- the steps

/** A reason somebody has to give. */
function requireReason(value, message) {
  const reason = readText(value, 500, 'The reason');
  if (!reason) throw new HttpError(400, message, { code: 'REASON_REQUIRED' });
  return reason;
}

const log = (client, user, action, id, locationId, details) => activityLogModel.insertLog(client, {
  user_id: user.id, action, entity_type: 'transfers', entity_id: id, location_id: locationId, details: details && JSON.stringify(details) });

/**
 * Runs one step on a transfer that this person can see, while nobody else can change it, and answers how it is then, with `back`:
 * the names of deleted products that are in Products again (bring). `work` returns { id?, details?, back?, alert? } or nothing.
 */
async function change(user, id, action, work) {
  const done = await withTransaction(async (client) => {
    const t = await transferModel.lock(client, id);
    if (!t || !seesSite(user, t.from_location_id, t.to_location_id)) throw notFound();
    const result = await work(client, t);
    await log(client, user, action, id, t.from_location_id, result?.details);
    return result;
  });
  notificationService.requestScan();
  if (done?.alert) void transferReminder.tellStopped(id, done.alert, user);
  return { ...await get(user, done?.id ?? id), ...(done?.back?.length && { back: done.back }) };
}

const requireSender = (user, t) => {
  if (!seesSite(user, t.from_location_id)) {
    throw new HttpError(403, 'Only someone at the site it comes from can do this.', { code: 'LOCATION_FORBIDDEN' });
  }
};
const stopped = (user, reason) => ({ stopped_by: user.id, stopped_device_id: user.device?.id ?? null, stopped_at: new Date(), stop_reason: reason });

async function request(user, body, toSite) {
  const from = toId(body.from_location_id);
  const note = readText(body.note, 500, 'The note');
  const quantities = new Map();
  for (const { product_id, quantity } of readItems(body)) quantities.set(product_id, (quantities.get(product_id) ?? 0) + quantity);
  const id = await withTransaction(async (client) => {
    await requireSites(client, from, toSite);
    const { rowCount } = await client.query('SELECT 1 FROM invex.products WHERE id = ANY($1::int[]) AND NOT is_deleted ORDER BY id FOR SHARE', [[...quantities.keys()]]);
    if (rowCount < quantities.size) throw new HttpError(409, 'A product on this list was deleted. Take it off the list.', { code: 'PRODUCT_NOT_FOUND' });
    const added = await transferModel.insert(client, {
      from_location_id: from, to_location_id: toSite, status: 'requested', note, requested_by: user.id, requested_device_id: user.device?.id ?? null, requested_at: new Date() });
    await transferModel.saveItems(client, added, 'requested', [...quantities].map(([product_id, quantity]) => ({ product_id, quantity })));
    await log(client, user, 'REQUEST_TRANSFER', added, toSite, { itemCount: quantities.size });
    return added;
  });
  return get(user, id);
}

/** Refuses a transfer that is not between two different sites that are in use. They cannot be deleted until it is saved. */
async function requireSites(client, from, to) {
  const { rowCount } = await client.query('SELECT 1 FROM invex.locations WHERE id IN ($1, $2) AND NOT is_deleted ORDER BY id FOR SHARE', [from, to]);
  if (rowCount !== 2) throw new HttpError(400, 'Choose two different sites.', { code: 'INVALID_SITE' });
}

const decline = (user, id, body) => {
  const reason = readText(body.reason, 500, 'The reason');
  return change(user, id, 'DECLINE_TRANSFER', async (client, t) => {
    requireSender(user, t);
    if (t.status !== 'requested') throw wrongState(t);
    await transferModel.update(client, t.id, { status: 'declined', ...stopped(user, reason) });
    return { alert: await transferReminder.stopped(client, t, 'declined', reason) };
  });
};

const withdraw = (user, id, body) => {
  const reason = readText(body.reason, 500, 'The reason');
  return change(user, id, 'WITHDRAW_TRANSFER', async (client, t) => {
    if (user.id !== t.requested_by && !can(user.role, 'transfers.manage')) {
      throw new HttpError(403, 'Only the person who asked, or an admin, can take this back.', { code: 'NOT_YOURS' });
    }
    if (t.status !== 'requested') throw wrongState(t);
    await transferModel.update(client, t.id, { status: 'cancelled', ...stopped(user, reason) });
    return user.id === t.requested_by ? undefined : { alert: await transferReminder.stopped(client, t, 'withdrawn', reason) };
  });
};

const cancel = async (user, id, body) => {
  const reason = requireReason(body.reason, 'Say why you cancel this transfer.');
  return change(user, id, 'CANCEL_TRANSFER', async (client, t) => {
    if (t.status !== 'in_transit') throw wrongState(t);
    await transferModel.update(client, t.id, { status: 'cancelling', ...stopped(user, reason) });
    return { details: { reason }, alert: await transferReminder.stopped(client, t, 'cancelled', reason) };
  });
};

/** Someone at the sending site has the stock of a cancelled transfer in front of them. */
const confirmBack = (user, id) => change(user, id, 'CONFIRM_TRANSFER_BACK', async (client, t) => {
  requireSender(user, t);
  if (t.status === 'cancelled') throw wrongState(t);
  if (t.status !== 'cancelling') throw new HttpError(409, 'This transfer is not being cancelled.', { code: 'NOT_CANCELLING' });
  const parts = (await transferModel.lots(client, t.id)).map((row) => ({ row, pieces: row.sent }));
  const back = await bring(client, t, t.from_location_id, parts, 'batch_id', user.id);
  await labelModel.arrive(client, boxes(parts, 'batch_id'), t.from_location_id);
  await transferModel.update(client, t.id, { status: 'cancelled', back_by: user.id, back_device_id: user.device?.id ?? null, back_at: new Date() });
  return { back };
});

/** Says what became of missing pieces: `items` [{ product_id, outcome }]. The last one closes the transfer. */
async function resolve(user, id, { items }) {
  if (!Array.isArray(items) || !items.length || items.length > 100) throw invalid('Say what happened to at least one product.');
  const outcomes = new Map();
  items.forEach((raw, item) => {
    const product_id = toId(raw?.product_id);
    if (!product_id || !OUTCOMES.includes(raw.outcome) || outcomes.has(product_id)) throw invalid('Choose found, returned or lost, once for each product.', item);
    outcomes.set(product_id, raw.outcome);
  });
  return change(user, id, 'RESOLVE_TRANSFER', async (client, t) => {
    const done = (name) => new HttpError(409, `Nothing of ${name} is missing any more.`, { code: 'ALREADY_RESOLVED' });
    if (t.status === 'received') throw done('this transfer');
    if (t.status !== 'short') throw wrongState(t);
    const all = await transferModel.sentItems(client, t.id);
    const open = all.filter((i) => i.received < i.sent && !i.missing_outcome);
    for (const product_id of outcomes.keys()) {
      if (!open.some((i) => i.product_id === product_id)) throw done(all.find((i) => i.product_id === product_id)?.name ?? 'this product');
    }
    const parts = (await transferModel.lots(client, t.id)).filter((row) => outcomes.has(row.product_id) && row.received < row.sent)
      .map((row) => ({ row, pieces: row.sent - row.received }));
    await lockProducts(client, parts, [t.from_location_id, t.to_location_id]);
    const [found, returned, lost] = OUTCOMES.map((outcome) => parts.filter(({ row }) => outcomes.get(row.product_id) === outcome));
    // A box of which something arrived is at the receiving site already; one of which nothing did goes where its pieces go.
    const closed = (some) => some.filter(({ row }) => !row.received);
    const back = await bring(client, t, t.to_location_id, found, 'to_batch_id', user.id);
    if (found.length) {
      await transferModel.noteArrived(client, found.map(({ row }) => row));
      await labelModel.arrive(client, boxes(closed(found), 'to_batch_id'), t.to_location_id);
      await labelModel.putBack(client, found.filter(({ row }) => row.received && row.label_id).map(({ row, pieces }) => ({ id: row.label_id, quantity: pieces })), t.to_location_id);
    }
    back.push(...await bring(client, t, t.from_location_id, returned, 'batch_id', user.id));
    await labelModel.arrive(client, [...boxes(closed(returned), 'batch_id'), ...boxes(closed(lost), 'batch_id').map((box) => ({ ...box, pieces: 0 }))], t.from_location_id);
    for (const i of open) if (outcomes.has(i.product_id)) await transferModel.resolveItem(client, i.id, outcomes.get(i.product_id), user.id);
    if (outcomes.size === open.length) await transferModel.update(client, t.id, { status: 'received' });
    return { details: { items: Object.fromEntries(outcomes) }, back };
  });
}

/** Takes a received transfer back, as a transfer of its own: what arrived goes to the lots it came from. */
async function reverse(user, id, body) {
  const reason = requireReason(body.reason, 'Say why you take this transfer back.');
  return change(user, id, 'REVERSE_TRANSFER', async (client, t) => {
    if (t.reversal_of) throw new HttpError(409, 'This transfer took another one back. Send the stock again instead.', { code: 'CANNOT_REVERSE' });
    if (t.status !== 'received') throw wrongState(t);
    const sent = await transferModel.sentItems(client, t.id);
    const outcomes = new Map(sent.map((i) => [i.product_id, i.missing_outcome]));
    const parts = (await transferModel.lots(client, t.id))
      .map((row) => ({ row, pieces: outcomes.get(row.product_id) === 'found' ? row.sent : row.received })).filter((part) => part.pieces);
    if (!parts.length) throw new HttpError(409, 'Nothing of this transfer arrived.', { code: 'CANNOT_REVERSE' });
    await lockProducts(client, parts, [t.from_location_id, t.to_location_id]);
    for (const { product_id, name } of sent.filter((i) => parts.some(({ row }) => row.product_id === i.product_id))) { // its pieces may be among those that the count found, or missed
      if (await countModel.waits(client, product_id, t.to_location_id)) {
        throw new HttpError(409, `A count of ${name} at ${t.to.name} waits for an admin. Decide that one first.`, { code: 'COUNT_WAITING', product_id });
      }
    }
    await putBack(client, { location_id: t.to_location_id, at: t.received_at }, parts.map(({ row, pieces }) => moved('IN', row, row.to_batch_id, pieces)));
    const back = await bring(client, t, t.from_location_id, parts, 'batch_id', user.id);
    const labelled = boxes(parts, 'batch_id');
    if (!await labelModel.allThere(client, labelled, t.to_location_id)) throw used();
    await labelModel.arrive(client, labelled, t.from_location_id);

    const [now, device] = [new Date(), user.device?.id ?? null];
    const added = await transferModel.insert(client, {
      from_location_id: t.to_location_id, to_location_id: t.from_location_id, status: 'received', reversal_of: t.id, override_by: user.id, override_reason: reason,
      sent_by: user.id, sent_device_id: device, sent_at: now, received_by: user.id, received_device_id: device, received_at: now });
    const items = sums(parts).map(({ product_id, pieces }) => ({ product_id, quantity: pieces }));
    await transferModel.saveItems(client, added, 'sent', items);
    await transferModel.saveReceived(client, added, items);
    await transferModel.saveLots(client, added, parts.map(({ row, pieces }) => (
      { ...row, batch_id: row.to_batch_id, to_batch_id: row.batch_id, sent: pieces, received: pieces })));
    await transferModel.update(client, t.id, { status: 'reversed' });
    return { id: added, details: { reason, reversal: added }, back };
  });
}

module.exports = { list, forExport, get, toDo, request, decline, withdraw, cancel, confirmBack, resolve, reverse, bring, boxes, requireSites, wrongState, notFound };
