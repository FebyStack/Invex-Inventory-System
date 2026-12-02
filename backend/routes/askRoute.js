const express = require('express');
const router = express.Router();
const { asyncHandler } = require('../middleware/errorMiddleware');
const askController = require('../controllers/askController');

// authenticate and requireAssignedLocation run in app.js for the whole /api/ask path.
router.get('/', asyncHandler(askController.getAsk));
router.post('/', asyncHandler(askController.postAsk));

module.exports = router;
