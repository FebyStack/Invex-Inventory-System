const express = require('express');
const router = express.Router();
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');
const pushController = require('../controllers/pushController');

// Signed in (app.js), and may see records: everyone, and a shared device.
router.use(requireCan('records.view'));

router.get('/key', pushController.key);
router.post('/subscribe', asyncHandler(pushController.subscribe));
router.delete('/subscribe', asyncHandler(pushController.unsubscribe));
router.post('/test', asyncHandler(pushController.test));

module.exports = router;
