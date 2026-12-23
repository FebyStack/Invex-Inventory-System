const { createDecipheriv, createECDH, hkdfSync } = require('node:crypto');
const config = require('../config/env');

// On a shared device a PIN is encrypted for the server before it is stored or sent: P-256 ECDH, HKDF-SHA256, AES-256-GCM.
// The device can make an envelope but not open one, so nothing on it can check a PIN. An envelope opens only for the
// person and the record (`about`) it was made for. The app's half is in frontend/src/lib; database/tests/pins.js does the same.

const LABEL = 'invex-pin-v1';
const CURVE = 'prime256v1';
const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const bytes = (value, length) => {
  const read = typeof value === 'string' && value.length < 200 ? Buffer.from(value, 'base64url') : null;
  return read && (length === undefined || read.length === length) ? read : null;
};

/** The key pair that belongs to `secret`: the same after a restart, and nothing more to keep safe. */
function makePinBox(secret) {
  const seed = Buffer.from(hkdfSync('sha256', secret, '', LABEL, 48)).toString('hex');
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey((BigInt(`0x${seed}`) % (ORDER - 1n) + 1n).toString(16).padStart(64, '0'), 'hex');

  /** The four digits in `who`, or null when it does not open for this person and this record. */
  const openPin = (who, { userId, about }) => {
    const [epk, iv, ct] = [bytes(who?.epk, 65), bytes(who?.iv, 12), bytes(who?.ct)];
    if (!epk || !iv || !ct || ct.length <= 16) return null;
    try {
      const key = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(epk), epk, LABEL, 32));
      const box = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      box.setAAD(Buffer.from(`${LABEL}\n${about}\n${userId}`)).setAuthTag(ct.subarray(-16));
      const { pin } = JSON.parse(box.update(ct.subarray(0, -16), undefined, 'utf8') + box.final('utf8'));
      return typeof pin === 'string' && /^\d{4}$/.test(pin) ? pin : null;
    } catch {
      return null; // not a point of the curve, changed on the way, made for something else
    }
  };
  return { pinKey: ecdh.getPublicKey('base64url'), openPin };
}

module.exports = { makePinBox, ...makePinBox(config.jwt.secret) };
