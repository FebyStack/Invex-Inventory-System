const batchModel = require('../models/batchModel');
const countModel = require('../models/countModel');
const { scopeLocation } = require('../src/utils/locationScope');

/**
 * GET /api/dashboard/urgent-batches
 * Returns the count of expiring batches (<= 30 days) and top 10 most urgent.
 */
exports.getUrgentBatches = async (req, res, next) => {
  try {
    const days = parseInt(req.query.days, 10) || 30;
    const { locationId } = scopeLocation(req, res);

    const [expiringCount, urgentItems] = await Promise.all([
      batchModel.countExpiringWithStock(days, locationId),
      batchModel.getMostUrgentBatches(10, locationId),
    ]);

    return res.json({
      success: true,
      data: { expiringCount, urgentItems: await countModel.hide(req.user, urgentItems, ['quantity']) }
    });
  } catch (error) {
    return next(error);
  }
};
