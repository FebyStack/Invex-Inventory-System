const batchModel = require('../models/batchModel');
const productModel = require('../models/productModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { logActivity } = require('../src/utils/logger');
const { requireId, wholeNumber, checkText } = require('../src/utils/input');
const notificationService = require('../services/notificationService');

/**
 * GET /api/batches
 */
exports.getAllBatches = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const batches = await batchModel.getAllBatches(scope.locationId);
    return res.json({ success: true, data: batches });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/batches/expiring
 * Must be declared BEFORE /:id so it doesn't match as an ID.
 */
exports.getExpiringBatches = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const days = parseInt(req.query.days, 10) || 30;
    const expiring = await batchModel.getExpiringBatches(days, scope.locationId);
    return res.json({ success: true, data: expiring });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/batches/:id
 */
exports.getBatchById = async (req, res, next) => {
  try {
    const batch = await batchModel.getBatchById(req.params.id);
    if (!batch || !seesSite(req.user, batch.location_id)) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }
    return res.json({ success: true, data: batch });
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/batches
 */
exports.createBatch = async (req, res, next) => {
  try {
    const { product_id, batch_no, quantity, expiry_date } = req.body;
    const scope = scopeLocation(req, res, req.body.location_id);
    if (!scope) return;
    const location_id = scope.locationId;

    if (!product_id || !location_id || !batch_no || quantity === undefined || !expiry_date) {
      return res.status(400).json({ success: false, message: 'Missing required batch fields.' });
    }

    checkText(req.body, { batch_no: 50 });
    const productId = requireId(product_id, 'product');
    const amount = wholeNumber(quantity, 'The quantity');

    // Validation: Product must have track_expiry = TRUE
    const product = await productModel.getProductById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }
    if (!product.track_expiry) {
      return res.status(400).json({ success: false, message: 'Cannot create batch: Product does not track expiry.' });
    }

    const batch = await batchModel.createBatch({ product_id: productId, location_id, batch_no, quantity: amount, expiry_date });
    void logActivity(req.user.id, 'CREATE_BATCH', 'product_batches', batch.id, { batch_no });

    notificationService.requestScan();
    return res.status(201).json({ success: true, data: batch });
  } catch (error) {
    // Unique constraint violation check
    if (error.code === '23505') {
      return res.status(400).json({ success: false, message: 'Batch already exists for this product and site.' });
    }
    return next(error);
  }
};

/**
 * PUT /api/batches/:id
 */
exports.updateBatch = async (req, res, next) => {
  try {
    const { batch_no, expiry_date } = req.body;
    checkText(req.body, { batch_no: 50 });
    const quantity = req.body.quantity === undefined ? undefined : wholeNumber(req.body.quantity, 'The quantity');
    const updated = await batchModel.updateBatch(req.params.id, { batch_no, quantity, expiry_date });
    
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }

    void logActivity(req.user.id, 'UPDATE_BATCH', 'product_batches', updated.id, { batch_no });
    notificationService.requestScan();
    return res.json({ success: true, data: updated });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(400).json({ success: false, message: 'Another batch with this number already exists.' });
    }
    return next(error);
  }
};

/**
 * DELETE /api/batches/:id
 */
exports.deleteBatch = async (req, res, next) => {
  try {
    const deleted = await batchModel.softDeleteBatch(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }
    
    void logActivity(req.user.id, 'DELETE_BATCH', 'product_batches', req.params.id);
    notificationService.requestScan();
    return res.json({ success: true, message: 'Batch deleted successfully.' });
  } catch (error) {
    // Prevent deletion if linked to order items or adjustments
    if (error.code === '23503') {
      return res.status(400).json({ success: false, message: 'Cannot delete batch: It is linked to existing orders or adjustments.' });
    }
    return next(error);
  }
};
