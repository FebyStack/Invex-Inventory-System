const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const { asPerson } = require('../middleware/asPerson');
const reviewController = require('../controllers/reviewController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/reviews             (staff: what they made themselves; a shared device: its site's)
router.get('/', asyncHandler(reviewController.list));

// GET    /api/reviews/count
router.get('/count', asyncHandler(reviewController.count));

// POST   /api/reviews/refuse-held
router.post('/refuse-held', requireCan('reviews.decide'), asyncHandler(reviewController.refuseHeld));

// POST   /api/reviews/:id/decide
const decision = ({ body }) => [body?.action, body?.note, body?.items, body?.pack_size ?? null, ...(body?.override_reason ? [body.override_reason] : []), ...(body?.again?.length ? [body.again] : [])];
router.post('/:id/decide', asPerson((req) => `decide:${req.params.id}`, decision), requireCan('reviews.decide'), asyncHandler(reviewController.decide));

module.exports = router;
