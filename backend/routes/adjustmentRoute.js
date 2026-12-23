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

// POST   /api/adjustments           (the controller holds staff to their own site)
router.post('/', requireCan('stock.move'), asyncHandler(adjustmentController.createAdjustment));

// DELETE /api/adjustments/:id
router.delete('/:id', requireCan('records.undo'), asyncHandler(adjustmentController.deleteAdjustment));

module.exports = router;
