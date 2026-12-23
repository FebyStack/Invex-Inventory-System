// What the kinds of record share: reading the items, the stock of one site by lot, moving pieces and saving an order.
const { HttpError } = require('../../src/utils/transaction');
const { toId } = require('../../src/utils/ids');
const { parseCode } = require('../../src/utils/barcode');
const stockModel = require('../../src/models/stockModel');
const labelModel = require('../../models/labelModel');

const MAX_ITEMS = 100;
const MAX_QUANTITY = 100_000;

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
    const pack_size = raw.pack_size ?? null;
    if (pack_size !== null && !(raw.code && Number.isInteger(pack_size) && pack_size > 0 && pack_size <= MAX_QUANTITY)) {
      throw invalid('How many are in the pack must be a whole number from 1 to 100,000, with the code of the pack.', item);
    }
    const line = {
      product_id, lot: readText(raw.lot, 50, 'The lot', item), code: readText(raw.code, 500, 'The code', item), pack_size, label_code, ...more(raw, item),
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
 */
async function openStock(client, locationId, items) {
  const ids = [...new Set(items.map((line) => line.product_id))];
  const { rows: products } = await client.query(
    'SELECT id, invex.fn_product_label(name, strength) AS name, sku, track_expiry, is_controlled FROM invex.active_products WHERE id = ANY($1::int[])', [ids]);
  const stock = new Map(products.map((p) => [p.id, { ...p, on_hand: 0, taken: 0, reported: 0, lots: [] }]));
  const gone = items.find((line) => !stock.has(line.product_id));
  if (gone) {
    throw new HttpError(409, 'This product was deleted. Take it off the list.',
      { code: 'PRODUCT_NOT_FOUND', item: gone.item, product_id: gone.product_id });
  }
  for (const row of await stockModel.lockStock(client, ids, [locationId])) stock.get(row.product_id).on_hand = row.quantity;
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

/**
 * What the scanned codes say about these items. A controlled product needs one of its own, or a label: `live` it is refused without,
 * later it is asked about (the reviews returned). And how many are in a pack is saved, if nobody had said so yet.
 */
async function readCodes(client, items, stock, live) {
  const codes = new Map(items.filter((line) => line.code).map((line) => [line, parseCode(line.code).code]));
  const { rows } = codes.size ? await client.query(
    'SELECT id, code, product_id, pack_size FROM invex.product_barcodes WHERE code = ANY($1::text[]) ORDER BY id', [[...codes.values()]]) : { rows: [] };
  const own = (line) => rows.find((b) => b.code === codes.get(line) && b.product_id === line.product_id);

  const missing = items.filter((line) => stock.get(line.product_id).is_controlled && !line.label && !own(line));
  if (live && missing.length) {
    const [{ item, product_id }] = missing;
    throw new HttpError(409, `Scan the barcode of ${stock.get(product_id).name}.`, { code: 'BARCODE_REQUIRED', item, product_id });
  }
  for (const barcode of rows) {
    const size = barcode.pack_size === null && items.find((line) => line.pack_size && own(line) === barcode)?.pack_size;
    if (size) await client.query('UPDATE invex.product_barcodes SET pack_size = $2 WHERE id = $1 AND pack_size IS NULL', [barcode.id, size]);
  }
  return missing.map(({ product_id, quantity }) => ({ kind: 'no_barcode', product_id, quantity }));
}

const pieces = (lots) => lots.reduce((sum, lot) => sum + lot.quantity, 0);

/** The lots of that name, whatever the capitals; the exact spelling first. */
const lotsNamed = (product, name) => product.lots.filter((l) => l.lot?.toLowerCase() === name.toLowerCase())
  .sort((a, b) => (b.lot === name) - (a.lot === name));

/** A new lot, empty: the pieces are put in after. A deleted lot of that name starts again. */
async function addLot(client, product, locationId, lot, expiry) {
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO invex.product_batches (product_id, location_id, batch_no, expiry_date, quantity) VALUES ($1, $2, $3, $4, 0)
     ON CONFLICT (product_id, location_id, batch_no) DO UPDATE
       SET expiry_date = EXCLUDED.expiry_date, quantity = 0, is_deleted = FALSE, deleted_at = NULL
     WHERE product_batches.is_deleted
     RETURNING id`, [product.id, locationId, lot, expiry]);
  const added = { id, lot, expiry, quantity: 0 };
  product.lots.push(added);
  return added;
}

/**
 * The lot of this name and date, made when there is none. When the name is here already with another date, `differs(lot, err)`
 * is called, which may throw `err`; else the pieces go in a lot that has the date in its name.
 */
async function lotFor(client, product, locationId, { name, expiry, item }, differs = () => {}) {
  const find = (lot) => { const same = lotsNamed(product, lot); return same.find((l) => l.expiry === expiry) || same[0]; };
  const lot = find(name);
  if (!lot || lot.expiry === expiry) return lot || addLot(client, product, locationId, name, expiry);
  const err = new HttpError(409, `Lot ${lot.lot} of ${product.name} is saved here with ${showDate(lot.expiry)}. Check the date and the lot.`,
    { code: 'LOT_DATE_DIFFERS', item, product_id: product.id, lot: lot.lot, expiry: lot.expiry });
  differs(lot, err);
  const dated = `${name.slice(0, 37).toWellFormed()} (${expiry})`;
  const other = find(dated);
  if (other && other.expiry !== expiry) throw err;
  return other || addLot(client, product, locationId, dated, expiry);
}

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
 * Saves one IN or OUT order with its lines and moves the stock and the lots with it. The caller holds the stock rows
 * (openStock). `lines`: [{ product_id, batch_id, label_id, quantity, short }]. Returns { id, reference_no }.
 */
async function saveOrder(client, type, { user, record, mode, stock, lines }) {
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
    [id, type, ...sites, user.id, user.device?.id, reference_no, record.data.reason, record.data.note, record.made_at, mode === 'later']);

  await client.query(
    `INSERT INTO invex.order_items (order_id, product_id, batch_id, label_id, quantity, short_quantity, unit_price)
     SELECT $1, x.product_id, x.batch_id, x.label_id, x.quantity, x.short, p.unit_price
       FROM ROWS FROM (jsonb_to_recordset($2::jsonb) AS (product_id int, batch_id int, label_id int, quantity int, short int)) WITH ORDINALITY
            AS x(product_id, batch_id, label_id, quantity, short, n)
       JOIN invex.products p ON p.id = x.product_id ORDER BY x.n`, [id, JSON.stringify(lines)]);
  await movePieces(client, lines, record.location_id, type === 'IN' ? 1 : -1);
  return { id, reference_no };
}

/** 2027-01-31 → 31 Jan 2027, for messages. */
const showDate = (ymd) => new Date(`${ymd}T00:00:00Z`)
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const shown = ({ lot, expiry, quantity }) => ({ lot, expiry, quantity });

module.exports = { MAX_QUANTITY, invalid, readText, readItems, openStock, openLabels, labelError, onItsWay, readCodes, pieces, lotsNamed, lotFor, movePieces, saveOrder, showDate, shown };
