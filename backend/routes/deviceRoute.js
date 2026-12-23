const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const deviceController = require('../controllers/deviceController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('devices.manage'));

// GET    /api/devices
router.get('/', asyncHandler(deviceController.list));

// POST   /api/devices             (turns the browser that asks into a shared device)
router.post('/', asyncHandler(deviceController.create));

// DELETE /api/devices/:id
router.delete('/:id', asyncHandler(deviceController.remove));

module.exports = router;
