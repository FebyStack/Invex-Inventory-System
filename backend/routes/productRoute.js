const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireAssignedLocation } = require('../middleware/roleMiddleware');
const { submitOnce } = require('../middleware/submitOnce');
const { requireCan } = require('../src/utils/capabilities');
const productController = require('../controllers/productController');
const adjustmentController = require('../controllers/adjustmentController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(authenticate, requireAssignedLocation, requireCan('records.view'));

// app.js mounts these routes before its own body parser, so nothing is read before the person is known to be allowed.
// Two photos with their small copies fit in 6 MB.
const readBody = express.json();
const readPhotos = express.json({ limit: '6mb' });

// GET    /api/products              (with optional ?search, ?category_id, ?supplier_id)
router.get('/', asyncHandler(productController.getAllProducts));

// GET    /api/products/next-sku     (the next free code)
router.get('/next-sku', asyncHandler(productController.getNextSku));

// GET    /api/products/:id
router.get('/:id', asyncHandler(productController.getProductById));

// GET    /api/products/:id/stock    (stock levels per location)
router.get('/:id/stock', asyncHandler(productController.getProductStock));

// GET    /api/products/:id/photos/front|back  (?size=thumb for the small one)
router.get('/:id/photos/:side', asyncHandler(productController.getPhoto));

// GET    /api/products/:id/history  (full movement ledger from stock_movements view)
router.get('/:id/history', asyncHandler(adjustmentController.getProductHistory));

// POST   /api/products/read-photos  (what is printed on the box, read by AI; saves nothing)
router.post('/read-photos', requireCan('products.edit'), readPhotos, asyncHandler(productController.readPhotos));

// POST   /api/products
router.post('/', requireCan('products.edit'), readPhotos, submitOnce, asyncHandler(productController.createProduct));

// PUT    /api/products/:id
router.put('/:id', requireCan('products.edit'), readPhotos, asyncHandler(productController.updateProduct));

// PUT    /api/products/:id/barcodes/:barcodeId/pack-size  (how many are inside; staff only while nobody has said)
router.put('/:id/barcodes/:barcodeId/pack-size', requireCan('stock.move'), readBody, asyncHandler(productController.setPackSize));

// POST   /api/products/:id/set-stock
// Turns a target quantity into an INCREASE/DECREASE adjustment. The controller holds staff to their own site.
router.post('/:id/set-stock', requireCan('stock.move'), readBody, submitOnce, asyncHandler(productController.setStock));

// POST   /api/products/:id/adjust-stock
// Totals for several sites at once. Every row runs through scopeLocation(), so one row outside the scope refuses all.
router.post('/:id/adjust-stock', requireCan('stock.move'), readBody, submitOnce, asyncHandler(productController.adjustStock));

// DELETE /api/products/:id
router.delete('/:id', requireCan('products.edit'), asyncHandler(productController.deleteProduct));

module.exports = router;
