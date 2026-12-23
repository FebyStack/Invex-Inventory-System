// What a shared device does with a PIN, with WebCrypto as the browser does it. Not the server's code on purpose.
const { signIn } = require('./setup');
const { subtle } = globalThis.crypto;
const text = (value) => Buffer.from(value);
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

/** JSON with the keys of every object in order. */
const ordered = (value) => {
  if (Array.isArray(value)) return `[${value.map((v) => ordered(v ?? null)).join()}]`;
  if (typeof value === 'string') return JSON.stringify(value.replace(/[\0-\x08\v\f\x0e-\x1f\ufffe\uffff\p{Cs}]/gu, '')); // what the server takes out
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${ordered(value[k])}`).join()}}`;
};

/**
 * The `who` of a request. `pinKey` comes from the snapshot; `about` is what the PIN is given for (a record's id), and
 * `contents` what the person saw. Without contents it is sealed as the app did before 024.
 */
async function seal(pinKey, { userId, about, pin, contents, plain = JSON.stringify({ pin }) }) {
  const ad = contents === undefined ? `invex-pin-v1\n${about}\n${userId}`
    : `invex-pin-v2\n${about}\n${Buffer.from(await subtle.digest('SHA-256', text(ordered(contents)))).toString('hex')}\n${userId}`;
  const server = await subtle.importKey('raw', Buffer.from(pinKey, 'base64url'), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const own = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const epk = Buffer.from(await subtle.exportKey('raw', own.publicKey));
  const shared = await subtle.importKey('raw', await subtle.deriveBits({ name: 'ECDH', public: server }, own.privateKey, 256), 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk, info: text('invex-pin-v1') }, shared, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text(ad) }, key, text(plain));
  return { user_id: userId, epk: b64(epk), iv: b64(iv), ct: b64(ct) };
}

/** Turns a fresh admin session into a shared device: { id, token, cookie, pinKey, user, answer, who(userId, about, pin, contents), sign(record, userId, pin) }. */
async function shareDevice(t, { name = 'Front desk', site = t.ids.storeA, admin = t.ids.admin } = {}) {
  const answer = await t.call(await signIn(t.db, admin), 'POST', '/devices', { name, location_id: site });
  if (answer.status !== 201) throw new Error(`${answer.status} ${answer.text}`);
  const { token, user, data } = answer.body;
  const cookie = answer.headers.get('set-cookie').split(';')[0];
  const snapshot = await t.call(token, 'GET', '/sync/snapshot');
  const pinKey = snapshot.body.pin_key;
  const who = (userId, about, pin, contents) => seal(pinKey, { userId, about, pin, contents });
  const sign = (record, userId, pin) => who(userId, record.id, pin, [record.kind, record.location_id, record.made_at, record.data]);
  return { id: data.id, token, cookie, pinKey, user, answer, who, sign };
}

/** Gives someone a PIN as an admin would. */
async function setPin(t, userId, pin) {
  const r = await t.call(await signIn(t.db, t.ids.user), 'PUT', `/users/${userId}/pin`, { pin });
  if (r.status !== 200) throw new Error(`${r.status} ${r.text}`);
}

module.exports = { seal, shareDevice, setPin };
