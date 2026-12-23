const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const userController = require('../controllers/userController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// Which accounts a person may see and change depends on the account's role: userController checks it per account.
// Everyone manages their own profile via /api/auth/me and /api/auth/change-password.
router.use(authenticate);
router.use(requireCan('users.staff'));

// GET    /api/users
router.get('/', asyncHandler(userController.getAllUsers));

// GET    /api/users/:id
router.get('/:id', asyncHandler(userController.getUserById));

// POST   /api/users
router.post('/', asyncHandler(userController.createUser));

// PUT    /api/users/:id
router.put('/:id', asyncHandler(userController.updateUser));

// PUT    /api/users/:id/pin        (for shared devices; null removes it)
router.put('/:id/pin', asyncHandler(userController.setPin));

router.post('/:id/pin/unlock', asyncHandler(userController.unlockPin));

// The devices an account is signed in on
router.get('/:id/sessions', asyncHandler(userController.getSessions));
router.delete('/:id/sessions', asyncHandler(userController.endAllSessions));
router.delete('/:id/sessions/:sessionId', asyncHandler(userController.endSession));

module.exports = router;
