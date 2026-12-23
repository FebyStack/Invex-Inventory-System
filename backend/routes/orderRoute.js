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

// POST   /api/orders              (the controller holds staff to their own site)
router.post('/', requireCan('stock.move'), asyncHandler(orderController.createOrder));

// PUT    /api/orders/:id          (reference and notes of a saved order: the same right as undoing it)
router.put('/:id', requireCan('records.undo'), asyncHandler(orderController.updateOrder));

// DELETE /api/orders/:id
router.delete('/:id', requireCan('records.undo'), asyncHandler(orderController.deleteOrder));

module.exports = router;
