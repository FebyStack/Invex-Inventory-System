const bcrypt = require('bcrypt');
const userModel = require('../models/userModel');
const eventModel = require('../models/eventModel');
const deviceModel = require('../models/deviceModel');
const { openPin } = require('../src/utils/pinBox');
const { can, capabilitiesOf } = require('../src/utils/capabilities');
const { toId } = require('../src/utils/ids');
const { logActivity } = require('../src/utils/logger');
const { withTransaction, HttpError, submission } = require('../src/utils/transaction');
const { insertLog } = require('../models/activityLogModel');
const notificationModel = require('../models/notificationModel');
const realtimeService = require('./realtimeService');

// On a shared device each record says who made it, with a PIN (`who`, see pinBox.js). Four digits are quickly guessed, so
// five wrong ones in a row lock the person for 15 minutes, everywhere. Every wrong one is in the activity log, and ten for
// one person within 24 hours tell the admins, also when right ones came between.
const TRIES = 5;
const MANY = 10;

/** The PIN in a request: exactly four digits, and not one that everybody tries first. */
function readPin(pin) {
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw new HttpError(400, 'A PIN has exactly 4 digits.', { code: 'INVALID_PIN' });
  if (pin === '1234' || /^(\d)\1{3}$/.test(pin)) throw new HttpError(400, 'This PIN is too easy to guess. Choose another one.', { code: 'WEAK_PIN' });
  return pin;
}

/** Sets someone's PIN, or removes it (null). Either way a lock ends. `allow(client)` refuses it when the
 * person asking may not, or not any more, in the same transaction. */
async function setPin(user, value, allow) {
  if (!can(user.role, 'stock.move')) throw new HttpError(400, 'This account does not use a PIN.', { code: 'PIN_NOT_USED' });
  const pin = value === null ? null : readPin(value);
  await withTransaction(async (client) => {
    await allow(client);
    await userModel.setPin(client, user.id, pin);
  });
}

/** Writes a wrong PIN down, never the digits. Returns the alert when the admins have to hear it, at most one a day for each person. */
async function noteWrong(client, person, { location_id, location_name, device }) {
  const name = person.full_name || person.username;
  await insertLog(client, { user_id: null, action: 'PIN_WRONG', entity_type: 'users', entity_id: person.id, location_id, details: { full_name: name, device: device.name } });
  const { rows: [{ wrong, told }] } = await client.query(
    `SELECT (SELECT count(*)::int FROM invex.activity_logs WHERE action = 'PIN_WRONG' AND entity_id = $1 AND created_at > now() - INTERVAL '24 hours') AS wrong,
            EXISTS (SELECT 1 FROM invex.notifications WHERE dedup_key = $2 AND created_at > now() - INTERVAL '24 hours') AS told`, [person.id, `WRONG_PINS:${person.id}`]);
  if (wrong < MANY || told) return null;
  return notificationModel.remind(client, {
    type: 'WRONG_PINS', dedup_key: `WRONG_PINS:${person.id}`, title: `Wrong PINs for ${name}`, link: '/users', location_id,
    body: `${wrong} in 24 hours, the last one on ${device.name} at ${location_name}. Set a new PIN if it was not ${name}.`,
  });
}

/**
 * Checks the PIN and counts a wrong one, in a transaction of its own: refusing the record must not undo the count. The
 * person's row stays locked meanwhile, so guesses sent at the same moment are looked at one by one. A PIN that was changed
 * after `made_at` says nothing about a record from before: it is neither right nor a try.
 */
const check = (id, user, pin, made_at) => submission.run(undefined, () => withTransaction(async (client) => {
  const person = await userModel.lockPersonAt(client, id, user.location_id);
  if (!person) throw new HttpError(403, 'This person cannot be chosen here. Ask an admin.', { code: 'WHO_UNKNOWN' });
  if (!pin) throw new HttpError(400, 'The PIN could not be read. Enter it again.', { code: 'PIN_UNREADABLE' });
  if (made_at && person.pin_changed_at > made_at) throw new HttpError(403, 'The PIN was changed after this record was made.', { code: 'PIN_CHANGED' });
  if (person.locked) return { person, until: person.pin_locked_until };
  const right = await bcrypt.compare(pin, person.pin_hash);
  const alert = right ? null : await noteWrong(client, person, user);
  const failed = right ? 0 : (person.pin_locked_until ? 0 : person.pin_failed) + 1; // a lock that ran out starts at 0
  if (!right || person.pin_failed || person.pin_locked_until) {
    const { rows: [now] } = await client.query(
      `UPDATE invex.users SET pin_failed = $2::int, pin_locked_until = CASE WHEN $2::int >= $3 THEN now() + INTERVAL '15 minutes' END
        WHERE id = $1 RETURNING pin_locked_until`, [id, failed, TRIES]);
    return { person, right, alert, tries_left: TRIES - failed, until: now.pin_locked_until, lockedNow: failed >= TRIES };
  }
  return { person, right };
}));

/**
 * Who a request is really from. `user` is req.user. A person on their own device is just that, and sends no `who`. On a
 * shared device it is the person whose PIN came with the request, with their own rights at this site only; `about` names
 * what the PIN was given for and `contents` is what the person saw. Anything else throws, with the codes in the part 5 notes.
 * `old`: a PIN sealed as before 024, without the contents, still counts until this device sends one with them. `made_at`:
 * when a record that comes later was made.
 */
async function confirm(user, who, about, contents, { old = false, made_at } = {}) {
  if (!user.device) {
    if (who == null) return user;
    throw new HttpError(400, 'Only a shared device asks for a PIN.', { code: 'WHO_NOT_ALLOWED' });
  }
  if (who == null) throw new HttpError(400, 'Choose who you are and enter your PIN.', { code: 'WHO_REQUIRED' });
  const id = toId(who.user_id);
  const sealed = id && openPin(who, { userId: id, about, contents });
  const before = id && !sealed && openPin(who, { userId: id, about });
  if (before && !(old && await deviceModel.mayBeOld(user.device.id))) {
    throw new HttpError(409, 'Invex has a new version. Close the app, open it again, then enter your PIN once more.', { code: 'PIN_OLD_APP' });
  }
  if (sealed) await deviceModel.isNew(user.device.id);
  const { person, right, alert, tries_left, until, lockedNow } = await check(id, user, sealed || before, made_at);
  if (right === false) void eventModel.security(lockedNow ? 'pin_locked' : 'pin_failed', person, user.device.id);
  if (alert) realtimeService.broadcast({ type: 'notification:new', data: [alert] }, user.location_id, 'users.staff'); // who can set a new PIN
  if (lockedNow) void logActivity(id, 'PIN_LOCKED', 'users', id, null, user.location_id);
  if (until) {
    const wait = Math.max(1, Math.ceil((until - Date.now()) / 60_000));
    throw new HttpError(403, `Too many wrong PINs. Try again in ${wait} min, or ask an admin.`, { code: 'PIN_LOCKED', until });
  }
  if (!right) throw new HttpError(403, `Wrong PIN. ${tries_left} ${tries_left === 1 ? 'try' : 'tries'} left.`, { code: 'PIN_WRONG', tries_left });
  const { username, full_name, role } = person;
  return { ...user, id, username, full_name, role, capabilities: capabilitiesOf(role) };
}

/** Ends a lock, and keeps the PIN. */
const unlock = (id) => userModel.unlockPin(id);

module.exports = { confirm, setPin, unlock };
