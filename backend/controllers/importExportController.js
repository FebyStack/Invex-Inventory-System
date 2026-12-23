const path = require('path');
const fs = require('fs');
const csvHelper = require('../src/utils/csvHelper');
const excelHelper = require('../src/utils/excelHelper');
const productModel = require('../models/productModel');
const stockModel = require('../src/models/stockModel');
const locationModel = require('../models/locationModel');
const reportModel = require('../models/reportModel');
const recordModel = require('../models/recordModel');
const { logActivity } = require('../src/utils/logger');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const notificationService = require('../services/notificationService');
const { scopeLocation } = require('../src/utils/locationScope');
const { toId } = require('../src/utils/ids');
const { MAX_INT, MAX_PRICE, optional, optionalId, isDate } = require('../src/utils/input');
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

const fullName = ({ name, strength }) => [name, strength].filter(Boolean).join(' ');

const toBool = (v) =>
  v === true || String(v).toLowerCase() === 'true' || v === 1 || v === '1';

// Stricter numeric parsing — `parseInt('10abc', 10)` returns 10, which we don't
// want for an import that the user expects to be validated. `Number(s)` returns
// NaN unless the entire string is numeric, which is what we want here.
const toIntStrict = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};
const toDecimalStrict = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

function normalizeRow(raw) {
  const get = (k) => (raw[k] === undefined ? raw[k.toUpperCase()] : raw[k]);
  const name = get('name') ? String(get('name')).trim() : '';
  const strength = String(get('strength') ?? '').trim() || null;
  const unit_of_measure = get('unit_of_measure')
    ? String(get('unit_of_measure')).trim()
    : 'pcs';
  const iq = toIntStrict(get('initial_quantity'));
  const initial_quantity = iq === null ? 0 : iq;
  // For every site. Left empty, a product that is already there keeps its levels; only the low one: fill up to twice that.
  const low = toIntStrict(get('low_level') ?? get('reorder_level')); // the second name is that of older files
  const fill = toIntStrict(get('fill_level'));
  const low_level = low ?? (fill === null ? null : 0);
  const fill_level = fill ?? (low === null ? null : Math.min(low * 2, MAX_INT));
  const up = toDecimalStrict(get('unit_price'));
  const unit_price = up === null ? NaN : up;
  const expRaw = get('expiry_date');
  const expiry_date = expRaw ? String(expRaw).trim() : null;
  return { name, strength, initial_quantity, unit_of_measure, low_level, fill_level, unit_price, expiry_date };
}

function validateRow(row) {
  const errors = [];
  if (!row.name) errors.push('name is required');
  if (row.name.length > 100) errors.push('name can have at most 100 characters');
  if (row.strength?.length > 60) errors.push('strength can have at most 60 characters');
  if (!isValidUnit(row.unit_of_measure)) errors.push(UNIT_MESSAGE);
  if (row.unit_price > MAX_PRICE) errors.push(`unit_price can be at most ${MAX_PRICE}`);
  if (row.low_level > MAX_INT || row.fill_level > MAX_INT || row.initial_quantity > MAX_INT) errors.push('a quantity is too large');
  if (Number.isNaN(row.unit_price) || row.unit_price < 0) {
    errors.push('unit_price must be a non-negative number');
  }
  if (Number.isNaN(row.low_level) || row.low_level < 0) {
    errors.push('low_level must be a non-negative integer');
  } else if (Number.isNaN(row.fill_level) || row.fill_level < row.low_level) {
    errors.push('fill_level must be an integer of at least low_level');
  }
  if (Number.isNaN(row.initial_quantity) || row.initial_quantity < 0) {
    errors.push('initial_quantity must be a non-negative integer');
  }
  if (row.expiry_date) {
    const d = new Date(row.expiry_date);
    if (Number.isNaN(d.getTime())) {
      errors.push('expiry_date must be a valid date (e.g. 2026-12-31)');
    }
  }
  return errors;
}

// POST /api/import/products
// Step 1 of the import flow. Parses the uploaded file, validates the
// template fields, and returns the normalized rows for the review modal.
// Nothing is written to the database yet.
const importProducts = async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Please upload a CSV or Excel file' });
  }

  const filePath = req.file.path;
  const fileExtension = path.extname(req.file.originalname).toLowerCase();
  let parsed = [];

  try {
    if (fileExtension === '.csv') {
      parsed = await csvHelper.parseCSV(filePath);
    } else if (fileExtension === '.xlsx') {
      parsed = await excelHelper.parseExcel(filePath);
    } else {
      return res.status(400).json({ success: false, message: 'Unsupported file format' });
    }
  } catch (parseError) {
    return res
      .status(400)
      .json({ success: false, message: 'Error parsing file', error: parseError.message });
  } finally {
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
  }

  if (parsed.length === 0) {
    return res.status(400).json({ success: false, message: 'The uploaded file is empty' });
  }

  const rows = [];
  const errors = [];
  parsed.forEach((raw, idx) => {
    const norm = normalizeRow(raw);
    const rowErrors = validateRow(norm);
    if (rowErrors.length > 0) {
      errors.push({ row: idx + 2, errors: rowErrors });
    } else {
      rows.push(norm);
    }
  });

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      message: 'Validation failed. Fix the rows below and re-upload.',
      errors,
    });
  }

  return res.json({
    success: true,
    message: `Parsed ${rows.length} row${rows.length === 1 ? '' : 's'}.`,
    fields: TEMPLATE_FIELDS,
    data: rows,
  });
};

// POST /api/import/products/commit
// Step 2: takes the reviewed rows (each with location_id + category_id +
// optional supplier_id), gives new products a code, creates them, seeds
// initial stock, and creates an initial batch when an expiry_date is given.
const commitImportedProducts = async (req, res, next) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  if (rows.length === 0) {
    return res.status(400).json({ success: false, message: 'No rows to import.' });
  }

  // Pre-flight reference checks so we fail fast before opening a tx.
  const { categoryIds, supplierIds, locationIds } = await productModel.getActiveImportReferenceIds();
  const validCats = new Set(categoryIds);
  const validSups = new Set(supplierIds);
  const validLocs = new Set(locationIds);

  const errors = [];
  const cleaned = rows.map((raw, idx) => {
    const r = normalizeRow(raw);
    const location_id = toId(raw.location_id);
    const category_id = toIntStrict(raw.category_id);
    const supplier_id = toIntStrict(raw.supplier_id);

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

    return { ...r, location_id, category_id, supplier_id };
  });

  if (errors.length) {
    return res.status(400).json({
      success: false,
      message: 'Some rows are missing required selections.',
      errors,
    });
  }

  try {
    const created = await withTransaction(async (client) => {
      await productModel.lockCatalog(client);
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
          await productModel.insertInitialBatch(client, {
            product_id: productId,
            location_id: r.location_id,
            sku: productSku,
            expiry_date: r.expiry_date,
          });
        }

        // Also at 0: the product then shows at this site, as out of stock.
        await stockModel.incrementStock(client, productId, r.location_id, r.initial_quantity);
        await stockModel.syncBatches(client, 'add', productId, r.location_id, r.initial_quantity);
        if (r.low_level !== null) {
          const { low_level, fill_level } = r;
          await stockModel.setLevels(client, productId, locationIds.map((location_id) => ({ location_id, low_level, fill_level })));
        }

        imported.push({ id: productId, sku: productSku, name: r.name });
      }
      return imported;
    });

    void logActivity(req.user.id, 'IMPORT_PRODUCTS', 'products', null, {
      count: created.length,
      message: `Imported ${created.length} products via file`
    });

    // Trigger notification scan
    notificationService.requestScan();

    return res.status(201).json({
      success: true,
      message: `Successfully imported ${created.length} product${created.length === 1 ? '' : 's'}.`,
      data: created,
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'Nothing was imported: a product in the file already has its first expiry date at that site. Take that row out, or receive it as stock.',
      });
    }
    return next(err);
  }
};

// Helper for exporting
const sendExportFile = async (res, data, format, filenameBase, columns) => {
  if (format === 'xlsx') {
    const buffer = await excelHelper.toExcel(data, columns);
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } else {
    // Default to CSV
    const csvStr = csvHelper.toCSV(data, columns);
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
const RECORDS = { in: 'stock_in', out: 'stock_out', write_off: 'write_off', correction: 'correction' };
const MOST_RECORDS = 20_000;
const words = (code) => (code ? (code[0].toUpperCase() + code.slice(1)).replace(/_/g, ' ') : '');
const TYPES = { stock_in: 'Stock in', stock_out: 'Stock out', write_off: 'Write-off', correction: 'Correction' };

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
  'Made by': (r) => r.by,
  Device: (r) => r.device,
  Status: (r, item) => words(item.status ?? r.status),
  'Undone by': (r) => r.undone_by,
  'Undo reason': (r) => r.undo_reason,
};

/** GET /api/export/records?kind=in|out|write_off|correction&format=csv|xlsx&from=&to=&location_id=&user_id= : a row per item and lot. */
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
  const rows = records.flatMap((record) => record.items.map((item) => Object.fromEntries(columns.map(([name, read]) => [name, read(record, item)]))));
  const base = kind ? `records-${kind.replace('_', '-')}` : 'records';
  await sendExportFile(res, rows, format, scope.locationId ? await appendLocationToFilename(base, scope.locationId) : base, columns.map(([name]) => name));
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
};
