// What the kinds of record share: reading the items, the stock of one site by lot, moving pieces and saving an order.
const { HttpError } = require('../../src/utils/transaction');
const { toId } = require('../../src/utils/ids');
const { parseCode } = require('../../src/utils/barcode');
const stockModel = require('../../src/models/stockModel');
const labelModel = require('../../models/labelModel');
const productModel = require('../../models/productModel');
const { MAX_ITEMS } = require('./fields');

const MAX_QUANTITY = 100_000;

// Kept apart from INVALID_RECORD: held alone, the rest can still be applied.
const tooMany = (item) => new HttpError(400, 'One record can have at most 100,000 pieces. Save the rest in a new one.', { code: 'TOO_MANY_PIECES', item });
const invalid = (message, item) => new HttpError(400, message, { code: 'INVALID_RECORD', item });

/** A text of at most `max` characters, or null when there is none. */
const readText = (value, max, what, item) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim().length > max) throw invalid(`${what} must be text of at most ${max} characters.`, item);
  return value.trim() || null;
};

/**
 * The items of a record; `more(raw, item)` reads the fields of one kind. The same item twice is added up. With `boxes` an item
 * with a label is that whole box: its quantity is not read (0), and the same one twice stays two items. With `none` there may
 * be no items.
 */
function readItems(data, more = () => ({}), { boxes = false, none = false } = {}) {
  if (!Array.isArray(data?.items) || (!data.items.length && !none)) throw invalid('Add at least one item.');
  if (data.items.length > MAX_ITEMS) throw invalid(`Save at most ${MAX_ITEMS} items at a time.`);
  const items = new Map();
  let total = 0;
  data.items.forEach((raw, item) => {
    const product_id = toId(raw?.product_id);
    if (!product_id) throw invalid('Choose a product.', item);
    const label_code = labelModel.readCode(raw.label_code);
    if (raw.label_code && !label_code) throw invalid('This is not the code of a label.', item);
    const box = boxes && label_code;
    const quantity = box ? 0 : raw.quantity;
    if (!box && (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY)) {
      throw invalid('Quantity must be a whole number from 1 to 100,000.', item);
    }
    total += quantity;
    if (total > MAX_QUANTITY) throw tooMany(item);
    const pack_size = raw.pack_size ?? null;
    if (pack_size !== null && !(raw.code && Number.isInteger(pack_size) && pack_size > 0 && pack_size <= MAX_QUANTITY)) {
      throw invalid('How many are in the pack must be a whole number from 1 to 100,000, with the code of the pack.', item);
    }
    const chosen = raw.chosen ?? false;
    if (typeof chosen !== 'boolean') throw invalid('Whether the product was chosen must be true or false.', item);
    const line = {
      product_id, lot: readText(raw.lot, 50, 'The lot', item), code: readText(raw.code, 500, 'The code', item), pack_size, chosen, label_code, ...more(raw, item),
    };
    const key = JSON.stringify({ ...line, lot: line.lot?.toLowerCase(), box: box && item });
    if (items.has(key)) items.get(key).quantity += quantity;
    else items.set(key, { ...line, item, quantity });
  });
  return [...items.values()];
}

/**
 * Locks the stock of these items at one site and reads it: a Map of product id → { id, name, sku, track_expiry, is_controlled, on_hand,
 * taken: 0, reported: 0, lots }. `lots` is first-expiring first and ends with the pieces that are in no lot (id null).
 * In a `held` record that an admin applies, a product may be deleted: what was moved then still counts.
 */
async function openStock(client, locationId, items, mode) {
  const ids = [...new Set(items.map((line) => line.product_id))];
  const read = async () => {
    const { rows: products } = await client.query(
      `SELECT id, invex.fn_product_label(name, strength) AS name, sku, track_expiry, is_controlled, is_deleted FROM invex.products
        WHERE id = ANY($1::int[]) AND (NOT is_deleted OR $2)`, [ids, mode === 'held']);
    const gone = items.find((line) => !products.some((p) => p.id === line.product_id));
    if (gone) {
      throw new HttpError(409, 'This product was deleted. Take it off the list.',
        { code: 'PRODUCT_NOT_FOUND', item: gone.item, product_id: gone.product_id });
    }
    return products;
  };
  if (mode === 'held') await productModel.lockIfDeleted(client, ids);
  // A deleted product gets no stock row by itself, and this site may never have had it.
  await client.query('INSERT INTO invex.product_stock (product_id, location_id, quantity) SELECT id, $2, 0 FROM unnest($1::int[]) AS id ORDER BY id ON CONFLICT DO NOTHING',
    [(await read()).filter((p) => p.is_deleted).map((p) => p.id), locationId]);
  const rows = await stockModel.lockStock(client, ids, [locationId]);
  // Again: while this waited for the stock, somebody may have deleted or changed a product.
  const stock = new Map((await read()).map((p) => [p.id, { ...p, on_hand: 0, taken: 0, reported: 0, lots: [] }]));
  for (const row of rows) stock.get(row.product_id).on_hand = row.quantity;
  const { rows: lots } = await client.query(
    `SELECT id, product_id, batch_no AS lot, expiry_date::text AS expiry, quantity FROM invex.product_batches
      WHERE product_id = ANY($1::int[]) AND location_id = $2 AND NOT is_deleted ORDER BY expiry_date, id FOR UPDATE`, [ids, locationId]);
  for (const { product_id, ...lot } of lots) stock.get(product_id).lots.push(lot);
  for (const p of stock.values()) p.lots.push({ id: null, lot: null, expiry: null, quantity: Math.max(0, p.on_hand - pieces(p.lots)) });
  return stock;
}

/** Locks the labels of these items and sets `line.label`. One that is not known, or of another product, is refused. */
async function openLabels(client, items) {
  const labelled = items.filter((line) => line.label_code);
  const found = labelled.length ? await labelModel.lock(client, labelled.map((line) => line.label_code)) : [];
  for (const line of labelled) {
    line.label = found.find((label) => label.code === line.label_code);
    if (!line.label) throw labelError(line, 'LABEL_UNKNOWN', 'Invex does not know this label.');
    if (line.label.product_id !== line.product_id) throw labelError(line, 'LABEL_PRODUCT', `This is a label of ${line.label.product_name}.`);
  }
}
const labelError = ({ item, product_id, label_code }, code, message, extra) => new HttpError(409, message, { code, item, product_id, label_code, ...extra });

const onItsWay = (line) => labelError(line, 'LABEL_IN_TRANSIT', `This box is on its way to ${line.label.going_to}.`, { location_name: line.label.going_to });

/** Somebody said how many are inside this barcode: an admin compares it with the box. */
const packSizeReview = (product_id, { id, code }, pack_size) => ({ kind: 'pack_size', product_id, details: { barcode_id: id, code, pack_size } });

/**
 * Somebody said how many are inside this barcode. The first answer is saved; another number than the saved one goes next to the first
 * one in the review that waits, with who said it, or into a review of its own. Returns the new review, or none.
 */
async function sayPackSize(client, barcode, size, user) {
  const { rowCount } = await client.query('UPDATE invex.product_barcodes SET pack_size = $2 WHERE id = $1 AND pack_size IS NULL', [barcode.id, size]);
  if (rowCount) return [packSizeReview(barcode.product_id, barcode, size)];
  const { rows: [now] } = await client.query('SELECT pack_size FROM invex.product_barcodes WHERE id = $1', [barcode.id]);
  if (!now || now.pack_size === size) return [];
  const review = packSizeReview(barcode.product_id, barcode, size);
  const { rows: [waiting] } = await client.query(
    `SELECT id, details FROM invex.stock_reviews WHERE kind = 'pack_size' AND status = 'waiting' AND product_id = $1 AND details->>'barcode_id' = $2::text
      ORDER BY id DESC LIMIT 1 FOR UPDATE`, [barcode.product_id, barcode.id]);
  if (!waiting) return [{ ...review, details: { ...review.details, saved: now.pack_size } }];
  if (![waiting.details, ...(waiting.details.others ?? [])].some((said) => said.pack_size === size)) {
    await client.query(
      `UPDATE invex.stock_reviews SET details = details || jsonb_build_object('others', COALESCE(details->'others', '[]') || jsonb_strip_nulls(jsonb_build_object(
         'pack_size', $2::int, 'made_by', (SELECT COALESCE(NULLIF(full_name, ''), username) FROM invex.users WHERE id = $3),
         'device', (SELECT name FROM invex.devices WHERE id = $4 AND $3::int IS NULL)))) WHERE id = $1`, [waiting.id, size, user.id, user.device?.id]);
  }
  return [];
}

/**
 * What the scanned codes say about these items. A controlled product needs one of its own, or a label: `live` it is refused without,
 * later it is asked about (the reviews returned). A code that is on several products is its own only when somebody `chosen` it. A code
 * that is only on another product is asked about too. And how many are in a pack is saved (sayPackSize).
 */
async function readCodes(client, items, stock, live, user) {
  const codes = new Map(items.filter((line) => line.code).map((line) => [line, parseCode(line.code).code]));
  const { rows } = codes.size ? await client.query(
    `SELECT b.id, b.code, b.product_id, b.pack_size, invex.fn_product_label(p.name, p.strength) AS name
       FROM invex.product_barcodes b JOIN invex.products p ON p.id = b.product_id WHERE b.code = ANY($1::text[]) ORDER BY b.id`, [[...codes.values()]]) : { rows: [] };
  const own = (line) => rows.find((b) => b.code === codes.get(line) && b.product_id === line.product_id);
  /** The names of the other products with the code of this line. */
  const others = (line) => rows.filter((b) => b.code === codes.get(line) && b.product_id !== line.product_id).map((b) => b.name);

  const missing = items.filter((line) => stock.get(line.product_id).is_controlled && !line.label && !(own(line) && (line.chosen || !others(line).length)));
  if (live && missing.length) {
    const [line] = missing;
    const { name } = stock.get(line.product_id);
    throw new HttpError(409, own(line) ? `The barcode of ${name} is also on ${others(line).join(' and ')}. Take ${name} off the list, scan it again and choose which one it is.`
      : `Scan the barcode of ${name}.`, { code: 'BARCODE_REQUIRED', item: line.item, product_id: line.product_id });
  }
  const reviews = items.filter((line) => missing.includes(line) || (!own(line) && others(line).length)).map((line) => ({
    kind: !own(line) && others(line).length ? 'other_product' : 'no_barcode', product_id: line.product_id, quantity: line.quantity,
    ...(others(line).length && { details: { products: others(line) } }),
  }));
  for (const barcode of rows) {
    const said = new Set(items.filter((line) => line.pack_size && own(line) === barcode).map((line) => line.pack_size));
    for (const size of said) reviews.push(...await sayPackSize(client, barcode, size, user));
  }
  return reviews;
}

const pieces = (lots) => lots.reduce((sum, lot) => sum + lot.quantity, 0);

/** The lots of that name, whatever the capitals; the exact spelling first. */
const lotsNamed = (product, name) => product.lots.filter((l) => l.lot?.toLowerCase() === name.toLowerCase())
  .sort((a, b) => (b.lot === name) - (a.lot === name));

/** Moves pieces in (sign 1) or out (-1) of one site, and of their lots. `lines`: [{ product_id, batch_id, quantity }]. */
async function movePieces(client, lines, locationId, sign) {
  const json = JSON.stringify(lines);
  await client.query(
    `UPDATE invex.product_stock s SET quantity = s.quantity + $3 * x.quantity, last_updated = CURRENT_TIMESTAMP
       FROM (SELECT product_id, sum(quantity)::int AS quantity FROM jsonb_to_recordset($1::jsonb) AS l(product_id int, quantity int)
              GROUP BY 1) x
      WHERE s.product_id = x.product_id AND s.location_id = $2 AND x.quantity > 0`, [json, locationId, sign]);
  await client.query(
    `UPDATE invex.product_batches b SET quantity = b.quantity + $2 * x.quantity
       FROM (SELECT batch_id, sum(quantity)::int AS quantity FROM jsonb_to_recordset($1::jsonb) AS l(batch_id int, quantity int)
              GROUP BY 1) x
      WHERE b.id = x.batch_id`, [json, sign]);
}

/**
 * Saves one IN or OUT order with its lines. `lines`: [{ product_id, batch_id, label_id, quantity, short }].
 * Returns { id, reference_no }.
 */
async function insertOrder(client, type, { user, record, mode, stock, lines }) {
  const sites = type === 'IN' ? [null, record.location_id] : [record.location_id, null];
  const { rows: [{ id }] } = await client.query(`SELECT nextval('invex.orders_id_seq')::int AS id`);
  // e.g. OUT-P-00012+2-00031: the first product's code, how many more products, the order id.
  const products = new Set(lines.map((line) => line.product_id));
  const code = stock.get(lines[0].product_id).sku.replace(/[^A-Z0-9-]/gi, '').toUpperCase();
  const reference_no = `${type}-${code}${products.size > 1 ? `+${products.size - 1}` : ''}-${String(id).padStart(5, '0')}`.slice(0, 50);
  await client.query(
    `INSERT INTO invex.orders (id, order_type, source_location_id, destination_location_id, user_id, device_id, reference_no, reason, notes,
                               order_date, made_at, saved_offline)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz::timestamp, $10::timestamptz, $11)`,
    [id, type, ...sites, user.id, user.device?.id, reference_no, record.data.reason, record.data.note, record.made_at, mode !== 'live']);

  await client.query(
    `INSERT INTO invex.order_items (order_id, product_id, batch_id, label_id, quantity, short_quantity, unit_price)
     SELECT $1, x.product_id, x.batch_id, x.label_id, x.quantity, x.short, p.unit_price
       FROM ROWS FROM (jsonb_to_recordset($2::jsonb) AS (product_id int, batch_id int, label_id int, quantity int, short int)) WITH ORDINALITY
            AS x(product_id, batch_id, label_id, quantity, short, n)
       JOIN invex.products p ON p.id = x.product_id ORDER BY x.n`, [id, JSON.stringify(lines)]);
  return { id, reference_no };
}

/** The same, and moves the stock and the lots with it. The caller holds the stock rows (openStock). */
async function saveOrder(client, type, order) {
  const saved = await insertOrder(client, type, order);
  await movePieces(client, order.lines, order.record.location_id, type === 'IN' ? 1 : -1);
  return saved;
}

/**
 * Writes down pieces that came in just now without a record that somebody made of them (an import, a first stock): one delivery by `user`
 * for each site, with this note. The caller holds the stock rows. `lines`: [{ location_id, product_id, batch_id,
 * quantity }], `products`: a Map of id → { sku }. Returns [{ kind, id, reference_no, location_id, items }].
 */
async function deliver(client, user, note, lines, products) {
  const made_at = new Date().toISOString();
  const records = [];
  for (const location_id of new Set(lines.map((line) => line.location_id))) {
    const here = lines.filter((line) => line.location_id === location_id && line.quantity > 0)
      .map(({ product_id, batch_id, quantity }) => ({ product_id, batch_id, label_id: null, quantity, short: 0 }));
    if (!here.length) continue;
    const { id, reference_no } = await insertOrder(client, 'IN', { user, record: { location_id, made_at, data: { note } }, mode: 'live', stock: products, lines: here });
    records.push({ kind: 'stock_in', id: String(id), reference_no, location_id, items: here.length });
  }
  return records;
}

/** 2027-01-31 → 31 Jan 2027, for messages. A lot may have no date yet. */
const showDate = (ymd) => (ymd ? new Date(`${ymd}T00:00:00Z`)
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'no date');

const shown = ({ lot, expiry, quantity }) => ({ lot, expiry, quantity });

module.exports = {
  MAX_QUANTITY, invalid, tooMany, readText, readItems, openStock, openLabels, labelError, onItsWay, packSizeReview, readCodes, pieces, lotsNamed, movePieces, saveOrder, deliver,
  showDate, shown,
};
