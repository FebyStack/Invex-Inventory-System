const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/notificationController');
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');

router.use(authenticate);
router.use(requireCan('records.view'));

router.get('/', ctrl.list);
router.post('/read-all', ctrl.markAllRead);
router.post('/scan', requireCan('settings.manage'), ctrl.triggerScan);
router.post('/:id/read', ctrl.markRead);

module.exports = router;
