const productModel = require('../models/productModel');
const stockModel = require('../src/models/stockModel');
const locationModel = require('../models/locationModel');
const reasonCodeModel = require('../models/reasonCodeModel');
const { logActivity } = require('../src/utils/logger');
const { scopeLocation } = require('../src/utils/locationScope');
const { can } = require('../src/utils/capabilities');
const { siteId } = require('../src/utils/ids');
const { requireId, wholeNumber } = require('../src/utils/input');
const { SIDES, readFields, readPhotos, readBarcodes, packSize } = require('../src/utils/productInput');
const { readPhoto } = require('../src/utils/jpeg');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const { callProcedure, call } = require('../src/utils/callProcedure');
const photoModel = require('../models/productPhotoModel');
const barcodeModel = require('../models/productBarcodeModel');
const { readBox } = require('../services/photoReadService');
const notificationService = require('../services/notificationService');

const CODE_MESSAGE = 'The code must have 1 to 50 characters.';
const validCode = (sku) => typeof sku === 'string' && sku.length >= 1 && sku.length <= 50;

const REQUIRED = 'A product needs a name and a category.';

const codeTaken = () => new HttpError(409, 'Another product already uses this code. Choose another one.', { code: 'CODE_TAKEN' });

/** Database refusals of a product write, as 4xx answers. */
const productWriteError = (err) => {
  if (err.constraint === 'product_barcodes_code_key') {
    return new HttpError(409, 'Another product just got one of these barcodes. Try again.', { code: 'BARCODE_TAKEN' });
  }
  if (err.code === '23505') return codeTaken();
  if (err.message && err.message.includes('soft-deleted record')) {
    return new HttpError(400, 'That category or supplier was deleted. Choose another one.');
  }
  if (err.code === '23503') {
    return new HttpError(400, `That ${/supplier/.test(err.constraint) ? 'supplier' : 'category'} does not exist. Choose another one.`);
  }
  if (err.code === '23502') return new HttpError(400, REQUIRED);
  if (['22P02', '22003'].includes(err.code)) return new HttpError(400, 'The category, supplier, price or reorder level is not a valid number.');
  return err;
};

/**
 * GET /api/products
 * Returns all active products. Supports query filters:
 *   ?search=keyword   — matches name with strength, maker, code, or a whole barcode
 *   ?category_id=N    — filter by category
 *   ?supplier_id=N    — filter by supplier
 *   ?location_id=N    — returns stock for one location
 */
exports.getAllProducts = async (req, res, next) => {
  try {
    const { search, category_id, supplier_id } = req.query;
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const products = await productModel.getAllProducts({
      search,
      category_id,
      supplier_id,
      location_id: scope.locationId,
    });
    return res.json({ success: true, data: products });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/products/:id
 * Returns a single product by ID.
 */
exports.getProductById = async (req, res, next) => {
  try {
    const product = await productModel.getProductById(req.params.id, scopeLocation(req, res).locationId);

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    return res.json({ success: true, data: product });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/products/next-sku
 * The next free code, to show in the form. The saved product gets its own on save (someone else may be faster).
 */
exports.getNextSku = async (req, res) => {
  res.json({ success: true, data: { sku: await productModel.getNextCode() } });
};

const photosRequired = () => new HttpError(400, 'Add a photo of the front and the back.', { code: 'PHOTOS_REQUIRED' });

/** Refuses a product that is already there under the same name, strength, form and maker. */
const refuseSame = async (client, product, exceptId) => {
  const same = await productModel.findSame(client, product, exceptId);
  if (!same) return;
  const { id: product_id, name, strength } = same;
  throw new HttpError(409, `${[name, strength].filter(Boolean).join(' ')} is already in the list.`,
    { code: 'SAME_PRODUCT', product_id, name, strength });
};

/**
 * POST /api/products/read-photos
 * Body: { front?, back? }, base64 JPEGs. What is printed on the box, for the form. Saves nothing but the count.
 */
exports.readPhotos = async (req, res) => {
  const sent = SIDES.filter((side) => req.body[side]);
  if (sent.length === 0) throw photosRequired();
  const photos = Object.fromEntries(sent.map((side) => [side, readPhoto(req.body[side], side)]));
  res.json({ success: true, data: await readBox(photos, { userId: req.user.id, purpose: 'product' }) });
};

/**
 * POST /api/products
 * Creates a product with its two photos and its barcodes. Without `sku` it gets the next free code. `location_id` says
 * where the first stock or expiry date belongs, so it is only needed with one of those.
 */
exports.createProduct = async (req, res, next) => {
  try {
    const sku = String(req.body.sku ?? '').trim();
    const scope = scopeLocation(req, res, req.body.location_id);
    if (!scope) return;
    const { locationId } = scope;
    const initQty = wholeNumber(req.body.initial_quantity || 0, 'The first stock');

    const fields = readFields(req.body);
    if (!fields.name || !fields.category_id) return res.status(400).json({ success: false, message: REQUIRED });
    if (sku && !validCode(sku)) return res.status(400).json({ success: false, message: CODE_MESSAGE });
    const firstExpiry = fields.track_expiry === false ? null : req.body.expiry_date;
    if (!locationId && (initQty > 0 || firstExpiry)) {
      return res.status(400).json({ success: false, message: 'Choose the site this first stock belongs to (location_id).' });
    }
    const barcodes = readBarcodes(req.body.barcodes) ?? [];
    const photos = readPhotos(req.body.photos);
    if (!photos.front || !photos.back) throw photosRequired();
    if (locationId && !(await locationModel.getLocationById(locationId))) {
      return res.status(404).json({ success: false, message: 'Site not found.' });
    }

    const { id } = await withTransaction(async (client) => {
      await productModel.lockCatalog(client);
      if (sku && await productModel.codeTaken(sku, null, client)) throw codeTaken();
      await refuseSame(client, fields);

      const created = await productModel.createProduct(client, { ...fields, sku: sku || await productModel.getNextCode(client) });
      await barcodeModel.replace(client, created.id, barcodes, req.user.id);
      await photoModel.save(client, created.id, photos, req.user.id);

      if (locationId) {
        // If an expiry date was provided, create an initial batch (with 0 quantity)
        // to "auto-track" that specific expiry date for this product at this location.
        if (firstExpiry) {
          await productModel.insertInitialBatch(client, {
            product_id: created.id,
            location_id: locationId,
            sku: created.sku,
            expiry_date: firstExpiry,
          });
        }
        // Also at 0: the product then shows at this site, as out of stock.
        await stockModel.incrementStock(client, created.id, locationId, initQty);
        await stockModel.syncBatches(client, 'add', created.id, locationId, initQty);
      }

      return created;
    });
    const product = await productModel.getProductById(id);

    // Log activity (fire-and-forget)
    void logActivity(req.user.id, 'CREATE_PRODUCT', 'products', id, {
      name: product.name,
      sku: product.sku,
      initial_quantity: initQty,
    }, locationId);

    notificationService.requestScan();
    return res.status(201).json({ success: true, data: product });
  } catch (err) {
    return next(productWriteError(err));
  }
};

/**
 * PUT /api/products/:id
 * Updates an existing product: what was not sent stays. `barcodes` is the whole list; a photo replaces that side.
 */
exports.updateProduct = async (req, res, next) => {
  try {
    const id = requireId(req.params.id, 'product');
    const fields = readFields(req.body);
    if (fields.name === null) return res.status(400).json({ success: false, message: REQUIRED });
    const code = req.body.sku === undefined ? undefined : String(req.body.sku ?? '').trim();
    if (code !== undefined && !validCode(code)) return res.status(400).json({ success: false, message: CODE_MESSAGE });
    const barcodes = readBarcodes(req.body.barcodes);
    const photos = readPhotos(req.body.photos);
    const newExpiry = fields.track_expiry ? req.body.expiry_date : null;

    await withTransaction(async (client) => {
      await productModel.lockCatalog(client);
      const current = await productModel.lockProduct(client, id);
      if (!current) throw new HttpError(404, 'Product not found.');
      if (code !== undefined && await productModel.codeTaken(code, id, client)) throw codeTaken();
      // Older data may hold two that are the same: both can still be edited, but none is made the same as another.
      const sent = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      const changed = { ...current, ...sent };
      if (!productModel.isSame(changed, current)) await refuseSame(client, changed, id);

      await productModel.updateProduct(client, id, { ...fields, sku: code });
      if (barcodes) await barcodeModel.replace(client, id, barcodes, req.user.id);
      await photoModel.save(client, id, photos, req.user.id);

      // A new expiry date goes on the product's INIT batch; with none yet, one is made at the site holding the most.
      if (newExpiry && await productModel.findInitBatchByProduct(client, id)) {
        await productModel.updateInitBatchExpiry(client, id, newExpiry);
      } else if (newExpiry) {
        const batchLocationId = await stockModel.getPrimaryLocationId(id, client);
        if (!batchLocationId) {
          throw new HttpError(400, 'This product is not at any site yet, so it has no expiry date. Receive stock first, with its expiry date.');
        }
        await productModel.insertInitialBatchFromProductSku(client, id, batchLocationId, newExpiry);
      }
    });

    // Log activity (fire-and-forget)
    void logActivity(req.user.id, 'UPDATE_PRODUCT', 'products', id, {
      updatedFields: [...Object.keys(fields), 'sku', 'barcodes', 'photos', 'expiry_date'].filter((field) => req.body[field] !== undefined),
    });

    notificationService.requestScan();
    return res.json({ success: true, data: await productModel.getProductById(id) });
  } catch (err) {
    return next(productWriteError(err));
  }
};

/**
 * GET /api/products/:id/photos/:side
 * One photo, or with ?size=thumb the small one. The browser may keep it but asks each time whether it is still the same.
 */
exports.getPhoto = async (req, res) => {
  const small = req.query.size === 'thumb';
  const photo = await photoModel.find(requireId(req.params.id, 'product'), req.params.side, small);
  if (!photo) return res.status(404).json({ success: false, message: 'This product has no such photo.' });
  const etag = `"${req.params.side}-${small ? 'thumb' : 'image'}-${photo.version}"`;
  res.set({ 'Cache-Control': 'private, no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff' });
  if (req.get('If-None-Match')?.includes(etag)) return res.status(304).end(); // by hand, as in syncController
  return res.type('image/jpeg').send(photo.bytes);
};

/**
 * PUT /api/products/:id/barcodes/:barcodeId/pack-size
 * How many are inside a pack, asked at its first scan. Once answered, only people who edit products change it.
 */
exports.setPackSize = async (req, res) => {
  const productId = requireId(req.params.id, 'product');
  const barcodeId = requireId(req.params.barcodeId, 'barcode');
  const size = packSize(req.body.pack_size);
  const { changed, barcode } = await withTransaction(async (client) => {
    const current = await barcodeModel.lock(client, barcodeId, productId);
    if (!current) throw new HttpError(404, 'Barcode not found.');
    if (current.pack_size === size) return { changed: false, barcode: current };
    if (current.pack_size !== null && !can(req.user.role, 'products.edit')) {
      throw new HttpError(409, `Someone already set this pack to ${current.pack_size}. Ask an admin to change it.`,
        { code: 'PACK_SIZE_SET', pack_size: current.pack_size });
    }
    return { changed: true, barcode: await barcodeModel.setPackSize(client, barcodeId, size) };
  });
  if (changed) void logActivity(req.user.id, 'SET_PACK_SIZE', 'products', productId, { code: barcode.code, pack_size: size });
  res.json({ success: true, data: barcode });
};

/**
 * DELETE /api/products/:id
 * Soft-deletes a product.
 */
exports.deleteProduct = async (req, res, next) => {
  try {
    // sp_soft_delete_product answers 404 (through the error handler) when the product is missing or already deleted.
    await callProcedure('sp_soft_delete_product', [req.params.id, req.user.id]);

    // Log activity (fire-and-forget)
    void logActivity(req.user.id, 'DELETE_PRODUCT', 'products', Number(req.params.id));

    notificationService.requestScan();
    return res.json({ success: true, message: 'Product deleted successfully.' });
  } catch (err) {
    return next(err);
  }
};

/**
 * POST /api/products/:id/set-stock
 * Body: { target_quantity: number, location_id?: number }
 *
 * Sets the product's total on-hand quantity to `target_quantity` (without `sites.all`: the quantity at the person's
 * own site). The delta is applied as a single stock adjustment at the chosen site, or at the one currently holding
 * the most stock if none was supplied. The adjustment is recorded under an auto-created MANUAL_EDIT reason code so
 * the audit trail stays intact.
 *
 * Returns 409 if one site can't absorb the delta (e.g. the total must drop to 0 but the chosen site only holds part
 * of the stock). In that case the user has to redistribute via the Adjustments page.
 */
exports.setStock = async (req, res, next) => {
  try {
    const productId = requireId(req.params.id, 'product');
    const { target_quantity: targetRaw, location_id: requestedLocation } = req.body || {};
    const targetQuantity = wholeNumber(targetRaw, 'The total');

    // Permission checks happen here, before the transaction opens.
    const scope = scopeLocation(req, res, requestedLocation);
    if (!scope) return;

    const product = await productModel.getProductById(productId, can(req.user.role, 'sites.all') ? null : scope.locationId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const currentTotal = Number(product.total_stock);
    const delta = targetQuantity - currentTotal;
    if (delta === 0) {
      return res.json({ success: true, message: 'No change.', data: { delta: 0 } });
    }

    const locationId = scope.locationId ?? await stockModel.getPrimaryLocationId(productId);
    if (!locationId) {
      return res.status(409).json({ success: false, message: 'This product is not at any site yet. Choose a site for its first stock.' });
    }

    const reason = await reasonCodeModel.ensure('MANUAL_EDIT');
    const adjustmentType = delta > 0 ? 'INCREASE' : 'DECREASE';
    const quantityChange = Math.abs(delta);

    const adjustmentId = await withTransaction(async (client) => {
      const [{ quantity: available }] = await stockModel.lockStock(client, [productId], [locationId]);
      if (available + delta < 0) {
        throw new HttpError(409, `The chosen site only holds ${available} units. Use the Adjustments page to change stock at more than one site.`);
      }

      // sp_adjust_stock saves the adjustment, moves the stock and keeps the batches in step.
      const { p_adjustment_id } = await call(client, 'sp_adjust_stock', [
        productId, locationId, adjustmentType, quantityChange, reason.id, req.user.id,
        `Total stock set to ${targetQuantity} from Products page (was ${currentTotal}).`, null, null, null,
      ]);
      return p_adjustment_id;
    });

    void logActivity(req.user.id, `STOCK_${adjustmentType}`, 'products', productId, {
      via: 'set-stock',
      target_quantity: targetQuantity,
      previous_total: currentTotal,
      delta,
      location_id: locationId,
    }, locationId);
    notificationService.requestScan();

    return res.json({
      success: true,
      data: {
        product_id: productId,
        location_id: locationId,
        delta,
        target_quantity: targetQuantity,
        adjustment_id: adjustmentId,
      },
    });
  } catch (err) {
    return next(err);
  }
};

/**
 * POST /api/products/:id/adjust-stock
 * Body: { changes: [{ location_id, target_quantity }, ...] }
 *
 * Applies per-location stock changes in a single transaction. For each
 * change, calculates the delta between the location's current quantity
 * and the requested target, then creates an INCREASE or DECREASE stock
 * adjustment for that location. Rolls back the whole batch if any single
 * change is invalid (negative target, insufficient stock to decrement,
 * etc.), so partial saves never happen.
 *
 * Unlike `setStock`, this endpoint never picks a primary location —
 * every change is location-scoped. Suited for the per-location editor on
 * the Products page.
 */
exports.adjustStock = async (req, res, next) => {
  try {
    const productId = requireId(req.params.id, 'product');
    const changes = Array.isArray(req.body && req.body.changes) ? req.body.changes : [];
    if (changes.length === 0) {
      return res.status(400).json({ success: false, message: 'No changes supplied.' });
    }

    // Validate every entry up front so we don't open a transaction for
    // input we'll reject anyway.
    const normalized = [];
    for (const c of changes) {
      const locationId = siteId(c && c.location_id);
      if (!locationId) {
        return res.status(400).json({ success: false, message: 'Each change needs a valid location_id.' });
      }
      const target = wholeNumber(c.target_quantity, 'The total');
      // Every row's location must be in scope for the caller.
      const rowScope = scopeLocation(req, res, locationId);
      if (!rowScope) return;
      normalized.push({ location_id: locationId, target_quantity: target });
    }

    const product = await productModel.getProductById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    // Adjustments are categorized as MANUAL_EDIT without forcing the operator to pick a reason.
    const reason = await reasonCodeModel.ensure('MANUAL_EDIT');

    const applied = await withTransaction(async (client) => {
      const done = [];
      // Read the current quantities under row locks so concurrent edits don't race each other.
      const rows = await stockModel.lockStock(client, [productId], normalized.map((c) => c.location_id));
      const current = new Map(rows.map((r) => [r.location_id, r.quantity]));
      for (const change of normalized) {
        const currentQty = current.get(change.location_id);
        const delta = change.target_quantity - currentQty;
        if (delta === 0) continue;
        current.set(change.location_id, change.target_quantity);

        const adjustmentType = delta > 0 ? 'INCREASE' : 'DECREASE';
        const quantityChange = Math.abs(delta);

        // sp_adjust_stock saves the adjustment, moves the stock and keeps the batches in step.
        const { p_adjustment_id } = await call(client, 'sp_adjust_stock', [
          productId, change.location_id, adjustmentType, quantityChange, reason.id, req.user.id,
          `Set to ${change.target_quantity} from Products page (was ${currentQty}).`, null, null, null,
        ]);

        done.push({
          location_id: change.location_id,
          delta,
          target_quantity: change.target_quantity,
          adjustment_id: p_adjustment_id,
        });
      }
      return done;
    });

    if (applied.length > 0) {
      void logActivity(req.user.id, 'ADJUST_STOCK_BATCH', 'products', productId, {
        via: 'products-page',
        applied,
      });
      notificationService.requestScan();
    }

    return res.json({ success: true, data: { product_id: productId, applied } });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/products/:id/stock
 * Returns stock levels per location for a product.
 */
exports.getProductStock = async (req, res, next) => {
  try {
    const { locationId } = scopeLocation(req, res);
    const product = await productModel.getProductById(req.params.id, locationId);

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const stock = await stockModel.getStockByProduct(req.params.id, locationId);
    return res.json({ success: true, data: stock });
  } catch (err) {
    return next(err);
  }
};
