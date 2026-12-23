const { WebSocketServer } = require('ws');
const { resolveToken } = require('../middleware/authMiddleware');
const { can, everySite } = require('../src/utils/capabilities');
const config = require('../src/config/env');

// Heartbeat keeps idle proxies from killing the socket and lets the server
// notice half-open connections (no PONG within the interval => terminate).
const HEARTBEAT_MS = 30_000;

const SIGNED_OUT = 4401; // close code: the session ended, or the person's role or site changed

let wss = null;

/**
 * Is this the app itself, or a site that CORS_ORIGIN lists? The same rule as the HTTP API; what is no browser names no
 * origin. A proxy may have put its own name in Host.
 */
function ownPage({ origin, host, 'x-forwarded-host': forwarded }) {
  if (!origin || config.corsOrigin.split(',').some((other) => other.trim() === origin)) return true;
  try { return [host, forwarded].includes(new URL(origin).host); } catch { return false; }
}

/**
 * Attach a WebSocket server to the existing HTTP server at path /ws.
 * Clients must connect with a valid access token (same rules as the HTTP API) as the second subprotocol, after `invex`:
 * proxies write addresses in their logs, and these not. An app from before that still sends it as `?token=`.
 */
function init(httpServer) {
  if (wss) return wss;

  wss = new WebSocketServer({ noServer: true, maxPayload: 1024 }); // clients have nothing to say

  // A request that offers another protocol (h2c) gets its ordinary answer. Before Node 24.9 it gets none.
  httpServer.shouldUpgradeCallback = (req) => /^websocket$/i.test(req.headers.upgrade);

  // Hook into HTTP upgrade so we can authenticate before completing the
  // WebSocket handshake. Anything other than /ws is left alone.
  httpServer.on('upgrade', (req, socket, head) => {
    // A connection that breaks, or asks for something else, ends itself and never the server.
    const onSocketError = () => socket.destroy();
    socket.on('error', onSocketError);
    let address;
    try { address = new URL(req.url, 'http://invex'); } catch { return socket.destroy(); }
    if (address.pathname !== '/ws') return socket.destroy();
    const refuse = (status) => {
      socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      socket.destroy();
    };

    if (!ownPage(req.headers)) return refuse('403 Forbidden');

    const [, token] = (req.headers['sec-websocket-protocol'] ?? '').split(/\s*,\s*/);
    resolveToken(token ?? address.searchParams.get('token')).then(({ user, sessionId }) => {
      if (socket.destroyed) return;
      // Whoever walks past a shared device would see its alerts.
      if (user.device) return refuse('403 Forbidden');
      // Same rule as the HTTP API: no site, no inventory notifications.
      if (!everySite(user) && user.location_id == null) return refuse('403 Forbidden');

      socket.removeListener('error', onSocketError); // ws attaches its own handlers from here on
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.user = user;
        ws.sessionId = sessionId;
        ws.isAlive = true;
        wss.emit('connection', ws, req);
      });
    }).catch((err) => {
      if (!err.isAuthError) console.error('[realtime] handshake failed:', err.message);
      refuse(err.isAuthError ? '401 Unauthorized' : '503 Service Unavailable');
    });
  });

  wss.on('connection', (ws) => {
    ws.on('error', () => ws.terminate());
    ws.send(JSON.stringify({ type: 'hello', data: { ts: Date.now() } }));

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
      // Clients don't need to push anything today; accept and ignore so
      // future features (acks, subscriptions) can land without a protocol bump.
      try { JSON.parse(raw.toString()); } catch { /* ignore */ }
    });
  });

  // Drop dead sockets. Without this, broken connections sit forever.
  const heartbeat = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    });
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  wss.on('close', () => clearInterval(heartbeat));

  console.log('[realtime] WebSocket server attached at /ws');
  return wss;
}

/** Send a JSON message to the signed-in clients whose user `matches`. No-op if the service hasn't been initialized. */
function sendWhere(matches, message) {
  const payload = JSON.stringify(message);
  wss?.clients.forEach((ws) => {
    if (ws.readyState !== ws.OPEN || !matches(ws.user)) return;
    try { ws.send(payload); } catch { /* ignore */ }
  });
}

/**
 * To every client that may see it: with `locationId`, only people of that site and those who see every site; with
 * `capability`, only who has it.
 */
const broadcast = (message, locationId = null, capability = null) => sendWhere((user) =>
  (locationId === null || user.location_id === locationId || everySite(user)) && (!capability || can(user.role, capability)), message);

/** To everything one person has open. */
const sendTo = (userId, message) => sendWhere((user) => user.id === userId, message);

const closeWhere = (matches) => wss?.clients.forEach((ws) => { if (matches(ws)) ws.close(SIGNED_OUT); });

/** Cuts off the sockets of sessions that just ended. Call it after the change is committed. */
const closeSessions = (ids) => closeWhere((ws) => ids.includes(ws.sessionId));

/** Makes a person's sockets reconnect, because their role or site changed. */
const closeUser = (userId) => closeWhere((ws) => ws.user.id === userId);

module.exports = { init, broadcast, sendTo, closeSessions, closeUser };
