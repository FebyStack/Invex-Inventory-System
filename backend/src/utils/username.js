const { HttpError } = require('./transaction');

// One letter can be written in two ways, é or e + ´, and capitals do not matter when signing in: names that differ only
// in that look the same, so they are the same.
const plain = (name) => name.normalize('NFC').trim();
const sameUsername = (a, b) => plain(a).toLowerCase() === plain(b).toLowerCase();

/**
 * A new or changed username as it is saved: one spelling, no spaces around it. An @ would make it look like somebody's
 * email, which signs in too. Older accounts may still have such a name; it keeps working.
 */
function readUsername(raw) {
  const name = typeof raw === 'string' ? plain(raw.replace(/\s+/gu, ' ')) : '';
  if (!name) throw new HttpError(400, 'Username is required.');
  if (/@|\p{C}/u.test(name)) {
    throw new HttpError(400, 'A username cannot contain @ or hidden characters. Choose a short name, like ana.cruz.', { code: 'INVALID_USERNAME' });
  }
  return name;
}

module.exports = { plain, sameUsername, readUsername };
