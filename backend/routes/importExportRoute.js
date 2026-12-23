const express = require('express');
const router = express.Router();
const importExportController = require('../controllers/importExportController');
const upload = require('../src/middleware/uploadMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');

// Mounted at '/api', so a router.use() here would guard every other router's paths too: each route has its own check.
// authenticate and requireAssignedLocation run in app.js.

// Import Products — two-step flow:
//   POST /import/products         → parse + validate the upload, returns rows
//   POST /import/products/commit  → create products from the reviewed rows
router.post('/import/products', requireCan('products.edit'), upload.single('file'), asyncHandler(importExportController.importProducts));
router.post('/import/products/commit', requireCan('products.edit'), asyncHandler(importExportController.commitImportedProducts));

// Export Routes
router.get('/export/products', requireCan('records.view'), importExportController.exportProducts);
router.get('/export/stock-report', requireCan('records.view'), importExportController.exportStockReport);
router.get('/export/movement-log', requireCan('records.view'), importExportController.exportMovementLog);
router.get('/export/records', requireCan('records.view'), asyncHandler(importExportController.exportRecords));
router.get('/export/transfers', requireCan('records.view'), asyncHandler(importExportController.exportTransfers));
router.get('/export/forecast', requireCan('analytics.view'), importExportController.exportForecast);

module.exports = router;
