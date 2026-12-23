// The encrypted backup file: "INVEXBK" and a version byte, a salt (16), a nonce (12), a key check (8), then what pg_dump wrote
// under AES-256-GCM, then the tag (16). The header is authenticated too. The key check tells another key from a damaged file.
const { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } = require('node:crypto');
const { Transform } = require('node:stream');

const MAGIC = Buffer.from('INVEXBK\x01', 'latin1');
const HEADER = MAGIC.length + 16 + 12 + 8;
const TAG = 16;

/** What went wrong with a backup, in words to show. */
class BackupError extends Error {}
const damaged = () => new BackupError('This backup is damaged or cut off. Use another one.');

/** BACKUP_KEY as it has to be, or a BackupError. */
function readKey(key) {
  if (!key) throw new BackupError('BACKUP_KEY is not set on this server.');
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new BackupError('BACKUP_KEY must be 64 characters: 0 to 9 and a to f.');
  return Buffer.from(key, 'hex');
}

/** Every file has a key of its own, made from BACKUP_KEY and the file's salt. */
function derive(key, salt) {
  const made = Buffer.from(hkdfSync('sha256', readKey(key), salt, 'invex-backup-v1', 40));
  return { secret: made.subarray(0, 32), check: made.subarray(32) };
}

/** A stream that turns a dump into a backup file. */
function encrypt(key) {
  const [salt, nonce] = [randomBytes(16), randomBytes(12)];
  const { secret, check } = derive(key, salt);
  const header = Buffer.concat([MAGIC, salt, nonce, check]);
  const cipher = createCipheriv('aes-256-gcm', secret, nonce, { authTagLength: TAG }).setAAD(header);
  const box = new Transform({
    transform(chunk, _, done) { done(null, cipher.update(chunk)); },
    flush(done) { cipher.final(); done(null, cipher.getAuthTag()); },
  });
  box.push(header);
  return box;
}

function openHeader(header, key) {
  const { secret, check } = derive(key, header.subarray(8, 24));
  if (!timingSafeEqual(check, header.subarray(36))) throw new BackupError('This backup was made with another BACKUP_KEY.');
  return createDecipheriv('aes-256-gcm', secret, header.subarray(24, 36), { authTagLength: TAG }).setAAD(header);
}

/** The way back. Only when it ends without an error is what came out what went in. */
function decrypt(key) {
  let held = Buffer.alloc(0);
  let decipher = null;
  const read = (chunk) => {
    held = Buffer.concat([held, chunk]);
    if (!decipher) {
      const start = held.subarray(0, MAGIC.length - 1);
      if (!start.equals(MAGIC.subarray(0, start.length))) throw new BackupError('This file is not an Invex backup.');
      if (held.length < HEADER) return null;
      if (held[MAGIC.length - 1] !== MAGIC.at(-1)) throw new BackupError('This backup was made by a newer version of Invex.');
      decipher = openHeader(held.subarray(0, HEADER), key);
      held = held.subarray(HEADER);
    }
    const ready = held.length - TAG; // the last bytes may be the tag
    if (ready <= 0) return null;
    const plain = decipher.update(held.subarray(0, ready));
    held = held.subarray(ready);
    return plain;
  };
  return new Transform({
    transform(chunk, _, done) { try { done(null, read(chunk)); } catch (err) { done(err); } },
    flush(done) {
      if (!decipher) return done(held.length < MAGIC.length ? new BackupError('This file is not an Invex backup.') : damaged());
      if (held.length < TAG) return done(damaged());
      try { decipher.setAuthTag(held).final(); return done(); } catch { return done(damaged()); }
    },
  });
}

module.exports = { BackupError, readKey, encrypt, decrypt };
