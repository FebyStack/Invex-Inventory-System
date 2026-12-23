const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const locationController = require('../controllers/locationController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

router.get('/', asyncHandler(locationController.getAllLocations));
router.get('/summary', asyncHandler(locationController.getSummary));
router.get('/inventory-matrix', asyncHandler(locationController.getInventoryMatrix));
router.post('/import-stock', requireCan('stock.move'), asyncHandler(locationController.importStock));
router.get('/:id', asyncHandler(locationController.getLocationById));
router.post('/', requireCan('settings.manage'), asyncHandler(locationController.createLocation));
router.put('/:id', requireCan('settings.manage'), asyncHandler(locationController.updateLocation));
router.delete('/:id', requireCan('settings.manage'), asyncHandler(locationController.deleteLocation));

module.exports = router;
