// A push service and browsers of our own: what is sent to them can be read as a browser would (RFC 8291).
const http = require('node:http');
const { createECDH, createDecipheriv, hkdfSync, randomBytes } = require('node:crypto');
const webpush = require('web-push');
const config = require('../../backend/src/config/env');
const pushService = require('../../backend/services/pushService');

/** Starts it and points the server at it: { subscribe(name), answer, got, stop }. `answer[name]` is a status, or a function (req, res). */
async function pushBox() {
  const browsers = new Map();
  const answer = {};
  const got = []; // { name, headers, message }
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const name = req.url.slice(1);
      got.push({ name, headers: req.headers, message: JSON.parse(browsers.get(name).open(Buffer.concat(chunks))) });
      if (typeof answer[name] === 'function') return answer[name](req, res);
      return res.writeHead(answer[name] ?? 201, { Location: '/elsewhere' }).end();
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  config.push = { publicKey, privateKey, subject: 'mailto:test@example.com' };
  const real = { ...pushService.wire };
  // Only here: the server itself speaks https to public addresses, and nothing it reads can change that.
  pushService.wire.request = (url, { lookup, ...options }) => http.request({ ...options, host: '127.0.0.1', port: server.address().port, path: new URL(url).pathname });

  /** What a browser hands over when it says yes. */
  const subscribe = (name) => {
    const own = createECDH('prime256v1');
    const p256dh = own.generateKeys();
    const auth = randomBytes(16);
    browsers.set(name, { open: (body) => {
      const salt = body.subarray(0, 16);
      const from = body.subarray(21, 86);
      const secret = hkdfSync('sha256', own.computeSecret(from), auth, Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, from]), 32);
      const key = (info, length) => Buffer.from(hkdfSync('sha256', Buffer.from(secret), salt, `Content-Encoding: ${info}\0`, length));
      const box = createDecipheriv('aes-128-gcm', key('aes128gcm', 16), key('nonce', 12)).setAuthTag(body.subarray(-16));
      return Buffer.concat([box.update(body.subarray(86, -16)), box.final()]).toString().replace(/\x02$/, '');
    } });
    return { endpoint: `https://push.example.com/${name}`, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } };
  };
  const stop = () => {
    Object.assign(pushService.wire, real);
    server.closeAllConnections();
    return new Promise((resolve) => { server.close(resolve); });
  };
  return { subscribe, answer, got, stop, publicKey };
}

module.exports = { pushBox };
