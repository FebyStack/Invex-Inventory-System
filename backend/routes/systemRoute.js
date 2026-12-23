const express = require('express');
const router = express.Router();
const { requireCan } = require('../src/utils/capabilities');
const systemController = require('../controllers/systemController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(requireCan('system.view'));

router.get('/health', asyncHandler(systemController.health));
router.post('/backup', asyncHandler(systemController.backup));

module.exports = router;
