// A connection that breaks, or sends something nobody can read, ends itself and never the server. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { signIn } = require('./setup');
const { start } = require('./api');

// An error nobody listens for ends the server. Here the test runner would only mention it, so it is noted.
const fatal = [];
process.on('uncaughtException', (err) => fatal.push(err.message));
process.on('unhandledRejection', (err) => fatal.push(err.message));

let app;
before(async () => { app = await start(); });
after(() => app?.stop());

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const HANDSHAKE = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';
/** Opens a plain connection and sends `text` as it is: { socket, closed }, with everything it received in `socket.got`. */
const send = (text) => new Promise((resolve) => {
  const socket = net.connect(app.port, '127.0.0.1', () => { socket.write(text); resolve(socket); });
  socket.got = '';
  socket.on('data', (data) => { socket.got += data.toString('latin1'); });
  socket.on('error', () => {});
  socket.closed = new Promise((done) => { socket.on('close', done); });
});
const answers = async () => {
  assert.equal((await app.call(null, 'GET', '/health')).status, 200);
  assert.deepEqual(fatal.splice(0), []);
};

test('an upgrade for any other address is closed, also when the line drops', async () => {
  const dropped = await send(`GET /elsewhere HTTP/1.1\r\nHost: x\r\n${HANDSHAKE}`);
  await wait(100);
  dropped.resetAndDestroy();
  await wait(100);
  await answers();

  const left = await send(`GET /elsewhere HTTP/1.1\r\nHost: x\r\n${HANDSHAKE}`);
  assert.notEqual(await Promise.race([left.closed, wait(2000).then(() => 'open')]), 'open');
});

test('an upgrade for an address that cannot be read is closed', async () => {
  const odd = await send(`GET http://[::1/ws HTTP/1.1\r\nHost: x\r\n${HANDSHAKE}`);
  assert.notEqual(await Promise.race([odd.closed, wait(2000).then(() => 'open')]), 'open');
  await answers();
});

test('a broken message on an open web socket closes only that one', async () => {
  const token = await signIn(app.db, app.ids.admin);
  const other = await app.openSocket(token);
  const socket = await send(`GET /ws?token=${token} HTTP/1.1\r\nHost: x\r\n${HANDSHAKE}`);
  while (!socket.got.includes('hello')) await wait(20);
  socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));

  await socket.closed;
  await answers();
  assert.equal(other.readyState, other.OPEN);
});

test('an import with an empty row in it is refused', async () => {
  const token = await signIn(app.db, app.ids.admin);
  const answer = await Promise.race([
    app.call(token, 'POST', '/import/products/commit', { rows: [null] }).then((res) => res.status), wait(2000).then(() => 'nothing')]);
  assert.notEqual(answer, 'nothing');
  await answers();
});

test('a file that is uploaded is never on the disk, also when it breaks off', async () => {
  const folder = path.join(__dirname, '../../backend/uploads');
  const before = fs.readdirSync(folder);
  const token = await signIn(app.db, app.ids.admin);
  const half = `--x\r\nContent-Disposition: form-data; name="file"; filename="p.csv"\r\nContent-Type: text/csv\r\n\r\nname\r\n${'WIDGET\r\n'.repeat(20_000)}`;
  const socket = await send(`POST /api/import/products HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Type: multipart/form-data; boundary=x\r\nContent-Length: ${half.length + 9}\r\n\r\n${half}`);
  await wait(300);
  assert.deepEqual(fs.readdirSync(folder), before);
  socket.resetAndDestroy();
  await wait(100);
  await answers();
});
