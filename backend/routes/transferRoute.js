const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const transferController = require('../controllers/transferController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/transfers
router.get('/', asyncHandler(transferController.getAllTransfers));

// GET    /api/transfers/:id
router.get('/:id', asyncHandler(transferController.getTransferById));

// POST   /api/transfers
router.post('/', requireCan('stock.move'), asyncHandler(transferController.createTransfer));

// DELETE /api/transfers/:id
router.delete('/:id', requireCan('records.undo'), asyncHandler(transferController.deleteTransfer));

module.exports = router;
