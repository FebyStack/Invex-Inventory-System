const { WebSocketServer } = require('ws');
const url = require('url');
const { resolveToken } = require('../middleware/authMiddleware');
const { can, everySite } = require('../src/utils/capabilities');

// Heartbeat keeps idle proxies from killing the socket and lets the server
// notice half-open connections (no PONG within the interval => terminate).
const HEARTBEAT_MS = 30_000;

const SIGNED_OUT = 4401; // close code: the session ended, or the person's role or site changed

let wss = null;

/**
 * Attach a WebSocket server to the existing HTTP server at path /ws.
 * Clients must connect with a valid access token in the `?token=` query param (same rules as the HTTP API).
 */
function init(httpServer) {
  if (wss) return wss;

  wss = new WebSocketServer({ noServer: true });

  // Runs before the handler below: a connection that breaks, or asks for anything but /ws, ends itself and never the server.
  httpServer.on('upgrade', (req, socket) => {
    socket.on('error', () => socket.destroy());
    try {
      if (url.parse(req.url).pathname === '/ws') return;
    } catch {
      req.url = '/'; // unreadable: the handler below would fail on it too
    }
    socket.destroy();
  });

  // Hook into HTTP upgrade so we can authenticate before completing the
  // WebSocket handshake. Anything other than /ws is left alone.
  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname, query } = url.parse(req.url, true);
    if (pathname !== '/ws') return;

    // The token check is async: a client that drops the connection meanwhile must not crash the process.
    const onSocketError = () => socket.destroy();
    socket.on('error', onSocketError);
    const refuse = (status) => {
      socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      socket.destroy();
    };

    resolveToken(query.token).then(({ user, sessionId }) => {
      if (socket.destroyed) return;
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
