const path = require('path');
const { createHash } = require('crypto');
const fs = require('fs');
const csvHelper = require('../src/utils/csvHelper');
const excelHelper = require('../src/utils/excelHelper');
const productModel = require('../models/productModel');
const stockModel = require('../src/models/stockModel');
const locationModel = require('../models/locationModel');
const reportModel = require('../models/reportModel');
const activityLogModel = require('../models/activityLogModel');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const notificationService = require('../services/notificationService');
const { scopeLocation } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');
const { isDate, printable, MAX_INT, MAX_PRICE } = require('../src/utils/input');
const { normaliseStrength } = require('../src/utils/strength');
const { MAX_QUANTITY } = require('../services/records/stock');
const { manilaToday } = require('../services/askTime');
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

const MAX_ROWS = 2000;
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
    unit_of_measure: toText(raw.unit_of_measure) || 'pcs',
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
  }
  if (!row.name) errors.push('name is required');
  if (row.name.length > 100) errors.push('name can have at most 100 characters');
  if (row.strength?.length > 60) errors.push('strength can have at most 60 characters');
  if (isNumber('initial_quantity', 'whole number') && row.initial_quantity > MAX_QUANTITY) errors.push(`initial_quantity can be at most ${MAX_QUANTITY}`);
  if (!isValidUnit(row.unit_of_measure)) errors.push(UNIT_MESSAGE);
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

/**
 * What can be right but is more often a mistake, so somebody has to say yes to it: a file that was imported before (`day`), a
 * date that has passed, the same product with the same date twice (at one site, once the sites are chosen). `row` is the number
 * a row has in the file.
 */
function doubtsAbout(rows, day) {
  const doubts = day ? [`This file was imported already, on ${day}. Its pieces are added again.`] : [];
  const today = manilaToday();
  const same = new Map();
  for (const r of rows) {
    if (isDate(r.expiry_date) && r.expiry_date < today) doubts.push(`Row ${r.row}: the expiry date ${r.expiry_date} has passed.`);
    const key = JSON.stringify([r.name.toLowerCase(), normaliseStrength(r.strength), r.expiry_date, r.location_id]);
    if (!same.has(key)) same.set(key, []);
    same.get(key).push(r.row);
  }
  for (const [key, numbers] of same) {
    if (numbers.length < 2) continue;
    const list = `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
    doubts.push(`Rows ${list}: the same product ${JSON.parse(key)[2] ? 'with the same expiry date' : 'twice'}.`);
  }
  return doubts;
}

/** A file as rows to look at: its lines that hold something, and the columns in it that are not read. */
function readRows({ headers, rows }) {
  const isEmpty = (v) => !String(v ?? '').trim();
  const known = [...TEMPLATE_FIELDS, 'reorder_level'];
  const lines = rows.filter(({ cells }) => !Object.values(cells).every(isEmpty));
  const unnamed = lines.some(({ cells }) => Object.keys(cells).some((key) => /^(__parsed_extra|_\d+)?$/.test(key) && !isEmpty(cells[key])));
  return {
    unknown: [...headers.filter((h) => !/^(_\d+)?$/.test(h) && !known.includes(h.toLowerCase())), ...(unnamed ? ['(no name)'] : [])],
    data: lines.map(({ row, cells }) => {
      // toCSV puts the apostrophe in front.
      const plain = Object.entries(cells).map(([key, v]) => [key.toLowerCase(), typeof v === 'string' ? v.replace(/^'(?=[=+\-@\t\r\n])/, '') : v]);
      const read = normalizeRow(Object.fromEntries(plain));
      return { row, ...read, errors: validateRow(read) };
    }),
  };
}

// POST /api/import/products
// Step 1 of the import flow. Parses the uploaded file and returns its rows
// for the review modal, each with its number in the file and what is wrong
// in it; `unknown` columns are not read, `warnings` need a yes in step 2,
// and `file` is its fingerprint. Nothing is written to the database yet.
const importProducts = async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Please upload a CSV or Excel file' });
  }

  const filePath = req.file.path;
  const fileExtension = path.extname(req.file.originalname).toLowerCase();
  let parsed;
  let file;

  try {
    file = createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    if (fileExtension === '.csv') {
      parsed = csvHelper.parseCSV(filePath);
    } else if (fileExtension === '.xlsx') {
      parsed = await excelHelper.parseExcel(filePath);
    } else {
      return res.status(400).json({ success: false, message: 'Unsupported file format' });
    }
  } catch (parseError) {
    return res
      .status(400)
      .json({ success: false, message: parseError instanceof HttpError ? parseError.message : 'Error parsing file', error: parseError.message });
  } finally {
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
  }

  const { unknown, data } = readRows(parsed);
  if (data.length === 0) {
    return res.status(400).json({ success: false, message: 'The uploaded file is empty' });
  }
  if (data.length > MAX_ROWS) {
    return res.status(400).json({ success: false, message: tooMany(data.length) });
  }

  return res.json({
    success: true,
    message: `Parsed ${data.length} row${data.length === 1 ? '' : 's'}.`,
    fields: TEMPLATE_FIELDS,
    unknown,
    warnings: doubtsAbout(data, await activityLogModel.fileImportedOn(file)),
    file,
    data,
  });
};

// POST /api/import/products/commit
// Step 2: takes the reviewed rows (each with location_id + category_id +
// optional supplier_id), gives new products a code, creates them, seeds
// initial stock, and creates an initial batch when an expiry_date is given.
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

  // Pre-flight reference checks so we fail fast before opening a tx.
  const { categoryIds, supplierIds, locationIds } = await productModel.getActiveImportReferenceIds();
  const validCats = new Set(categoryIds);
  const validSups = new Set(supplierIds);
  const validLocs = new Set(locationIds);

  const file = /^[0-9a-f]{64}$/.test(req.body.file) ? req.body.file : null;
  const checked = Array.isArray(req.body.checked) ? req.body.checked : [];

  const errors = [];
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
    if (rowErrors.length) errors.push({ row: idx + 1, errors: rowErrors });

    return { ...r, row: Number.isInteger(raw.row) ? raw.row : idx + 1, location_id, category_id, supplier_id };
  });

  if (errors.length) {
    return res.status(400).json({
      success: false,
      message: 'Nothing was imported: some rows need a change.',
      errors,
    });
  }

  try {
    const created = await withTransaction(async (client) => {
      await productModel.lockCatalog(client);
      const warnings = doubtsAbout(cleaned, file && await activityLogModel.fileImportedOn(file, client));
      if (warnings.some((w) => !checked.includes(w))) throw new HttpError(409, 'Nothing is imported yet. Look at these, and tick that they are right.', { code: 'CHECK_ROWS', warnings });
      const imported = [];
      for (const r of cleaned) {
        // 1. Check for an existing product with this name and strength
        const [existing, another] = await productModel.findForImport(client, r);
        if (another) {
          throw new HttpError(409, `Nothing was imported: there is more than one ${fullName(existing)}. Take that row out and receive it as stock.`);
        }

        let productId, productSku;
        const trackExpiry = !!r.expiry_date;
        // Pieces of a product that tracks expiry belong to a lot; without a date there is none to put them in.
        if (existing?.track_expiry && r.initial_quantity > 0 && !trackExpiry) {
          throw new HttpError(409, `Nothing was imported: ${fullName(existing)} needs an expiry date. Add it to that row, or use Stock in.`);
        }

        if (existing) {
          // MATCH FOUND: Use existing product
          productId = existing.id;
          productSku = existing.sku;

          // Optionally update price/unit of measure if they were provided in the CSV
          await productModel.applyImportUpdate(client, productId, {
            unit_price: r.unit_price,
            unit_of_measure: r.unit_of_measure,
            track_expiry: trackExpiry,
          });
        } else {
          // NO MATCH: Create new product
          productSku = await productModel.getNextCode(client);

          // It has no photos yet; an admin adds them later.
          const inserted = await productModel.createProduct(client, {
            name: r.name,
            strength: r.strength,
            sku: productSku,
            category_id: r.category_id,
            supplier_id: r.supplier_id,
            unit_price: r.unit_price,
            unit_of_measure: r.unit_of_measure,
            track_expiry: trackExpiry || r.initial_quantity === 0,
          });
          productId = inserted.id;
        }

        if (trackExpiry) {
          const kept = await productModel.insertInitialBatch(client, {
            product_id: productId,
            location_id: r.location_id,
            sku: productSku,
            expiry_date: r.expiry_date,
          });
          if (!kept) {
            throw new HttpError(409, `Nothing was imported: ${fullName(r)} already has its first expiry date at that site. Take that row out, or receive it as stock.`);
          }
        }

        // Also at 0: the product then shows at this site, as out of stock.
        await stockModel.incrementStock(client, productId, r.location_id, r.initial_quantity);
        await stockModel.syncBatches(client, 'add', productId, r.location_id, r.initial_quantity);
        if (r.low_level !== null) {
          await stockModel.setLevels(client, productId, [r]);
        }

        imported.push({ id: productId, sku: productSku, name: r.name });
      }
      // In the same transaction: the next import of this file asks first.
      await activityLogModel.insertLog(client, {
        user_id: req.user.id, action: 'IMPORT_PRODUCTS', entity_type: 'products',
        details: { count: imported.length, message: `Imported ${imported.length} products via file`, ...(file && { file }) },
      });
      return imported;
    });

    // Trigger notification scan
    notificationService.requestScan();

    return res.status(201).json({
      success: true,
      message: `Successfully imported ${created.length} product${created.length === 1 ? '' : 's'}.`,
      data: created,
    });
  } catch (err) {
    return next(err);
  }
};

// Helper for exporting
const sendExportFile = async (res, rows, format, filenameBase) => {
  const data = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, v]) => [key, typeof v === 'string' ? printable(v) : v])));
  if (format === 'xlsx') {
    const buffer = await excelHelper.toExcel(data);
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } else {
    // Default to CSV
    const csvStr = csvHelper.toCSV(data);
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

    const rows = await reportModel.exportStockReport({ location_id });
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

    const rows = await reportModel.exportMovementLog({ location_id });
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
  exportMovementLog
};
