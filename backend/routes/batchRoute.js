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
router.get('/:id', asyncHandler(batchController.getBatchById));
router.post('/', requireCan('products.edit'), asyncHandler(batchController.createBatch));
router.put('/:id', requireCan('products.edit'), asyncHandler(batchController.updateBatch));
router.delete('/:id', requireCan('products.edit'), asyncHandler(batchController.deleteBatch));

module.exports = router;
