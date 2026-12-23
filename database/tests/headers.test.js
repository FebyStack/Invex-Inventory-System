// Every answer tells the browser what the page may do, and a script that got into the page does not run. Run: pnpm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { signIn } = require('./setup');
const { start } = require('./api');

let t; let token;
before(async () => { t = await start(); token = await signIn(t.db, t.ids.admin); });
after(() => t.stop());

const NO_MORE = {
  'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()', 'x-robots-tag': 'noindex, nofollow',
};

test('every kind of answer carries the rules: page, file, API, refusal, error, download', async () => {
  const auth = { Authorization: `Bearer ${token}` };
  for (const [status, url, options] of [
    [null, '/'], [null, '/stock/anything'], [200, '/manifest.webmanifest'], [404, '/nothing.js'], [200, '/api/health'], [401, '/api/users'],
    [404, '/api/nothing', { headers: auth }], [400, '/%E0%A4%A'], [400, '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }],
    [200, '/api/export/products', { headers: auth }], [200, '/api/restock.pdf', { headers: auth }], [401, '/api/users', { method: 'OPTIONS' }],
    [404, '/nothing', { method: 'POST' }],
  ]) {
    const r = await t.page(url, options);
    await r.arrayBuffer();
    if (status) assert.equal(r.status, status, url); // the page itself is there only after a build
    for (const [name, value] of Object.entries(NO_MORE)) assert.equal(r.headers.get(name), value, `${url}: ${name}`);
    const policy = r.headers.get('content-security-policy');
    assert.match(policy, /^default-src 'none'/, url); // for what is not there Express says only this
    if (r.status !== 404) assert.match(policy, /frame-ancestors 'none'/, url);
    assert.doesNotMatch(policy, /'unsafe-|\*|https?:/, url);
    assert.equal(r.headers.get('x-powered-by'), null, url);
  }
});

test('only an answer over HTTPS asks for HTTPS from then on', async () => {
  const asked = async (proto) => (await t.page('/api/health', { headers: { 'X-Forwarded-Proto': proto } })).headers.get('strict-transport-security');
  assert.deepEqual([await asked('http'), await asked('https')], [null, 'max-age=31536000']);
});

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find((file) => file && fs.existsSync(file));

test('a script that got into the page does not run', { skip: !CHROME && 'no Chrome on this computer' }, async () => {
  const { headers } = await t.page('/');
  const page = `<title>quiet</title><script>document.title = 'ran'</script><img src="x" onerror="document.title = 'ran'">
    <script src="data:text/javascript,document.title='ran'"></script><svg onload="document.title = 'ran'"></svg>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/as-sent') res.setHeader('Content-Security-Policy', headers.get('content-security-policy'));
    res.setHeader('Content-Type', 'text/html');
    res.end(page);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'invex-headers-'));
  const titleOf = (url) => new Promise((resolve, reject) => {
    execFile(CHROME, ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`, '--virtual-time-budget=2000', '--dump-dom',
      `http://127.0.0.1:${server.address().port}${url}`], { timeout: 30_000 }, (err, dom) => (err ? reject(err) : resolve(/<title>(.*?)<\/title>/.exec(dom)?.[1])));
  });
  try {
    assert.equal(await titleOf('/without'), 'ran'); // so the page above does try
    assert.equal(await titleOf('/as-sent'), 'quiet');
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
