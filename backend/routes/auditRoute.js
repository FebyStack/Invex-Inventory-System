const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { authorize } = require('../middleware/roleMiddleware');
const auditController = require('../controllers/auditController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// All audit log routes require authentication
router.use(authenticate);

// GET /api/audit-logs (super_admin only, same as activity logs)
router.get(
  '/',
  authorize('super_admin'),
  asyncHandler(auditController.getAuditLogs)
);

module.exports = router;
