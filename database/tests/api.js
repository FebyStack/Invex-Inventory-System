// Runs the real app on the throwaway test database, for tests that go through HTTP.
// Require it before anything from backend/: it sets the database the backend connects to.
const { inflateSync } = require('node:zlib');
const WebSocket = require('ws');
const { DB, rebuild, seed, connect } = require('./setup');

Object.assign(process.env, {
  DB_HOST: DB.host, DB_PORT: String(DB.port), DB_NAME: DB.database, DB_USER: DB.user, DB_PASSWORD: DB.password,
  DB_SSL: 'false', NODE_ENV: 'test', DATABASE_URL: '', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', CORS_ORIGIN: '',
  NOTIF_SCAN_INTERVAL_MS: '0', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', GROQ_API_KEY: '',
  VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '', BACKUP_HOUR: '', BACKUP_DIR: '', BACKUP_KEY: '', BACKUP_KEEP_DAYS: '',
});
const app = require('../../backend/src/app');
const { pool } = require('../../backend/src/config/db');
const realtime = require('../../backend/services/realtimeService');
const entered = require('../../backend/services/entered');

if (pool.options.host !== DB.host || pool.options.database !== DB.database) {
  throw new Error(`Backend pool points at ${pool.options.host}/${pool.options.database}, not the test database.`);
}

// Tests record the same again and again, and mean it. Only those about that let Invex refuse it: noDoubles(true).
let refuses = false;
const { refuseTwice } = entered;
entered.refuseTwice = async (...record) => (refuses ? refuseTwice(...record) : undefined);
const noDoubles = (on) => { refuses = on; };

/** Rebuilds and seeds the database and starts the app: { db, ids, port, call, raw, page, openSocket, during, stop }. */
async function start() {
  rebuild();
  const db = await connect();
  const ids = await seed(db);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  realtime.init(server);
  const { port } = server.address();

  /** A page or file of the app itself, by its whole path. */
  const page = (path, options) => fetch(`http://127.0.0.1:${port}${path}`, options);
  /** The app sends a name with every record; Invex may only use it for an account that it does not know. */
  const named = (body) => (Array.isArray(body?.records) ? { ...body, records: body.records.map((r) => (r?.kind ? { made_as: 'Not to be used', ...r } : r)) } : body);
  /** One request. `url` is the part after /api. Returns { status, headers, body, text }. */
  const call = async (token, method, url, body, headers = {}) => {
    const res = await page(`/api${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: body instanceof Buffer || body === undefined ? body : JSON.stringify(url === '/sync' ? named(body) : body),
    });
    const text = await res.text();
    const json = /json/.test(res.headers.get('content-type') || '') ? JSON.parse(text) : null;
    return { status: res.status, headers: res.headers, body: json, text };
  };
  /** A POST whose body is sent exactly as written. */
  const raw = (token, url, text) => call(token, 'POST', url, Buffer.from(text));
  const sockets = [];
  /** Opens /ws and resolves once it is connected. `closed` resolves to the close code, `messages` collects what arrives. */
  const openSocket = (token) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    ws.messages = [];
    sockets.push(ws);
    ws.closed = new Promise((done) => { ws.on('close', done); });
    ws.on('message', (raw) => ws.messages.push(JSON.parse(raw)));
    ws.on('open', () => resolve(ws));
    ws.on('unexpected-response', (req, res) => { req.destroy(); reject(new Error(`/ws answered ${res.statusCode}`)); });
    ws.on('error', reject);
  });
  /**
   * The answer to `request()`, sent while somebody else's change (`sql`) is made but not saved yet. It is saved as soon as
   * the request waits for it, or after half a second when it does not.
   */
  const during = async (sql, params, request) => {
    await db.query('BEGIN');
    await db.query(sql, params);
    const answer = request();
    for (let i = 0; i < 25; i += 1) {
      await new Promise((done) => { setTimeout(done, 20); });
      if ((await db.query('SELECT 1 FROM pg_locks WHERE NOT granted AND transactionid = pg_current_xact_id()::xid')).rowCount) break;
    }
    await db.query('COMMIT');
    return answer;
  };
  const stop = async () => {
    sockets.forEach((ws) => ws.terminate());
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await db.end();
    await pool.end();
  };
  return { db, ids, port, call, raw, page, openSocket, during, stop };
}

const mountOf = ({ regexp }) => (regexp.fast_slash ? '' : regexp.source.replace('\\/?(?=\\/|$)', '').slice(1).replaceAll('\\/', '/'));

/** Every route the app answers, as 'GET /api/orders/:id'. */
const routes = (stack = app._router.stack, prefix = '') => stack.flatMap((layer) => {
  if (layer.route) return Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${(prefix + layer.route.path).replace(/(.)\/$/, '$1')}`);
  return layer.handle.stack ? routes(layer.handle.stack, prefix + mountOf(layer)) : [];
});

/** What is written in a PDF, as far as numbers go. */
const pdfText = (bytes) => bytes.toString('latin1').split(/\nstream\r?\n/).slice(1).map((part) => {
  try { return inflateSync(Buffer.from(part.split('\nendstream')[0], 'latin1')).toString('latin1'); } catch { return ''; }
}).join('\n');

module.exports = { start, routes, pdfText, noDoubles };
