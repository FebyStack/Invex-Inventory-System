const adjustmentModel = require('../models/adjustmentModel');
const { scopeLocation, seesSite } = require('../src/utils/locationScope');
const { requireId } = require('../src/utils/input');
const { everySite } = require('../src/utils/capabilities');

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
      hide: !everySite(req.user),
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
    const adjustment = await adjustmentModel.getAdjustmentById(requireId(req.params.id, 'adjustment'), !everySite(req.user));
    if (!adjustment || !seesSite(req.user, adjustment.location_id, adjustment.to_location_id)) {
      return res.status(404).json({ success: false, message: 'Adjustment not found.' });
    }
    return res.json({ success: true, data: adjustment });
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
    const history = await adjustmentModel.getProductHistory(requireId(req.params.id, 'product'), scope.locationId, !everySite(req.user));
    return res.json({ success: true, count: history.length, data: history });
  } catch (error) {
    return next(error);
  }
};
