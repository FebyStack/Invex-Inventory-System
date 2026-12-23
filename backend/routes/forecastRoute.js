const router = require('express').Router();
const controller = require('../controllers/forecastController');
const { asyncHandler } = require('../middleware/errorMiddleware');
const { requireCan } = require('../src/utils/capabilities');

router.use(requireCan('analytics.view'));

router.get('/', asyncHandler(controller.list));
router.get('/summary', asyncHandler(controller.getSummary));
router.post('/summary', asyncHandler(controller.generateSummary));

router.use((error, req, res, next) => next(controller.mapSetupError(error)));

module.exports = router;
