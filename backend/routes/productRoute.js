const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const productController = require('../controllers/productController');
const adjustmentController = require('../controllers/adjustmentController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// All product routes require authentication
router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/products              (with optional ?search, ?category_id, ?supplier_id)
router.get('/', asyncHandler(productController.getAllProducts));

// GET    /api/products/next-sku     (the next free code)
router.get('/next-sku', asyncHandler(productController.getNextSku));

// GET    /api/products/:id
router.get('/:id', asyncHandler(productController.getProductById));

// GET    /api/products/:id/stock    (stock levels per location)
router.get('/:id/stock', asyncHandler(productController.getProductStock));

// GET    /api/products/:id/history  (full movement ledger from stock_movements view)
router.get('/:id/history', asyncHandler(adjustmentController.getProductHistory));

// POST   /api/products
router.post('/', requireCan('products.edit'), asyncHandler(productController.createProduct));

// PUT    /api/products/:id
router.put('/:id', requireCan('products.edit'), asyncHandler(productController.updateProduct));

// POST   /api/products/:id/set-stock
// Turns a target quantity into an INCREASE/DECREASE adjustment. The controller holds staff to their own site.
router.post('/:id/set-stock', requireCan('stock.move'), asyncHandler(productController.setStock));

// POST   /api/products/:id/adjust-stock
// Totals for several sites at once. Every row runs through scopeLocation(), so one row outside the scope refuses all.
router.post('/:id/adjust-stock', requireCan('stock.move'), asyncHandler(productController.adjustStock));

// DELETE /api/products/:id
router.delete('/:id', requireCan('products.edit'), asyncHandler(productController.deleteProduct));

module.exports = router;
