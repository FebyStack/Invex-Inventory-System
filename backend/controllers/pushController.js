const pushModel = require('../models/pushModel');
const pushService = require('../services/pushService');
const { HttpError } = require('../src/utils/transaction');

const requirePush = () => {
  if (!pushService.key()) throw new HttpError(503, 'Notifications are not set up on this server.', { code: 'PUSH_OFF' });
};

/** GET /api/push/key: the public key to subscribe with; null when push is off. */
exports.key = (req, res) => res.json({ success: true, key: pushService.key() });

/** POST /api/push/subscribe { endpoint, keys: { p256dh, auth } } */
exports.subscribe = async (req, res) => {
  requirePush();
  await pushModel.save(req.sessionId, pushService.readSubscription(req.body), req.get('User-Agent'));
  return res.json({ success: true });
};

/** DELETE /api/push/subscribe { endpoint }: this browser's own. */
exports.unsubscribe = async (req, res) => {
  await pushModel.remove(req.sessionId, String(req.body.endpoint));
  return res.json({ success: true });
};

/** POST /api/push/test: a message to every browser of the person who asks. */
exports.test = async (req, res) => {
  requirePush();
  const subscriptions = await pushModel.ofUser(req.user.id);
  if (!subscriptions.length) throw new HttpError(409, 'Turn on notifications on this device first.', { code: 'NO_SUBSCRIPTION' });
  return res.json({ success: true, ...await pushService.send(subscriptions, {
    title: 'Notifications work', body: 'Invex can reach you on this device.', link: '/profile', tag: 'test' }) });
};
