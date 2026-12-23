const adjustmentModel = require('../models/adjustmentModel');
const productModel = require('../models/productModel');
const reasonCodeModel = require('../models/reasonCodeModel');
const stockModel = require('../src/models/stockModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { siteId } = require('../src/utils/ids');
const { requireId, optionalId, wholeNumber, isDate, checkText } = require('../src/utils/input');
const { HttpError } = require('../src/utils/transaction');
const { logActivity } = require('../src/utils/logger');
const { callProcedure } = require('../src/utils/callProcedure');
const { openStock } = require('../services/records/stock');
const { findLot, addLot, lotDiffers } = require('../services/records/stockIn');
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

/** The id of the lot that added pieces go to when none was chosen; null for a product that tracks none. */
const lotToFill = async (client, product_id, location_id, lot, expiry) => {
  const product = (await openStock(client, location_id, [{ product_id }])).get(product_id);
  if (!expiry && !product.track_expiry) return null;
  if (!expiry) {
    throw new HttpError(400, 'Choose the lot these pieces go to, or enter the expiry date of a new one. If this page does not ask for a lot, reload it.', { code: 'LOT_REQUIRED' });
  }
  const name = lot || `EXP ${expiry}`;
  const found = await findLot(client, product, name, expiry);
  if (found && found.expiry !== expiry) throw lotDiffers(product, found, true);
  return (found || await addLot(client, product, location_id, name, expiry)).id;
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
    checkText(req.body, { lot: 50 });
    const expiry = req.body.expiry_date || null;
    if (expiry && !isDate(expiry)) throw new HttpError(400, 'Enter a real expiry date.');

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
    const params = [product_id, location_id, adjustment_type, qty, reason_code_id, req.user.id, notes || null, batch_id, toLocation, null];
    const { adjustment, productName } = await callProcedure(
      'sp_adjust_stock',
      params,
      {
        before: async (client) => {
          await stockModel.lockStock(client, [product_id], [location_id, toLocation].filter(Boolean));
          const chosen = batch_id && await stockModel.requireBatch(client, batch_id, product_id, location_id);
          if (chosen && adjustment_type === 'DECREASE' && chosen.quantity < qty) {
            throw new HttpError(409, `Lot ${chosen.batch_no} has only ${chosen.quantity} here. Take those off, then the rest from another lot.`,
              { code: 'NOT_ENOUGH', left: chosen.quantity });
          }
          if (!chosen && adjustment_type === 'INCREASE') params[7] = await lotToFill(client, product_id, location_id, req.body.lot?.trim(), expiry);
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
