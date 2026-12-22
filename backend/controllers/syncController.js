const { createHash } = require('node:crypto');
const syncService = require('../services/syncService');
const snapshotModel = require('../models/snapshotModel');
const sessionModel = require('../models/sessionModel');
const userModel = require('../models/userModel');
const { cookieToken, clearSession } = require('./authController');
const { authenticate } = require('../middleware/authMiddleware');
const { actor } = require('../src/config/db');
const { scopeLocation } = require('../src/utils/locationScope');
const { HttpError } = require('../src/utils/transaction');
const { toId } = require('../src/utils/ids');

/** The records of a request: a list of at most `max`. */
const readRecords = (req, max) => {
  const { records } = req.body;
  if (!Array.isArray(records)) throw new HttpError(400, 'records must be a list.', { code: 'INVALID_REQUEST' });
  if (records.length > max) throw new HttpError(413, `Send at most ${max} records at a time.`, { code: 'TOO_LARGE' });
  return records;
};
const answer = (res, results) => res.json({ success: true, server_time: new Date(), results });

/** POST /api/sync: saves records made on this device. Who may do what is decided for each record (syncService). */
exports.sync = async (req, res) => {
  const records = readRecords(req, 50);
  const results = await syncService.saveAll(req.user, records, req.body.device_time);
  await sessionModel.synced(req.sessionId, req.body.waiting);
  return answer(res, results);
};

/** GET /api/sync/snapshot: the stock of one site, all a device may keep. */
exports.snapshot = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  if (!scope.locationId) throw new HttpError(400, 'Choose a site.', { code: 'INVALID_SITE' });
  const snapshot = await snapshotModel.read(scope.locationId);
  if (!snapshot) throw new HttpError(404, 'This site no longer exists.', { code: 'INVALID_SITE' });
  await sessionModel.synced(req.sessionId, req.query.waiting);

  const etag = `"${createHash('sha256').update(JSON.stringify(snapshot)).digest('base64url')}"`;
  res.set('ETag', etag);
  // By hand: Express answers in full when the request says no-cache, and a proxy may add W/ to the tag.
  if (req.get('If-None-Match')?.includes(etag)) return res.status(304).end();
  return res.json({ success: true, server_time: new Date(), ...snapshot });
};

const CLOSED = {
  NO_SESSION: [401, 'Please sign in.'],
  SESSION_EXPIRED: [401, 'Please sign in again.'],
  SESSION_OPEN: [409, 'You are still signed in on this device.'],
};

/** Records of a session that someone ended, with that session's cookie. Nothing is applied. */
async function handOverEnded(req, res) {
  const { code, userId } = await sessionModel.whyClosed(cookieToken(req));
  if (code !== 'SESSION_ENDED') {
    const [status, message] = CLOSED[code || 'SESSION_OPEN'];
    throw new HttpError(status, message, { code: code || 'SESSION_OPEN' });
  }
  const records = readRecords(req, 200);
  const results = await actor.run(userId, () => syncService.holdAll({ id: userId }, records, req.body.device_time,
    { code: 'SESSION_ENDED', message: 'This device was signed out before the record was sent.' }));
  if (req.body.more !== true) clearSession(req, res);
  return answer(res, results);
}

/** Records another person left on this device, sent by whoever is signed in now. */
async function handOverLeft(req, res) {
  const records = readRecords(req, 200);
  const from = toId(req.body.from_user_id);
  if (!from || !(await userModel.getUserById(from))) throw new HttpError(400, 'This person is not in Invex.', { code: 'INVALID_PERSON' });
  return answer(res, await syncService.holdAll({ id: from }, records, req.body.device_time,
    { code: 'LEFT_ON_DEVICE', message: 'Another person was signed in on the device when the record was sent.', sent_by: req.user }));
}

/** POST /api/sync/handover: see the two above. */
exports.handover = (req, res, next) => {
  const run = (work) => () => work(req, res).catch(next);
  if (req.body.from_user_id === undefined) return run(handOverEnded)();
  return authenticate(req, res, (err) => (err ? next(err) : run(handOverLeft)()));
};
