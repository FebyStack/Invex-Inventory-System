const adjustmentModel = require('../models/adjustmentModel');
const productModel = require('../models/productModel');
const reasonCodeModel = require('../models/reasonCodeModel');
const stockModel = require('../src/models/stockModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { siteId } = require('../src/utils/ids');
const { requireId, optionalId, wholeNumber } = require('../src/utils/input');
const { logActivity } = require('../src/utils/logger');
const { withTransaction } = require('../src/utils/transaction');
const { callProcedure } = require('../src/utils/callProcedure');
const notificationService = require('../services/notificationService');

/**
 * GET /api/adjustments
 */
exports.getAllAdjustments = async (req, res, next) => {
  try {
    const { product_id, adjustment_type } = req.query;
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const adjustments = await adjustmentModel.getAllAdjustments({
      product_id,
      location_id: scope.locationId,
      adjustment_type,
    });
    return res.json({ success: true, count: adjustments.length, data: adjustments });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/adjustments/:id
 */
exports.getAdjustmentById = async (req, res, next) => {
  try {
    const adjustment = await adjustmentModel.getAdjustmentById(req.params.id);
    if (!adjustment || !seesSite(req.user, adjustment.location_id, adjustment.to_location_id)) {
      return res.status(404).json({ success: false, message: 'Adjustment not found.' });
    }
    return res.json({ success: true, data: adjustment });
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/adjustments
 * Strict validation + transactional stock update.
 */
exports.createAdjustment = async (req, res, next) => {
  try {
    const { product_id: rawProduct, batch_id: rawBatch, adjustment_type, quantity_change, reason_code_id: rawReason, notes } = req.body;
    const location_id = siteId(req.body.location_id);
    const to_location_id = siteId(req.body.to_location_id);

    // --- Validation ---
    if (!rawProduct || !location_id || !adjustment_type || !quantity_change || !rawReason) {
      return res.status(400).json({
        success: false,
        message: 'product_id, location_id, adjustment_type, quantity_change, and reason_code_id are required.',
      });
    }

    if (!stockModel.ADJUSTMENT_TYPES.includes(adjustment_type)) {
      return res.status(400).json({
        success: false,
        message: 'adjustment_type must be INCREASE, DECREASE, or TRANSFER.',
      });
    }

    if (adjustment_type === 'TRANSFER' && !to_location_id) {
      return res.status(400).json({
        success: false,
        message: 'to_location_id is required for transfers.',
      });
    }

    if (adjustment_type === 'TRANSFER' && location_id === to_location_id) {
      return res.status(400).json({
        success: false,
        message: 'Source and destination sites must be different.',
      });
    }

    // Without `sites.all` people adjust their own site. A TRANSFER moves stock out of location_id, so that side must
    // be theirs; the destination may be any site.
    if (!scopeLocation(req, res, location_id)) return;

    const product_id = requireId(rawProduct, 'product');
    const reason_code_id = requireId(rawReason, 'reason');
    const batch_id = optionalId(rawBatch, 'batch');
    const qty = wholeNumber(quantity_change, 'The quantity', 1);

    // Validate reason code exists and is not soft-deleted
    const reasonCode = await reasonCodeModel.getById(reason_code_id);
    if (!reasonCode) {
      return res.status(400).json({
        success: false,
        message: 'Reason code not found or has been deleted.',
      });
    }

    // Validate adjustment_type matches what the reason code allows
    if (reasonCode.adjustment_type !== 'BOTH' && reasonCode.adjustment_type !== adjustment_type) {
      return res.status(400).json({
        success: false,
        message: `Reason code "${reasonCode.code}" only allows ${reasonCode.adjustment_type} adjustments, but you requested ${adjustment_type}.`,
      });
    }

    // sp_adjust_stock saves the adjustment, moves the stock and keeps the batches in step, in one transaction.
    // The saved row and the product name (for the log) are read after.
    const toLocation = adjustment_type === 'TRANSFER' ? to_location_id : null;
    const { adjustment, productName } = await callProcedure(
      'sp_adjust_stock',
      [product_id, location_id, adjustment_type, qty, reason_code_id, req.user.id, notes || null, batch_id, toLocation, null],
      {
        before: async (client) => {
          await stockModel.lockStock(client, [product_id], [location_id, toLocation].filter(Boolean));
          if (batch_id) await stockModel.requireBatch(client, batch_id, product_id, location_id);
        },
        after: async (client, { p_adjustment_id }) => ({
          adjustment: await adjustmentModel.getCreatedAdjustment(client, p_adjustment_id),
          productName: await productModel.getProductName(product_id, client),
        }),
      }
    );

    // Log activity
    void logActivity(req.user.id, `STOCK_${adjustment_type}`, 'stock_adjustments', adjustment.id, {
      product_id,
      product_name: productName,
      location_id,
      to_location_id: adjustment_type === 'TRANSFER' ? to_location_id : null,
      quantity_change: qty,
      reason: reasonCode.code,
    });

    // Trigger notification scan
    notificationService.requestScan();

    return res.status(201).json({ success: true, data: adjustment });
  } catch (error) {
    if (error.message.includes('Insufficient stock')) {
      return res.status(400).json({ success: false, message: error.message });
    }
    return next(error);
  }
};

/**
 * DELETE /api/adjustments/:id
 * Soft-delete and reverse the stock change.
 */
exports.deleteAdjustment = async (req, res, next) => {
  try {
    const { id } = req.params;

    // Check exists
    const existing = await adjustmentModel.getAdjustmentById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Adjustment not found.' });
    }

    const deleted = await withTransaction(async (client) => {
      await stockModel.lockStock(client, [existing.product_id], [existing.location_id, existing.to_location_id].filter(Boolean));
      // 1. Soft-delete
      const row = await adjustmentModel.softDeleteAdjustment(id, client);

      // 2. Undo its stock movement
      await stockModel.applyMovement(client, row.adjustment_type, {
        productId: row.product_id,
        from: row.location_id,
        to: row.to_location_id,
        qty: row.quantity_change,
        batch: { id: row.batch_id },
      }, { reverse: true });

      return row;
    });

    void logActivity(req.user.id, 'DELETE_ADJUSTMENT', 'stock_adjustments', deleted.id);

    // Trigger notification scan after reversal
    notificationService.requestScan();

    return res.json({ success: true, message: 'Adjustment deleted and stock reversed.' });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/products/:id/history
 * Returns the full movement ledger for a product.
 */
exports.getProductHistory = async (req, res, next) => {
  try {
    const scope = scopeLocation(req, res, req.query.location_id);
    if (!scope) return;
    const history = await adjustmentModel.getProductHistory(req.params.id, scope.locationId);
    return res.json({ success: true, count: history.length, data: history });
  } catch (error) {
    return next(error);
  }
};
