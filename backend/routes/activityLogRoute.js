const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const ctrl = require('../controllers/activityLogController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('logs.view'));

router.get('/', asyncHandler(ctrl.list));
router.get('/facets', asyncHandler(ctrl.facets));

module.exports = router;
