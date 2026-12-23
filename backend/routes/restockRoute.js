const express = require('express');
const router = express.Router();
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');
const restockController = require('../controllers/restockController');

// Mounted at '/api' for restock.pdf, so each route has its own check. authenticate and requireAssignedLocation run in app.js.
router.get('/restock', requireCan('records.view'), asyncHandler(restockController.list));
router.get('/restock.pdf', requireCan('records.view'), asyncHandler(restockController.pdf));
router.get('/restock/suggestions', requireCan('products.edit'), asyncHandler(restockController.suggestions));
router.post('/restock/ordered', requireCan('restock.order'), asyncHandler(restockController.ordered));
router.post('/restock/orders/:id/cancel', requireCan('restock.order'), asyncHandler(restockController.cancel));
router.post('/restock/levels', requireCan('products.edit'), asyncHandler(restockController.levels));

module.exports = router;
