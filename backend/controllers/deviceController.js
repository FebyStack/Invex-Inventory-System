const deviceModel = require('../models/deviceModel');
const sessionModel = require('../models/sessionModel');
const userModel = require('../models/userModel');
const realtimeService = require('../services/realtimeService');
const { setSession, signedIn } = require('./authController');
const { can } = require('../src/utils/capabilities');
const { toId } = require('../src/utils/ids');
const { logActivity } = require('../src/utils/logger');
const { withTransaction, HttpError } = require('../src/utils/transaction');

/** POST /api/devices { name, location_id }: this browser becomes a shared device; the admin's own session in it ends. */
exports.create = async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 60) throw new HttpError(400, 'Give this device a name of at most 60 characters.', { code: 'INVALID_NAME' });
  const { device, session, ended } = await withTransaction(async (client) => {
    // Somebody who lost the right, or was signed out, a moment ago makes no device any more.
    const admin = (await userModel.lockAccounts(client, [req.user.id])).get(req.user.id);
    if (!admin || admin.disabled_at || !can(admin.role, 'devices.manage')) {
      throw new HttpError(403, 'Your account cannot do this. Ask an admin.', { code: 'NOT_ALLOWED' });
    }
    const own = await sessionModel.end(req.user.id, { id: req.sessionId }, client);
    if (!own.length) throw new HttpError(401, 'You are signed out. Please sign in again.', { code: 'AUTH_FAILED' });
    const made = await deviceModel.create(client, { name, location_id: toId(req.body.location_id), created_by: req.user.id });
    if (!made) throw new HttpError(400, 'Choose a valid site.', { code: 'INVALID_SITE' });
    return {
      device: made,
      session: await sessionModel.create({ deviceId: made.id }, req.get('user-agent'), client),
      ended: own,
    };
  });
  realtimeService.closeSessions(ended);
  void logActivity(req.user.id, 'SHARE_DEVICE', 'devices', device.id, { name }, device.location_id);
  const user = await sessionModel.findUser(session.id);
  setSession(req, res, session.token, user);
  return res.status(201).json({ ...signedIn({ id: session.id, user }), data: device });
};

/** GET /api/devices */
exports.list = async (req, res) => res.json({ success: true, data: await deviceModel.list() });

/** POST /api/devices/:id/confirm: after a restore. From now on it goes on where it was, with what waits on it. */
exports.confirm = async (req, res) => {
  const id = toId(req.params.id);
  const device = id && await deviceModel.confirm(id);
  if (!device) throw new HttpError(404, 'That device does not wait to be confirmed.');
  void logActivity(req.user.id, 'CONFIRM_DEVICE', 'devices', id, { name: device.name }, device.location_id);
  return res.json({ success: true, message: 'Device confirmed.' });
};

/** DELETE /api/devices/:id: signed out at once. What it still holds it hands over (syncController.handover). */
exports.remove = async (req, res) => {
  const id = toId(req.params.id);
  const removed = id && await withTransaction((client) => deviceModel.revoke(client, id));
  if (!removed) throw new HttpError(404, 'That device is already removed.');
  realtimeService.closeSessions(removed.ended);
  void logActivity(req.user.id, 'REMOVE_DEVICE', 'devices', id, { name: removed.name }, removed.location_id);
  return res.json({ success: true, message: 'Device removed.' });
};
