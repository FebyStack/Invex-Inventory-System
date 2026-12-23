const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const authController = require('../controllers/authController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// The only routes, with /api/health, that answer someone who is not signed in.
router.post('/login', asyncHandler(authController.login));
router.post('/refresh', asyncHandler(authController.refresh));
router.post('/logout', asyncHandler(authController.logout));

router.get('/me', authenticate, asyncHandler(authController.getMe));
router.put('/change-password', authenticate, asyncHandler(authController.changePassword));
router.put('/pin', authenticate, requireCan('stock.move'), asyncHandler(authController.setPin));
router.post('/guide-seen', authenticate, asyncHandler(authController.guideSeen));
router.get('/sessions', authenticate, asyncHandler(authController.getSessions));
router.delete('/sessions/:id', authenticate, asyncHandler(authController.endSession));

module.exports = router;
