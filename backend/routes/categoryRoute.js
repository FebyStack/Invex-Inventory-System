const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { requireCan } = require('../src/utils/capabilities');
const categoryController = require('../controllers/categoryController');
const { asyncHandler } = require('../middleware/errorMiddleware');

// All category routes require authentication
router.use(authenticate);
router.use(requireCan('records.view'));

// GET    /api/categories       — List all categories
router.get('/', asyncHandler(categoryController.getAll));

// GET    /api/categories/:id   — Get single category
router.get('/:id', asyncHandler(categoryController.getById));

// POST   /api/categories       — Create category
router.post('/', requireCan('products.edit'), asyncHandler(categoryController.create));

// PUT    /api/categories/:id   — Update category
router.put('/:id', requireCan('products.edit'), asyncHandler(categoryController.update));

// DELETE /api/categories/:id   — Soft-delete category
router.delete('/:id', requireCan('products.edit'), asyncHandler(categoryController.remove));

module.exports = router;
