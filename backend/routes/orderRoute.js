const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const orderController = require('../controllers/orderController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// All order routes require authentication
router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/orders              (with filters)
router.get('/', asyncHandler(orderController.getAllOrders));

// GET    /api/orders/:id
router.get('/:id', asyncHandler(orderController.getOrderById));

module.exports = router;
