const express = require('express');
const router = express.Router();
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');
const labelController = require('../controllers/labelController');

// Mounted at '/api' for labels.pdf, so each route has its own check. authenticate and requireAssignedLocation run in app.js.
router.post('/labels', requireCan('products.edit'), asyncHandler(labelController.create));
router.get('/labels', requireCan('products.edit'), asyncHandler(labelController.list));
router.get('/labels.pdf', requireCan('products.edit'), asyncHandler(labelController.pdf));
router.post('/labels/:id/void', requireCan('products.edit'), asyncHandler(labelController.cancel));

module.exports = router;
