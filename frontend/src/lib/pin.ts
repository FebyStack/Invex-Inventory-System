/** Who a record is made by on a shared device. The PIN is in it only encrypted, for the server. */
export type Who = { user_id: number; epk: string; iv: string; ct: string };
/** What the person entered. In memory only, until it is sealed. */
export type Pin = { user_id: number; pin: string };

const LABEL = 'invex-pin-v1';
const bytes = (text: string) => new TextEncoder().encode(text);
const base64url = (data: ArrayBuffer | Uint8Array<ArrayBuffer>) => btoa(String.fromCharCode(...new Uint8Array(data)))
  .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

// The server takes these out of what is sent (cleanText in backend/src/utils/input.js).
// eslint-disable-next-line no-control-regex -- these characters are what it looks for
const NOT_TEXT = /[\0-\x08\v\f\x0e-\x1f\ufffe\uffff\p{Cs}]/gu;
/** The contents as one text, whatever the order of the keys and without what is no text. */
const textOf = (contents: unknown[]) => JSON.stringify(contents, (_, value) => (typeof value === 'string' ? value.replace(NOT_TEXT, '') : value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value));

/**
 * Encrypts a PIN with the server's public key (backend/src/utils/pinBox.js opens it), for one person and one thing:
 * `about` is the record's id, or `undo:<kind>:<id>`, and `contents` what the person saw of it, exactly as it is sent:
 * [kind, location_id, made_at, data] of a record, [reason] of an undo. Nothing kept on the device can check a PIN.
 */
export async function sealPin(serverKey: string | undefined, { user_id, pin }: Pin, about: string, contents: unknown[]): Promise<Who> {
  if (!serverKey || !crypto.subtle) throw new Error('This device cannot take a PIN yet. Connect to the internet once, then try again.');
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const raw = Uint8Array.from(atob(serverKey.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const server = await crypto.subtle.importKey('raw', raw, curve, false, []);
  const own = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  const epk = await crypto.subtle.exportKey('raw', own.publicKey);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: server }, own.privateKey, 256);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk, info: bytes(LABEL) },
    await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const seen = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(textOf(contents))))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes(`invex-pin-v2\n${about}\n${seen}\n${user_id}`) }, key, bytes(JSON.stringify({ pin })));
  return { user_id, epk: base64url(epk), iv: base64url(iv), ct: base64url(ct) };
}
