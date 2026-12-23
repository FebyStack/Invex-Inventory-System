const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/authMiddleware');
const { asPerson } = require('../middleware/asPerson');
const { requireCan } = require('../src/utils/capabilities');
const { asyncHandler } = require('../middleware/errorMiddleware');
const { HttpError } = require('../src/utils/transaction');
const transferController = require('../controllers/transferController');

// Transfers between sites. Sending and receiving are records: POST /api/sync with transfer_send and transfer_receive.
router.use(authenticate);
router.use(requireCan('records.view'));

router.get('/', asyncHandler(transferController.list));
router.get('/count', asyncHandler(transferController.count));
router.get('/:id', asyncHandler(transferController.get));
router.get('/:id/sent', requireCan('sites.all'), asyncHandler(transferController.sent));
// On a shared device a PIN counts for one request only: it is given for the key of that request (submitOnce).
const oneRequest = (req) => {
  const key = req.get('Idempotency-Key');
  if (req.user.device && req.body?.who && !key) throw new HttpError(400, 'A shared device has to send an Idempotency-Key, new for every request.', { code: 'INVALID_REQUEST' });
  return `transfer:request:${key}`;
};
router.post('/request', asPerson(oneRequest, ({ user, body }) => [user.device?.id, body?.from_location_id, body?.items, body?.note]), requireCan('transfers.move'), asyncHandler(transferController.request));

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
