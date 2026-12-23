const bcrypt = require('bcrypt');
const userModel = require('../models/userModel');
const eventModel = require('../models/eventModel');
const { openPin } = require('../src/utils/pinBox');
const { can, capabilitiesOf } = require('../src/utils/capabilities');
const { toId } = require('../src/utils/ids');
const { logActivity } = require('../src/utils/logger');
const { withTransaction, HttpError, submission } = require('../src/utils/transaction');

// On a shared device each record says who made it, with a PIN (`who`, see pinBox.js). Four digits are quickly guessed, so
// five wrong ones in a row lock the person for 15 minutes, everywhere.
const TRIES = 5;

/** The PIN in a request: exactly four digits, and not one that everybody tries first. */
function readPin(pin) {
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw new HttpError(400, 'A PIN has exactly 4 digits.', { code: 'INVALID_PIN' });
  if (pin === '1234' || /^(\d)\1{3}$/.test(pin)) throw new HttpError(400, 'This PIN is too easy to guess. Choose another one.', { code: 'WEAK_PIN' });
  return pin;
}

/** Sets someone's PIN, or removes it (null). Either way a lock ends. */
async function setPin(user, value) {
  if (!can(user.role, 'stock.move')) throw new HttpError(400, 'This account does not use a PIN.', { code: 'PIN_NOT_USED' });
  const pin = value === null ? null : readPin(value);
  await withTransaction((client) => userModel.setPin(client, user.id, pin));
}

/**
 * Checks the PIN and counts a wrong one, in a transaction of its own: refusing the record must not undo the count. The
 * person's row stays locked meanwhile, so guesses sent at the same moment are looked at one by one.
 */
const check = (id, locationId, pin) => submission.run(undefined, () => withTransaction(async (client) => {
  const person = await userModel.lockPersonAt(client, id, locationId);
  if (!person) throw new HttpError(403, 'This person cannot be chosen here. Ask an admin.', { code: 'WHO_UNKNOWN' });
  if (!pin) throw new HttpError(400, 'The PIN could not be read. Enter it again.', { code: 'PIN_UNREADABLE' });
  if (person.locked) return { person, until: person.pin_locked_until };
  const right = await bcrypt.compare(pin, person.pin_hash);
  const failed = right ? 0 : (person.pin_locked_until ? 0 : person.pin_failed) + 1; // a lock that ran out starts at 0
  if (!right || person.pin_failed || person.pin_locked_until) {
    const { rows: [now] } = await client.query(
      `UPDATE invex.users SET pin_failed = $2::int, pin_locked_until = CASE WHEN $2::int >= $3 THEN now() + INTERVAL '15 minutes' END
        WHERE id = $1 RETURNING pin_locked_until`, [id, failed, TRIES]);
    return { person, right, tries_left: TRIES - failed, until: now.pin_locked_until, lockedNow: failed >= TRIES };
  }
  return { person, right };
}));

/**
 * Who a request is really from. `user` is req.user. A person on their own device is just that, and sends no `who`. On a
 * shared device it is the person whose PIN came with the request, with their own rights at this site only; `about` names
 * what the PIN was given for. Anything else throws, with the codes in the part 5 notes.
 */
async function confirm(user, who, about) {
  if (!user.device) {
    if (who == null) return user;
    throw new HttpError(400, 'Only a shared device asks for a PIN.', { code: 'WHO_NOT_ALLOWED' });
  }
  if (who == null) throw new HttpError(400, 'Choose who you are and enter your PIN.', { code: 'WHO_REQUIRED' });
  const id = toId(who.user_id);
  const { person, right, tries_left, until, lockedNow } = await check(id, user.location_id, id && openPin(who, { userId: id, about }));
  if (right === false) void eventModel.security(lockedNow ? 'pin_locked' : 'pin_failed', person, user.device.id);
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
