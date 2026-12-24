const path = require('path');
const { createHash } = require('crypto');
const csvHelper = require('../src/utils/csvHelper');
const excelHelper = require('../src/utils/excelHelper');
const productModel = require('../models/productModel');
const importModel = require('../models/importModel');
const locationModel = require('../models/locationModel');
const reportModel = require('../models/reportModel');
const recordModel = require('../models/recordModel');
const recordService = require('../services/recordService');
const transferModel = require('../models/transferModel');
const transferService = require('../services/transferService');
const countModel = require('../models/countModel');
const { everySite } = require('../src/utils/capabilities');
const activityLogModel = require('../models/activityLogModel');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const notificationService = require('../services/notificationService');
const { scopeLocation } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');
const { MAX_INT, MAX_PRICE, optional, optionalId, isDate, cleanText } = require('../src/utils/input');
const { nameKey } = require('../src/utils/strength');
const { MAX_QUANTITY, deliver } = require('../services/records/stock');
const { MAX_ROWS, isEmpty } = require('../src/utils/importLimits');
const { manilaToday, manilaTime } = require('../services/askTime');
const { isValidUnit, UNIT_MESSAGE } = require('../src/utils/unit');

// ── Import-template fields ─────────────────────────────────────────────
// The code, category_id, supplier_id are *intentionally* not in the template.
// The system gives each new product its code at commit time;
// category and supplier are picked in the post-import review modal.
const TEMPLATE_FIELDS = [
  'name',
  'strength',
  'initial_quantity',
  'unit_of_measure',
  'low_level',
  'fill_level',
  'unit_price',
  'expiry_date',
];

const tooMany = (n) => `The file has ${n} rows. Invex imports at most ${MAX_ROWS} at a time. Split it into smaller files and import them one by one.`;

// What a cell of a spreadsheet shows when its formula has no result; #FORMULA! is ours (excelReader.js).
const NO_RESULT = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|SPILL!|CALC!|FORMULA!)$/;

const fullName = ({ name, strength }) => [name, strength].filter(Boolean).join(' ');

/** A number in a file: digits only, so 1e3 is none. null when empty; what is no (whole) number stays the text it is. */
const toNumber = (v, whole = false) => {
  const text = String(v ?? '').trim();
  if (!text) return null;
  const n = /^-?[\d.]+$/.test(text) ? Number(text) : NaN;
  return Number.isNaN(n) || (whole && !Number.isInteger(n)) ? text : n;
};
const toWhole = (v) => toNumber(v, true);
const toText = (v) => String(v ?? '').trim();

function normalizeRow(raw) {
  // For the row's site. Left empty, a product that is already there keeps its levels; only the low one: fill up to twice that.
  const low = toWhole(raw.low_level ?? raw.reorder_level); // the second name is that of older files
  const fill = toWhole(raw.fill_level);
  return {
    name: toText(raw.name),
    strength: toText(raw.strength) || null,
    initial_quantity: toWhole(raw.initial_quantity) ?? 0,
    unit_of_measure: toText(raw.unit_of_measure) || null,
    low_level: low ?? (fill === null ? null : 0),
    fill_level: fill ?? (typeof low === 'number' ? Math.min(low * 2, MAX_INT) : null),
    unit_price: toNumber(raw.unit_price),
    expiry_date: toText(raw.expiry_date) || null,
  };
}

/** What is wrong with a row, each with the column it is in. */
function validateRow(row) {
  const errors = [];
  const isNumber = (field, what) => {
    if (typeof row[field] === 'number' && row[field] >= 0) return true;
    errors.push(`${field}${row[field] === null ? '' : ` "${row[field]}"`} must be a ${what}, 0 or more`);
    return false;
  };
  for (const field of ['name', 'strength', 'unit_of_measure']) {
    if (NO_RESULT.test(row[field])) errors.push(`${field} "${row[field]}" is a formula without a result. Write the value itself.`);
    if (row[field]?.includes('\ufffd')) errors.push(`${field} "${row[field]}" has a letter that cannot be read. Type it again.`);
  }
  if (!row.name) errors.push('name is required');
  if (row.name.length > 100) errors.push('name can have at most 100 characters');
  if (row.strength?.length > 60) errors.push('strength can have at most 60 characters');
  if (isNumber('initial_quantity', 'whole number') && row.initial_quantity > MAX_QUANTITY) errors.push(`initial_quantity can be at most ${MAX_QUANTITY}`);
  if (row.unit_of_measure !== null && !isValidUnit(row.unit_of_measure)) errors.push(UNIT_MESSAGE);
  if (row.low_level !== null && isNumber('low_level', 'whole number') && isNumber('fill_level', 'whole number')) {
    if (row.fill_level < row.low_level) errors.push('fill_level must be at least low_level');
    if (row.fill_level > MAX_INT) errors.push('fill_level is too large');
  }
  if (isNumber('unit_price', 'number') && row.unit_price > MAX_PRICE) errors.push(`unit_price can be at most ${MAX_PRICE}`);
  if (row.expiry_date && !isDate(row.expiry_date)) {
    errors.push(`expiry_date "${row.expiry_date}" is not read. Write it as year-month-day, like 2027-12-31.`);
  }
  return errors;
}

const letters = (name) => name.normalize('NFC').trim().toLowerCase();

/**
 * Gives every row its `product`: the one of `products` that the product form takes for the same, or a new one, which the rows after
 * it share (`isNew`). A row without a unit gets that of its product. What cannot be said for certain is added to the `errors` of the
 * row, so that a person corrects it.
 */
function matchRows(rows, products) {
  const lists = new Map();
  const listOf = (product) => {
    const key = nameKey(product);
    if (!lists.has(key)) lists.set(key, []);
    return lists.get(key);
  };
  products.forEach((p) => listOf(p).push(p));
  for (const r of rows) {
    const same = listOf(r);
    const exact = same.filter((p) => letters(p.name) === letters(r.name));
    const [found, another] = exact.length ? exact : same;
    if (another) {
      const names = new Map((exact.length ? exact : same).map((p) => [letters(p.name), `"${fullName(p)}"`]));
      r.errors.push(names.size === 1 ? `name "${fullName(found)}" is in Products more than once, and Invex cannot tell them apart. Take this row out of the file and use Stock in.`
        : `name "${fullName(r)}" can be ${[...names.values()].join(' or ')}. Write it like the one you mean.`);
    }
    // Pieces of a product that tracks expiry belong to a lot; without a date there is none to put them in.
    if (found?.track_expiry && r.initial_quantity > 0 && !r.expiry_date) r.errors.push(`expiry_date is missing: ${fullName(found)} needs one`);
    r.product = found ?? { name: r.name, strength: r.strength, unit_of_measure: r.unit_of_measure ?? 'pcs', row: r.row, isNew: true };
    r.unit_of_measure ??= r.product.unit_of_measure;
    if (!found) same.push(r.product);
  }
  // Only now, so that the order of the rows changes nothing. Nobody knows it yet of a new product without pieces.
  const [dated, filled] = [(r) => r.expiry_date, (r) => r.initial_quantity > 0].map((is) => new Set(rows.filter(is).map((r) => r.product)));
  for (const { product } of rows) if (product.isNew) product.track_expiry = dated.has(product) || !filled.has(product);
}

/**
 * What can be right but is more often a mistake, so somebody has to say yes to it: a file that was imported before (`day`), a
 * date that has passed, a name that is written in another way than that of its product, the same product with the same date twice
 * (at one site, once the sites are chosen). `row` is the number a row has in the file.
 */
function doubtsAbout(rows, day) {
  const doubts = day ? [`This file was imported already, on ${day}. Its pieces are added again.`] : [];
  const today = manilaToday();
  const same = new Map();
  for (const r of rows) {
    if (isDate(r.expiry_date) && r.expiry_date < today) doubts.push(`Row ${r.row}: the expiry date ${r.expiry_date} has passed.`);
    if (letters(r.name) !== letters(r.product.name)) {
      doubts.push(`Row ${r.row}: "${fullName(r)}" is added to "${fullName(r.product)}"${r.product.id ? ', which is in Products already' : ` of row ${r.product.row}`}.`);
    }
    const key = `${r.expiry_date ?? ''} ${r.location_id}`;
    if (!same.has(r.product)) same.set(r.product, new Map());
    const places = same.get(r.product);
    if (!places.has(key)) places.set(key, []);
    places.get(key).push(r.row);
  }
  for (const [key, numbers] of [...same.values()].flatMap((places) => [...places])) {
    if (numbers.length < 2) continue;
    const list = `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
    doubts.push(`Rows ${list}: the same product ${key.startsWith(' ') ? 'twice' : 'with the same expiry date'}.`);
  }
  return doubts;
}

// The second name is that of older files.
const fieldOf = (column) => column.toLowerCase().replace(/^reorder_level$/, 'low_level');
const isKnown = (column) => TEMPLATE_FIELDS.includes(fieldOf(column));
const productsAndRows = (products, rows) => `${products} product${products === 1 ? '' : 's'}${rows > products ? ` from ${rows} rows` : ''}`;

/** The rows of a file to look at, and the columns in it that are not read. */
function readRows({ headers, rows }) {
  const unnamed = rows.some(({ cells }) => Object.keys(cells).some((key) => /^(__parsed_extra|_\d+)?$/.test(key) && !isEmpty(cells[key])));
  return {
    unknown: [...headers.filter((h) => !/^(_\d+)?$/.test(h) && !isKnown(h)), ...(unnamed ? ['(no name)'] : [])],
    data: rows.map(({ row, cells }) => {
      // toCSV puts the apostrophe in front.
      const plain = Object.entries(cells).map(([key, v]) => [key.toLowerCase(), typeof v === 'string' ? v.replace(csvHelper.APOSTROPHE, '') : v]);
      const read = normalizeRow(Object.fromEntries(plain));
      return { row, ...read, errors: validateRow(read) };
    }),
  };
}

// POST /api/import/products
// Step 1 of the import flow. Parses the uploaded file and returns its rows
// for the review modal, each with its number in the file and what is wrong
// in it; `unknown` columns are not read, `note` says when its letters are a
// guess, `warnings` need a yes in step 2 (also a row that goes to a product
// with its name written in another way), and `file` is its fingerprint.
// `product` of a row: the one its pieces are added to, with its stock and
// levels at each site, or null when it is a new one. An import only adds
// pieces to it: the page says which other values of the row are not used.
// Nothing is written to the database yet.
const importProducts = async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Please upload a CSV or Excel file' });
  }

  const fileExtension = path.extname(req.file.originalname).toLowerCase();
  let parsed;
  let file;

  try {
    file = createHash('sha256').update(req.file.buffer).digest('hex');
    if (fileExtension === '.csv') {
      parsed = csvHelper.parseCSV(req.file.buffer);
    } else if (fileExtension === '.xlsx') {
      parsed = await excelHelper.parseExcel(req.file.buffer);
    } else {
      return res.status(400).json({ success: false, message: 'Unsupported file format' });
    }
  } catch (parseError) {
    return res
      .status(400)
      .json({ success: false, message: parseError instanceof HttpError ? parseError.message : 'Error parsing file', error: parseError.message });
  }

  const { count, headers, elsewhere, older } = parsed;
  const twice = headers.filter((h, i) => h && headers.some((other, j) => i !== j && fieldOf(other) === fieldOf(h)));
  const wrong = elsewhere ? 'The first sheet is empty. Put the products on the first sheet.'
    : !headers.some(isKnown) && (count || headers.some(Boolean)) ? `The first row must hold the column names. Invex reads ${TEMPLATE_FIELDS.join(', ')}.`
      : twice.length ? `These columns are the same: ${twice.join(', ')}. Keep one of them, then upload the file again.`
        : !count ? 'The uploaded file is empty'
          : count > MAX_ROWS && tooMany(count);
  if (wrong) return res.status(400).json({ success: false, message: wrong });
  const { unknown, data } = readRows(parsed);
  const products = await importModel.getProducts();
  const read = data.filter((r) => !r.errors.length);
  matchRows(read, products);
  const all = data.map((r) => ({ ...r, errors: [] })); // also what still has to be corrected
  matchRows(all, products);
  const stock = await importModel.getStock(all.flatMap((r) => r.product.id ?? []));
  const closed = await countModel.hidden(req.user);
  const known = ({ id, name, strength, unit_of_measure, unit_price, track_expiry }) => {
    const { pieces, low, fill } = stock.get(id) ?? { pieces: {}, low: {}, fill: {} };
    return {
      id, name, strength, unit_of_measure, unit_price: Number(unit_price), track_expiry,
      stock: Object.fromEntries(Object.entries(pieces).map(([site, n]) => [site, closed.has(id) ? null : n])),
      levels: { low, fill },
    };
  };

  return res.json({
    success: true,
    message: `Parsed ${data.length} row${data.length === 1 ? '' : 's'}.`,
    fields: TEMPLATE_FIELDS,
    unknown,
    note: older ? 'This file was saved in an older format. Check names with accents.' : null,
    warnings: doubtsAbout(read.filter((r) => !r.errors.length), await activityLogModel.fileImportedOn(file)),
    file,
    data: data.map((r, i) => ({ ...r, unit_of_measure: all[i].unit_of_measure, product: all[i].product.id ? known(all[i].product) : null })),
  });
};

// POST /api/import/products/commit
// Step 2: takes the reviewed rows (each with location_id + category_id +
// optional supplier_id), gives new products a code, creates them, and saves
// the pieces as deliveries (`records`), in the lot of their expiry_date.
// `checked` are the warnings somebody said yes to: 409 CHECK_ROWS names them
// all when there is another one.
const commitImportedProducts = async (req, res, next) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  if (rows.length === 0) {
    return res.status(400).json({ success: false, message: 'No rows to import.' });
  }
  if (rows.length > MAX_ROWS) {
    return res.status(400).json({ success: false, message: tooMany(rows.length) });
  }
  if (rows.some((row) => typeof row !== 'object' || row === null)) throw new HttpError(400, 'A row could not be read.', { code: 'INVALID_REQUEST' });

  // Pre-flight reference checks so we fail fast before opening a tx.
  const { categoryIds, supplierIds, locationIds } = await productModel.getActiveImportReferenceIds();
  const validCats = new Set(categoryIds);
  const validSups = new Set(supplierIds);
  const validLocs = new Set(locationIds);

  const file = /^[0-9a-f]{64}$/.test(req.body.file) ? req.body.file : null;
  const checked = Array.isArray(req.body.checked) ? req.body.checked : [];

  const cleaned = rows.map((raw, idx) => {
    const r = normalizeRow(raw);
    const location_id = toId(raw.location_id);
    const category_id = toWhole(raw.category_id);
    const supplier_id = toWhole(raw.supplier_id);

    const rowErrors = validateRow(r);
    if (!validLocs.has(location_id)) {
      rowErrors.push('location_id is required and must reference an active site');
    }
    if (!Number.isInteger(category_id) || !validCats.has(category_id)) {
      rowErrors.push('category_id is required and must reference an active category');
    }
    if (supplier_id !== null && (!Number.isInteger(supplier_id) || !validSups.has(supplier_id))) {
      rowErrors.push('supplier_id must reference an active supplier');
    }

    return { ...r, errors: rowErrors, row: Number.isInteger(raw.row) ? raw.row : idx + 1, location_id, category_id, supplier_id };
  });

  const mustBeRight = () => {
    const errors = cleaned.flatMap((r, i) => (r.errors.length ? [{ row: i + 1, errors: r.errors }] : []));
    if (errors.length) throw new HttpError(400, 'Nothing was imported: some rows need a change.', { errors });
  };

  try {
    mustBeRight();
    const imported = await withTransaction(async (client) => {
      await productModel.lockCatalog(client);
      matchRows(cleaned, await importModel.getProducts(client));
      mustBeRight();
      const warnings = doubtsAbout(cleaned, file && await activityLogModel.fileImportedOn(file, client));
      if (warnings.some((w) => !checked.includes(w))) throw new HttpError(409, 'Nothing is imported yet. Look at these, and tick that they are right.', { code: 'CHECK_ROWS', warnings });
      const products = [...new Set(cleaned.map((r) => r.product))];
      if (!await importModel.lockProducts(client, products.flatMap((p) => p.id ?? []))) {
        throw new HttpError(409, 'A product of this file was deleted just now. Nothing was imported. Press Import again.');
      }
      const fresh = products.filter((p) => !p.id);
      const codes = await productModel.getNextCodes(fresh.length, client);
      fresh.forEach((p, i) => { p.sku = codes[i]; });
      const records = await deliver(client, req.user, 'Import', await importModel.saveRows(client, cleaned), new Map(products.map((p) => [p.id, p])));
      const what = productsAndRows(products.length, cleaned.length);
      // In the same transaction: the next import of this file asks first.
      await activityLogModel.insertLog(client, {
        user_id: req.user.id, action: 'IMPORT_PRODUCTS', entity_type: 'products',
        details: { count: products.length, rows: cleaned.length, message: `Imported ${what} via file`, ...(file && { file }) },
      });
      return { what, records };
    });

    // Trigger notification scan
    notificationService.requestScan();

    return res.status(201).json({
      success: true,
      message: `Successfully imported ${imported.what}.`,
      records: imported.records,
      data: cleaned.map(({ product, name }) => ({ id: product.id, sku: product.sku, name })),
    });
  } catch (err) {
    return next(err);
  }
};

/** Sends `rows` (any iterable: made one by one, they never are all in memory) as a file. Without `columns` they have to be an array. */
const sendExportFile = async (res, rows, format, filenameBase, columns) => {
  const clean = (row) => Object.fromEntries(Object.entries(row).map(([key, v]) => [key, typeof v === 'string' ? cleanText(v) : v]));
  if (format === 'xlsx') {
    const buffer = await excelHelper.toExcel(Iterator.from(rows).map(clean), columns ?? Object.keys(rows[0] ?? {}));
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } else {
    // Default to CSV
    const csvStr = `\ufeff${csvHelper.toCSV(Array.from(rows, clean), columns)}`; // the mark of UTF-8: without it Excel takes ñ for two letters
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
    res.setHeader('Content-Type', 'text/csv');
    return res.send(csvStr);
  }
};

const appendLocationToFilename = async (baseName, location_id) => {
  const name = await locationModel.getNameById(location_id);
  if (!name) return baseName;
  const safeName = name.replace(/[^a-z0-9]/gi, '-');
  return `${baseName}-${safeName}`;
};

// What a file of records can be about. Transfers get a file of their own.
const RECORDS = { in: 'stock_in', out: 'stock_out', write_off: 'write_off', correction: 'correction', count: 'count' };
const MOST_RECORDS = 20_000;
const MOST_TRANSFERS = 5_000;
const words = (code) => (code ? (code[0].toUpperCase() + code.slice(1)).replace(/_/g, ' ') : '');
const TYPES = { stock_in: 'Stock in', stock_out: 'Stock out', write_off: 'Write-off', correction: 'Correction', count: 'Count' };

const RECORD_COLUMNS = {
  Date: (r) => manilaToday(r.made_at),
  Time: (r) => manilaTime(r.made_at),
  Type: (r) => TYPES[r.kind],
  Reference: (r) => r.reference_no,
  Site: (r) => r.location_name,
  Product: (r, item) => item.product_name,
  Code: (r, item) => item.sku,
  Lot: (r, item) => item.lot,
  Expiry: (r, item) => item.expiry,
  Quantity: (r, item) => item.quantity,
  Missing: (r, item) => item.short || null, // asked for, and not there
  Reason: (r) => words(r.reason),
  Note: (r) => r.note,
  'Made by': (r) => r.by ?? (r.picked_by ? `${r.picked_by} (not confirmed)` : 'Person not confirmed'),
  'Handed over by': (r) => r.sent_by,
  Device: (r) => r.device,
  Status: (r, item) => words(item.status ?? r.status),
  'Undone by': (r) => r.undone_by,
  'Undo reason': (r) => r.undo_reason,
};

/** GET /api/export/records?kind=in|out|write_off|correction|count&format=csv|xlsx&from=&to=&location_id=&user_id= : a row per item and lot. */
const exportRecords = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return;
  const kind = optional(req.query.kind, (value) => Object.hasOwn(RECORDS, value), 'Choose a kind of record from the list.');
  const format = optional(req.query.format, (value) => ['csv', 'xlsx'].includes(value), 'Choose CSV or Excel.') ?? 'csv';
  const records = await recordModel.forExport({
    locationId: scope.locationId,
    kinds: kind ? [RECORDS[kind]] : Object.values(RECORDS),
    userId: optionalId(req.query.user_id, 'person'),
    from: optional(req.query.from, isDate, 'Choose a real start date.'),
    to: optional(req.query.to, isDate, 'Choose a real end date.'),
  }, MOST_RECORDS + 1);
  if (records.length > MOST_RECORDS) {
    throw new HttpError(400, `That is more than ${MOST_RECORDS.toLocaleString('en-US')} records. Choose a shorter period.`, { code: 'TOO_MANY_ROWS' });
  }
  const columns = Object.entries(RECORD_COLUMNS);
  const rows = Iterator.from(records).map((record) => recordService.show(req.user, record))
    .flatMap((record) => record.items.map((item) => Object.fromEntries(columns.map(([name, read]) => [name, read(record, item)]))));
  const base = kind ? `records-${kind.replace('_', '-')}` : 'records';
  await sendExportFile(res, rows, format, scope.locationId ? await appendLocationToFilename(base, scope.locationId) : base, columns.map(([name]) => name));
};

const when = (at) => at && `${manilaToday(at)} ${manilaTime(at)}`;
// Of a transfer, one of its items and one lot of that. Without the numbers there is one empty lot.
const TRANSFER_COLUMNS = {
  Transfer: (t) => t.id,
  Status: (t) => words(t.status),
  From: (t) => t.from.name,
  To: (t) => t.to.name,
  Product: (t, item) => item.product_name,
  Code: (t, item) => item.sku,
  Lot: (t, item, lot) => lot.lot,
  Expiry: (t, item, lot) => lot.expiry,
  Requested: (t, item, lot, n) => (n ? null : item.requested), // on the first row of a product, so that the column can be added up
  Sent: (t, item, lot) => lot.sent,
  Received: (t, item, lot) => lot.received,
  Missing: (t, item, lot) => (lot.sent == null || lot.received == null ? null : lot.sent - lot.received),
  Outcome: (t, item) => words(item.outcome),
  Note: (t) => t.note,
  'Requested by': (t) => t.requested_by,
  'Requested on': (t) => when(t.requested_at),
  'Sent by': (t) => t.sent_by,
  'Sending handed over by': (t) => t.sending_handed_by,
  'Sent on': (t) => when(t.sent_at),
  'Received by': (t) => t.received_by,
  'Receipt handed over by': (t) => t.receipt_handed_by,
  'Received on': (t) => when(t.received_at),
  'Takes back': (t) => t.reversal_of,
};

/** GET /api/export/transfers?format=csv|xlsx&from=&to=&location_id=&status= : a row per item and lot, with the numbers the Transfers page shows. */
const exportTransfers = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return;
  const statuses = optional(req.query.status, (value) => typeof value === 'string' && value.split(',').every((status) => transferModel.STATUSES.includes(status)),
    'Choose a status from the list.')?.split(',') ?? null;
  const format = optional(req.query.format, (value) => ['csv', 'xlsx'].includes(value), 'Choose CSV or Excel.') ?? 'csv';
  const transfers = await transferService.forExport(req.user, {
    locationId: scope.locationId,
    statuses,
    from: optional(req.query.from, isDate, 'Choose a real start date.'),
    to: optional(req.query.to, isDate, 'Choose a real end date.'),
  }, MOST_TRANSFERS + 1);
  if (transfers.length > MOST_TRANSFERS) {
    throw new HttpError(400, `That is more than ${MOST_TRANSFERS.toLocaleString('en-US')} transfers. Choose a shorter period.`, { code: 'TOO_MANY_ROWS' });
  }
  const columns = Object.entries(TRANSFER_COLUMNS);
  const rows = Iterator.from(transfers).flatMap((t) => t.items.flatMap((item) => (item.lots?.length ? item.lots : [{}])
    .map((lot, n) => Object.fromEntries(columns.map(([name, read]) => [name, read(t, item, lot, n)])))));
  await sendExportFile(res, rows, format, scope.locationId ? await appendLocationToFilename('transfers', scope.locationId) : 'transfers', columns.map(([name]) => name));
};

// GET /api/export/products
const exportProducts = async (req, res, next) => {
  try {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const location_id = scope.locationId;
    let filenameBase = 'products';

    if (location_id) {
      filenameBase = await appendLocationToFilename(filenameBase, location_id);
    }

    const rows = await reportModel.exportProducts({ location_id });
    await sendExportFile(res, rows, format, filenameBase);
  } catch (error) {
    next(error);
  }
};

// GET /api/export/stock-report
const exportStockReport = async (req, res, next) => {
  try {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const location_id = scope.locationId;
    let filenameBase = 'stock-report';

    if (location_id) {
      filenameBase = await appendLocationToFilename(filenameBase, location_id);
    }

    const rows = await countModel.hide(req.user, await reportModel.exportStockReport({ location_id }), ['current_stock']);
    await sendExportFile(res, rows, format, filenameBase);
  } catch (error) {
    next(error);
  }
};

// GET /api/export/movement-log
const exportMovementLog = async (req, res, next) => {
  try {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const location_id = scope.locationId;
    let filenameBase = 'movement-log';

    if (location_id) {
      filenameBase = await appendLocationToFilename(filenameBase, location_id);
    }

    const rows = await reportModel.exportMovementLog({ location_id, hide: !everySite(req.user) });
    await sendExportFile(res, rows, format, filenameBase);
  } catch (error) {
    next(error);
  }
};

const exportForecast = async (req, res, next) => {
  try {
    const { forecastScope } = require('./forecastController');
    const scope = forecastScope(req, res);
    if (!scope) return;
    const rows = await require('../models/forecastModel').list(scope.locationId, scope.horizon);
    const data = rows.map(row => ({
      sku: row.sku,
      product_name: row.product_name,
      location_name: row.location_name,
      unit_of_measure: row.unit_of_measure,
      on_hand: row.on_hand,
      expired: row.expired,
      used_per_day: row.avg_daily_usage,
      days_left: row.days_left,
      runs_out_on: row.runs_out_on,
      suggested_reorder: row.suggested_reorder,
      trend: row.trend,
    }));
    const name = scope.locationId ? await appendLocationToFilename('forecast', scope.locationId) : 'forecast';
    await sendExportFile(res, data, req.query.format === 'xlsx' ? 'xlsx' : 'csv', name);
  } catch (error) {
    next(require('./forecastController').mapSetupError(error));
  }
};

module.exports = {
  exportForecast,
  importProducts,
  commitImportedProducts,
  exportProducts,
  exportStockReport,
  exportMovementLog,
  exportRecords,
  exportTransfers,
};
