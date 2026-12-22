const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const supplierController = require('../controllers/supplierController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// All supplier routes require authentication
router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/suppliers       — List all suppliers
router.get('/', asyncHandler(supplierController.getAll));

// GET    /api/suppliers/:id   — Get single supplier
router.get('/:id', asyncHandler(supplierController.getById));

// POST   /api/suppliers       — Create supplier
router.post('/', requireCan('products.edit'), asyncHandler(supplierController.create));

// PUT    /api/suppliers/:id   — Update supplier
router.put('/:id', requireCan('products.edit'), asyncHandler(supplierController.update));

// DELETE /api/suppliers/:id   — Soft-delete supplier
router.delete('/:id', requireCan('products.edit'), asyncHandler(supplierController.remove));

module.exports = router;
