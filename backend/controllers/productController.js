const productModel = require('../models/productModel');
const stockModel = require('../src/models/stockModel');
const locationModel = require('../models/locationModel');
const { logActivity } = require('../src/utils/logger');
const { scopeLocation } = require('../src/utils/locationScope');
const countModel = require('../models/countModel');
const { can } = require('../src/utils/capabilities');
const { requireId, wholeNumber } = require('../src/utils/input');
const { SIDES, readFields, readLevels, readPhotos, readBarcodes, packSize } = require('../src/utils/productInput');
const { readPhoto } = require('../src/utils/jpeg');
const { withTransaction, HttpError } = require('../src/utils/transaction');
const { callProcedure } = require('../src/utils/callProcedure');
const photoModel = require('../models/productPhotoModel');
const barcodeModel = require('../models/productBarcodeModel');
const reviewModel = require('../models/reviewModel');
const { readBox } = require('../services/photoReadService');
const { packSizeReview, movePieces, deliver } = require('../services/records/stock');
const notificationService = require('../services/notificationService');

const CODE_MESSAGE = 'The code must have 1 to 50 characters.';
const validCode = (sku) => typeof sku === 'string' && sku.length >= 1 && sku.length <= 50;

const REQUIRED = 'A product needs a name and a category.';

const codeTaken = () => new HttpError(409, 'Another product already uses this code. Choose another one.', { code: 'CODE_TAKEN' });

/** Database refusals of a product write, as 4xx answers. */
const productWriteError = (err) => {
  if (err.code === '23505') return codeTaken();
  if (err.message && err.message.includes('soft-deleted record')) {
    return new HttpError(400, 'That category or supplier was deleted. Choose another one.');
  }
  if (err.code === '23503') {
    return new HttpError(400, `That ${/supplier/.test(err.constraint) ? 'supplier' : 'category'} does not exist. Choose another one.`);
  }
  if (err.code === '23502') return new HttpError(400, REQUIRED);
  if (['22P02', '22003'].includes(err.code)) return new HttpError(400, 'The category, supplier or price is not a valid number.');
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
    return res.json({ success: true, data: await countModel.hide(req.user, products, ['location_stock', 'total_stock'].filter((field) => field in (products[0] ?? {}))) });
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
    const product = await productModel.getProductById(requireId(req.params.id, 'product'), scopeLocation(req, res).locationId);

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const [data] = await countModel.hide(req.user, [product], ['total_stock']);
    return res.json({ success: true, data });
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

/** Saves the levels of some sites; every one of them must be an active site. */
const saveLevels = async (client, productId, levels) => {
  if (!levels.length) return;
  if (!await locationModel.allActive(client, levels.map((l) => l.location_id))) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
  await stockModel.setLevels(client, productId, levels);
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
    const levels = readLevels(req.body.levels);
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
        // Also at 0: the product then shows at this site, as out of stock.
        await stockModel.lockStock(client, [created.id], [locationId]);
        // If an expiry date was provided, create an initial batch (with 0 quantity)
        // to "auto-track" that specific expiry date for this product at this location.
        const first = firstExpiry && await productModel.insertInitialBatch(client, {
          product_id: created.id,
          location_id: locationId,
          sku: created.sku,
          expiry_date: firstExpiry,
        });
        const batch_id = first?.id ?? (created.track_expiry && initQty ? await countModel.undatedLot(client, created.id, locationId) : null);
        const lines = [{ location_id: locationId, product_id: created.id, batch_id, quantity: initQty }];
        await movePieces(client, lines, locationId, 1);
        await deliver(client, req.user, 'First stock', lines, new Map([[created.id, created]]));
      }
      await saveLevels(client, created.id, levels);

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
    const levels = readLevels(req.body.levels);
    const photos = readPhotos(req.body.photos);
    // The form of before sent back the date it was shown.
    const date = fields.track_expiry && req.body.expiry_date;
    const shown = date && await productModel.getProductById(id);
    if (shown && shown.initial_expiry_date !== date) {
      throw new HttpError(409, 'Nothing was saved: the expiry date of a lot is changed on the Lots page.', { code: 'CHANGE_LOT_DATE' });
    }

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
      await saveLevels(client, id, levels);
      if (fields.track_expiry) await stockModel.undatedLots(client, id);
    });

    // Log activity (fire-and-forget)
    void logActivity(req.user.id, 'UPDATE_PRODUCT', 'products', id, {
      updatedFields: [...Object.keys(fields), 'sku', 'barcodes', 'levels', 'photos'].filter((field) => req.body[field] !== undefined),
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
 * How many are inside a pack, asked at its first scan. Once answered, only people who edit products change it. They get to
 * see what others answered (a review).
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
    if (!can(req.user.role, 'products.edit')) {
      await reviewModel.insert(client, { ...packSizeReview(productId, current, size), location_id: req.user.location_id, user_id: req.user.id, device_id: req.user.device?.id });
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
    const id = requireId(req.params.id, 'product');
    // sp_soft_delete_product answers 404 (through the error handler) when the product is missing or already deleted, and 409
    // while a site has pieces of it, an order or a transfer is open or something waits to be reviewed.
    await callProcedure('sp_soft_delete_product', [id, req.user.id]);

    // Log activity (fire-and-forget)
    void logActivity(req.user.id, 'DELETE_PRODUCT', 'products', id);

    notificationService.requestScan();
    return res.json({ success: true, message: 'Product deleted successfully.' });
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
    const id = requireId(req.params.id, 'product');
    const product = await productModel.getProductById(id, locationId);

    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const stock = await stockModel.getStockByProduct(id, locationId);
    return res.json({ success: true, data: await countModel.hide(req.user, stock, ['quantity']) });
  } catch (err) {
    return next(err);
  }
};
