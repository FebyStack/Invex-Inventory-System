// A live-update connection that breaks, or sends something nobody can read, ends itself and never the server.
// Each case runs in its own process, because the failure it guards against ends the process. Run: pnpm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { DB } = require('./setup');

const CHILD = `
  const net = require('node:net');
  const auth = require('./backend/middleware/authMiddleware');
  const user = { id: 1, username: 'tester', role: 'super_admin', location_id: 1 };
  auth.resolveToken = async () => ({ ...user, user, sessionId: 1 }); // sign-in has its own tests
  const server = require('node:http').createServer((req, res) => res.end('ok'));
  require('./backend/services/realtimeService').init(server);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  server.listen(0, '127.0.0.1', async () => {
    const { port } = server.address();
    const socket = net.connect(port, '127.0.0.1');
    let closed = false;
    socket.on('error', () => {}).on('close', () => { closed = true; }).resume();
    socket.write('GET ' + process.env.ADDRESS + ' HTTP/1.1\\r\\nHost: x\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n'
      + 'Sec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n');
    await wait(150);
    if (process.env.BYTES) { socket.write(Buffer.from(process.env.BYTES, 'hex')); await wait(150); }
    const closedByServer = closed;
    socket.resetAndDestroy();
    await wait(150);
    const answer = await (await fetch('http://127.0.0.1:' + port)).text();
    console.log(JSON.stringify({ closedByServer, answer }));
    process.exit(0);
  });`;
const run = (ADDRESS, BYTES = '') => new Promise((resolve) => {
  execFile(process.execPath, ['-e', CHILD], {
    cwd: path.join(__dirname, '../..'),
    timeout: 20_000,
    env: {
      ...process.env, ADDRESS, BYTES, DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user,
      DB_PASSWORD: DB.password, DB_SSL: 'false', DATABASE_URL: '', NODE_ENV: 'test', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '',
    },
  }, (err, stdout, stderr) => resolve(err ? { ended: stderr.slice(-400) } : JSON.parse(stdout.trim().split('\n').pop())));
});

for (const [name, address, bytes] of [
  ['an address other than /ws', '/elsewhere'],
  ['an address that cannot be read', 'http://['],
  ['a broken message on an open connection', '/ws?token=x', 'ffffffff'],
]) {
  test(name, { concurrency: true }, async () => assert.deepEqual(await run(address, bytes), { closedByServer: true, answer: 'ok' }));
}
test('an ordinary connection stays open until the client leaves', async () => {
  assert.deepEqual(await run('/ws?token=x'), { closedByServer: false, answer: 'ok' });
});
