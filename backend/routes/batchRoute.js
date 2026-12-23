const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const batchController = require('../controllers/batchController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

router.get('/', asyncHandler(batchController.getAllBatches));
router.get('/expiring', asyncHandler(batchController.getExpiringBatches));
router.get('/expired', asyncHandler(batchController.getExpiredBatches));
router.get('/:id', asyncHandler(batchController.getBatchById));
router.put('/:id/expiry', requireCan('stock.correct'), asyncHandler(batchController.changeExpiry));

module.exports = router;
