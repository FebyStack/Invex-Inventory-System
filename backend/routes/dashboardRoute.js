const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');

router.use(authenticate);
router.use(requireCan('records.view'));

router.get('/urgent-batches', dashboardController.getUrgentBatches);

module.exports = router;
