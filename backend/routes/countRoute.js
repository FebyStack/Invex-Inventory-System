const express = require('express');
const router = express.Router();
const { requireCan } = require('../src/utils/capabilities');
const countController = require('../controllers/countController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// A count is saved as a record: POST /api/sync, kind `count` (services/records/count).

// GET    /api/counts/today
router.get('/today', requireCan('stock.count'), asyncHandler(countController.today));

// GET    /api/counts
router.get('/', requireCan('records.view'), asyncHandler(countController.list));

module.exports = router;
