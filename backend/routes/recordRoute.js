const express = require('express');
const router = express.Router();
const { requireCan } = require('../src/utils/capabilities');
const { asPerson } = require('../middleware/asPerson');
const recordController = require('../controllers/recordController');
const { asyncHandler } = require('../middleware/errorMiddleware');

router.use(requireCan('records.view'));

// GET    /api/records
router.get('/', asyncHandler(recordController.list));

// POST   /api/records/:kind/:id/undo   (who may undo what: services/recordService)
router.post('/:kind/:id/undo', asPerson((req) => `undo:${req.params.kind}:${req.params.id}`, ({ body }) => [body?.reason]), asyncHandler(recordController.undo));

module.exports = router;
