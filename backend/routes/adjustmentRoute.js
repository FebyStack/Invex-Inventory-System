const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const adjustmentController = require('../controllers/adjustmentController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// Only for reading: the stock changes by stock in and out, transfers, counts, write-offs and undo.
router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/adjustments
router.get('/', asyncHandler(adjustmentController.getAllAdjustments));

// GET    /api/adjustments/:id
router.get('/:id', asyncHandler(adjustmentController.getAdjustmentById));

module.exports = router;
