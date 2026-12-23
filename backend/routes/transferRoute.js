const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { asPerson } = require('../middleware/asPerson');
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');
const transferController = require('../controllers/transferController');

// Transfers between sites. Sending and receiving are records: POST /api/sync with transfer_send and transfer_receive.
router.use(authenticate);
router.use(requireCan('records.view'));

router.get('/', asyncHandler(transferController.list));
router.get('/count', asyncHandler(transferController.count));
router.get('/:id', asyncHandler(transferController.get));
router.post('/request', asPerson(() => 'transfer:request', ({ body }) => [body?.from_location_id, body?.items, body?.note]), requireCan('transfers.move'), asyncHandler(transferController.request));

for (const [path, capability, step] of [
  ['decline', 'transfers.move', 'decline'],
  ['withdraw', 'transfers.move', 'withdraw'],
  ['confirm-back', 'transfers.move', 'confirmBack'],
  ['cancel', 'transfers.manage', 'cancel'],
  ['resolve', 'transfers.manage', 'resolve'],
  ['reverse', 'transfers.manage', 'reverse'],
]) {
  router.post(`/:id/${path}`, asPerson((req) => `transfer:${req.params.id}:${path}`, ({ body }) => [body?.reason, body?.items]), requireCan(capability), asyncHandler(transferController.step(step)));
}

module.exports = router;
