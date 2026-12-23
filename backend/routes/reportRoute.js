const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');

// Protect all routes
router.use(authenticate);

// Reports API
// The Dashboard page: everyone, held to their own site without `sites.all`.
router.get('/dashboard', requireCan('records.view'), reportController.getDashboardData);
router.get('/low-stock', requireCan('records.view'), reportController.getLowStock);

router.get('/expiring', requireCan('analytics.view'), reportController.getExpiringBatches);
router.get('/stock-summary', requireCan('analytics.view'), reportController.getStockSummary);
router.get('/movement-log', requireCan('analytics.view'), reportController.getMovementLog);
router.get('/site-comparison', requireCan('analytics.view'), asyncHandler(reportController.getSiteComparison));
router.get('/write-offs', requireCan('analytics.view'), reportController.getWriteOffs);

module.exports = router;
