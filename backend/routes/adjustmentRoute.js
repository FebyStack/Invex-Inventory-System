const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const adjustmentController = require('../controllers/adjustmentController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/adjustments
router.get('/', asyncHandler(adjustmentController.getAllAdjustments));

// GET    /api/adjustments/:id
router.get('/:id', asyncHandler(adjustmentController.getAdjustmentById));

// POST   /api/adjustments
router.post('/', requireCan('stock.correct'), asyncHandler(adjustmentController.createAdjustment));

module.exports = router;
