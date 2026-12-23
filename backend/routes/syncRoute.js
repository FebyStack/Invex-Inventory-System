const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireAssignedLocation } = require('../middleware/roleMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const { limit } = require('../middleware/limits');
const syncController = require('../controllers/syncController');
const syncService = require('../services/syncService');
const { cookieToken } = require('../controllers/authController');
const { asyncHandler } = require('../middleware/errorMiddleware');

const readBody = express.json({ limit: '500kb' });

// POST   /api/sync              also for someone without a site (any more): what they made is held, never lost
router.post('/', authenticate, readBody, asyncHandler(syncController.sync));

// POST   /api/sync/settle { id }  whether a record that was sent without an answer was saved. If not, it never will be
router.post('/settle', authenticate, limit(120), readBody, asyncHandler(async (req, res) => {
  const record = await syncService.settle(req.user, req.body.id);
  return res.json({ success: true, saved: Boolean(record), record });
}));

// GET    /api/sync/snapshot
router.get('/snapshot', authenticate, requireAssignedLocation, requireCan('records.view'), asyncHandler(syncController.snapshot));

// POST   /api/sync/handover     with an ended session's cookie, or signed in; nothing is read for anyone else
const knownCaller = (req, res, next) => {
  if (cookieToken(req) || req.headers.authorization) return next();
  return res.status(401).json({ success: false, code: 'NO_SESSION', message: 'Please sign in.' });
};
router.post('/handover', knownCaller, readBody, syncController.handover);

module.exports = router;
