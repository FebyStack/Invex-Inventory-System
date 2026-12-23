const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const reviewController = require('../controllers/reviewController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/reviews             (staff: what they made themselves)
router.get('/', asyncHandler(reviewController.list));

// GET    /api/reviews/count
router.get('/count', asyncHandler(reviewController.count));

// POST   /api/reviews/:id/decide
router.post('/:id/decide', requireCan('reviews.decide'), asyncHandler(reviewController.decide));

module.exports = router;
