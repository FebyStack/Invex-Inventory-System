const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const auditController = require('../controllers/auditController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// All audit log routes require authentication
router.use(authenticate);

// GET /api/audit-logs
router.get(
  '/',
  requireCan('logs.view'),
  asyncHandler(auditController.getAuditLogs)
);

module.exports = router;
