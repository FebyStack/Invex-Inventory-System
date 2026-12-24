const { createHash } = require('node:crypto');
const syncService = require('../services/syncService');
const snapshotModel = require('../models/snapshotModel');
const countModel = require('../models/countModel');
const reviewModel = require('../models/reviewModel');
const sessionModel = require('../models/sessionModel');
const userModel = require('../models/userModel');
const entered = require('../services/entered');
const deviceModel = require('../models/deviceModel');
const { cookieToken, clearSession, UNCONFIRMED } = require('./authController');
const { authenticate } = require('../middleware/authMiddleware');
const { actor, query } = require('../src/config/db');
const { can } = require('../src/utils/capabilities');
const { pinKey } = require('../src/utils/pinBox');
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
  await sessionModel.synced(req.sessionId, req.body.waiting, req.user.device?.id);
  return answer(res, results);
};

/** GET /api/sync/snapshot: the stock of one site, all a device may keep. A shared device also gets who may be picked on it. */
exports.snapshot = async (req, res) => {
  const scope = scopeLocation(req, res, req.query.location_id);
  if (!scope) return undefined;
  if (!scope.locationId) throw new HttpError(400, 'Choose a site.', { code: 'INVALID_SITE' });
  await countModel.choose(scope.locationId);
  const snapshot = await snapshotModel.read(scope.locationId);
  if (!snapshot) throw new HttpError(404, 'This site no longer exists.', { code: 'INVALID_SITE' });
  snapshot.recent = await entered.recent({ query }, scope.locationId);
  if (req.user.device) Object.assign(snapshot, { people: await userModel.peopleAt(scope.locationId), pin_key: pinKey });
  await sessionModel.synced(req.sessionId, req.query.waiting, req.user.device?.id);

  const etag = `"${createHash('sha256').update(JSON.stringify(snapshot)).digest('base64url')}"`;
  res.set('ETag', etag);
  // By hand: Express answers in full when the request says no-cache, and a proxy may add W/ to the tag.
  if (req.get('If-None-Match')?.includes(etag)) return res.status(304).end();
  return res.json({ success: true, server_time: new Date(), ...snapshot });
};

const CLOSED = {
  NO_SESSION: [401, 'Please sign in.'],
  SESSION_EXPIRED: [401, 'Please sign in again.'],
  DEVICE_UNCONFIRMED: [403, UNCONFIRMED],
  SESSION_OPEN: [409, 'You are still signed in on this device.'],
};

const closed = (code) => new HttpError(CLOSED[code][0], CLOSED[code][1], { code });

/** Records of a session that someone ended, with that session's cookie. Nothing is applied. It is over once the device says so (`more`). */
async function handOverEnded(req, res) {
  const { code, id, userId, deviceId } = await sessionModel.whyClosed(cookieToken(req));
  if (code !== 'SESSION_ENDED') throw closed(code || 'SESSION_OPEN');
  const records = readRecords(req, 200);
  // Too many: the rest stays on the device and is sent when someone signs in there.
  if (!await sessionModel.handsOver(id, records.length)) throw closed('SESSION_EXPIRED');
  const from = { id: userId, ...(deviceId && { device: { id: deviceId } }) };
  let results = [];
  try {
    results = await actor.run({ user_id: userId, device_id: deviceId }, () => syncService.holdAll(from, records, req.body.device_time,
      { code: 'SESSION_ENDED', message: 'The device was signed out before this record was sent.' }));
  } finally { // only what is held now counts, or all of it when the database is away now too
    const held = results.filter((r) => r.status === 'held' && !r.duplicate).length;
    if (held < records.length) await sessionModel.handsOver(id, held - records.length).catch(() => {});
  }
  if (req.body.more !== true && !results.some((r) => r.code === 'TRY_LATER')) {
    await sessionModel.finish(id);
    clearSession(req, res);
  }
  return answer(res, results);
}

/**
 * Records another person, or a shared device that was removed, left in this browser, sent by whoever is signed in now. Invex may not know
 * who that was, after a backup was put back: then an admin hands them in, and they keep the name the device has (`made_as`).
 */
async function handOverLeft(req, res) {
  const records = readRecords(req, 200);
  const person = toId(req.body.from_user_id);
  const device = person ? null : toId(req.body.from_device_id);
  if (!person && !device) throw new HttpError(400, 'This person or device is not in Invex.', { code: 'INVALID_PERSON' });
  const known = person ? await userModel.getUserById(person) : await deviceModel.exists(device);
  if (!known && !can(req.user.role, 'reviews.decide')) {
    throw new HttpError(400, 'Invex does not know who made this. An admin has to sign in on this device to hand it in.', { code: 'INVALID_PERSON' });
  }
  // One request may name anybody, so there is a limit here as well. What does not fit stays on the device.
  const from = !known ? req.user : person ? { id: person } : { id: null, device: { id: device } };
  const left = await reviewModel.leftBy(req.user, syncService.marksOf(from, records));
  if (left.new && left.wait + left.new > sessionModel.HANDOVER.records) {
    throw new HttpError(429, 'Too many records of others wait for an admin. An admin decides them on To review first, then the rest is sent.', { code: 'TOO_MANY_HELD' });
  }
  return answer(res, await syncService.holdAll(from, records, req.body.device_time,
    { code: 'LEFT_ON_DEVICE', sent_by: req.user, ...(known ? { message: 'Another person was signed in on the device when the record was sent.' }
      : { message: 'Invex does not know the account it was made with. Ask who made it before you apply it.', unknown: person ? `Account ${person}` : `Shared iPad ${device}` }) }));
}

/** POST /api/sync/handover: see the two above. */
exports.handover = (req, res, next) => {
  const run = (work) => () => work(req, res).catch(next);
  if (req.body.from_user_id === undefined && req.body.from_device_id === undefined) return run(handOverEnded)();
  return authenticate(req, res, (err) => (err ? next(err) : run(handOverLeft)()));
};
