const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const reasonCodeController = require('../controllers/reasonCodeController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/reason-codes
router.get('/', asyncHandler(reasonCodeController.getAll));

// GET    /api/reason-codes/:id
router.get('/:id', asyncHandler(reasonCodeController.getById));

// POST   /api/reason-codes
router.post('/', requireCan('settings.manage'), asyncHandler(reasonCodeController.create));

// DELETE /api/reason-codes/:id
router.delete('/:id', requireCan('settings.manage'), asyncHandler(reasonCodeController.remove));

module.exports = router;
