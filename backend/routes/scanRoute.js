const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireAssignedLocation } = require('../middleware/roleMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const { readJson } = require('../middleware/readInput');
const scanController = require('../controllers/scanController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// Mounted before app.js's own body parser: one photo fits in 3 MB. Nothing that is sent here is saved.
router.use(authenticate, requireAssignedLocation, requireCan('stock.move'));

// POST   /api/scan/code
router.post('/code', readJson(), asyncHandler(scanController.code));

// POST   /api/scan/photo
router.post('/photo', readJson('3mb'), asyncHandler(scanController.photo));

module.exports = router;
