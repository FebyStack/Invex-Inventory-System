// Web push: messages to the browsers that asked for them. The address of each comes from a browser, so from anyone who can
// sign in: only https to public addresses, no redirects, ten seconds, and the answer is not read.
const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');
const { ECDH } = require('node:crypto');
const webpush = require('web-push');
const config = require('../src/config/env');
const pushModel = require('../models/pushModel');
const eventModel = require('../models/eventModel');
const { HttpError } = require('../src/utils/transaction');

// Wrong or half-filled keys stop the server when it starts, not the messages later.
if (Object.values(config.push).some(Boolean)) webpush.setVapidDetails(config.push.subject, config.push.publicKey, config.push.privateKey);

/** The public key browsers subscribe with, or null when push is off. */
const key = () => config.push.publicKey || null;

// Everything that is not the public internet: this computer, private and link-local networks, and what is set aside.
const closed = new net.BlockList();
for (const range of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3']) closed.addSubnet(...split(range), 'ipv4');
for (const range of ['2001::/23', '2001:db8::/32', '2002::/16']) closed.addSubnet(...split(range), 'ipv6');
const internet6 = new net.BlockList();
internet6.addSubnet('2000::', 3, 'ipv6');
function split(range) { const [address, bits] = range.split('/'); return [address, Number(bits)]; }

const isPublic = (address) => (net.isIPv4(address) ? !closed.check(address, 'ipv4') : internet6.check(address, 'ipv6') && !closed.check(address, 'ipv6'));

/** dns.lookup that refuses such addresses. The connection uses exactly what this returns, so a name cannot change in between. */
const lookup = (host, options, done) => dns.lookup(host, options, (err, address, family) => {
  const found = err ? [] : [address].flat().map((a) => a.address ?? a);
  if (err || found.every(isPublic)) return done(err, address, family);
  return done(Object.assign(new Error('Not a public address.'), { code: 'PRIVATE_ADDRESS' }));
});

// How a message leaves. Tests replace `request` inside their own process; nothing in the configuration can.
const wire = { request: https.request, timeout: 10_000 };

/** A subscription as a browser gives it (PushSubscription.toJSON()), checked: { endpoint, p256dh, auth }. */
function readSubscription(sent) {
  try {
    const { endpoint, keys: { p256dh, auth } } = sent;
    const url = new URL(endpoint);
    // An address must be a name: `new URL` has written every other way to spell a number as one by now.
    const named = url.hostname.includes('.') && !net.isIP(url.hostname) && !url.hostname.startsWith('[');
    ECDH.convertKey(p256dh, 'prime256v1', 'base64url'); // throws when it is not a point on the curve
    if (typeof endpoint === 'string' && endpoint.length <= 1000 && url.protocol === 'https:' && !url.port && !url.username && !url.password && named
      && Buffer.from(p256dh, 'base64url').length === 65 && Buffer.from(auth, 'base64url').length === 16) return { endpoint, p256dh, auth };
  } catch { /* answered below */ }
  throw new HttpError(400, 'This browser sent something Invex cannot use. Turn notifications off and on again.', { code: 'INVALID_SUBSCRIPTION' });
}

/** Posts one message and resolves with the status of the answer. */
const post = ({ endpoint, p256dh, auth }, text, topic) => new Promise((resolve, reject) => {
  const { method, headers, body } = webpush.generateRequestDetails({ endpoint, keys: { p256dh, auth } }, text, { vapidDetails: config.push, TTL: 3600, topic });
  wire.request(endpoint, { method, headers, lookup, signal: AbortSignal.timeout(wire.timeout) })
    .on('response', (res) => { resolve(res.statusCode); res.destroy(); })
    .on('error', (err) => reject(err.name === 'AbortError' ? Object.assign(err, { code: 'TIMEOUT' }) : err))
    .end(body);
});

/** Sends to one browser and notes how it went. True when it was taken. */
async function sendOne(subscription, text, topic) {
  const { id } = subscription;
  let error = null;
  try {
    const status = await post(subscription, text, topic);
    if (status === 404 || status === 410) { // the browser does not want them any more
      await pushModel.removeById(id);
      return false;
    }
    if (status < 200 || status > 299) error = `HTTP ${status}`;
  } catch (err) {
    error = err.code || err.name;
  }
  if (error) {
    console.error(`[push] subscription ${id}: ${error}`); // never its address or keys
    void eventModel.pushFailure(error);
  }
  await pushModel.note(id, error);
  return !error;
}

/**
 * Sends { title, body, link, tag } to these subscriptions, each on its own. A newer message with the same `tag` replaces one
 * that did not reach the phone yet. Returns { sent, failed }.
 */
async function send(subscriptions, message) {
  const text = JSON.stringify(message);
  const results = key() ? await Promise.allSettled(subscriptions.map((s) => sendOne(s, text, message.tag))) : [];
  for (const { reason } of results) if (reason) console.error('[push] could not note how a message went:', reason.message);
  const sent = results.filter((r) => r.value === true).length;
  return { sent, failed: results.length - sent };
}

module.exports = { key, readSubscription, send, isPublic, wire };
