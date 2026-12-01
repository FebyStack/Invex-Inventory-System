const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const authController = require('../controllers/authController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// GET /api/auth/options (public: is self-registration open?)
router.get('/options', authController.options);

// POST /api/auth/register
router.post('/register', asyncHandler(authController.register));

// POST /api/auth/login
router.post('/login', asyncHandler(authController.login));

// POST /api/auth/refresh (Supabase sign-in mode)
router.post('/refresh', asyncHandler(authController.refresh));

// POST /api/auth/logout
router.post('/logout', authenticate, asyncHandler(authController.logout));

// GET /api/auth/me
router.get('/me', authenticate, asyncHandler(authController.getMe));

// PUT /api/auth/change-password
router.put('/change-password', authenticate, asyncHandler(authController.changePassword));

module.exports = router;
