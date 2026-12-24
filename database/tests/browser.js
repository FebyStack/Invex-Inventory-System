// The web app's own code for saving (frontend/src/lib/offline/sync.ts and all it uses), run in Node: with a small
// stand-in for what a browser gives it, and a connection to the real server that can lose requests and answers.
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const SRC = pathToFileURL(path.join(__dirname, '../../frontend/src/')).href;
const frontend = (name) => require(require.resolve(name, { paths: [path.join(__dirname, '../../frontend')] }));
const STAND_INS = {
  '@/components/Toast': 'export const toast = (text) => globalThis.toasts.push(text);',
  './env': "export const API_BASE = 'http://app.test/api';",
};
// Every page load gets its own copy of the app's modules: ?page=1, ?page=2, …
registerHooks({
  resolve(name, context, next) {
    const page = /^file:.*(\?page=\d+)$/.exec(context.parentURL ?? '')?.[1];
    if (page && STAND_INS[name]) return { url: `data:text/javascript,${encodeURIComponent(STAND_INS[name])}`, format: 'module', shortCircuit: true };
    if (!page || !/^(@\/|\.)/.test(name)) return next(name, context);
    const file = name.startsWith('@/') ? new URL(name.slice(2), SRC) : new URL(name, context.parentURL);
    return { url: `${file.origin === 'null' ? 'file://' : ''}${file.pathname.replace(/\.ts$/, '')}.ts${page}`, format: 'module-typescript', shortCircuit: true };
  },
});

/** As much of IndexedDB as db.ts uses. `clear()` is a browser that throws the storage away while the page is open. */
function fakeIndexedDB() {
  let data = { version: 0, stores: {} };
  let turn = Promise.resolve();
  const connections = new Set();
  const key = (value) => JSON.stringify(value);

  const transaction = (from) => {
    const before = structuredClone(from.stores);
    const todo = [];
    let over = false;
    const ask = (work) => { const request = {}; todo.push([request, work]); return request; };
    const objectStore = (name) => {
      const s = from.stores[name];
      const values = () => [...s.rows.entries()].sort(([a], [b]) => JSON.parse(a) - JSON.parse(b) || 0).map(([, value]) => structuredClone(value));
      const put = (value, k) => {
        const kept = structuredClone(value);
        if (s.keyPath) k = kept[s.keyPath] ??= ++s.last;
        s.rows.set(key(k), kept);
        return k;
      };
      return {
        get: (k) => ask(() => structuredClone(s.rows.get(key(k)))), getAll: () => ask(values), count: () => ask(() => s.rows.size),
        getAllKeys: () => ask(() => [...s.rows.keys()].map((k) => JSON.parse(k))), put: (value, k) => ask(() => put(value, k)), add: (value) => ask(() => put(value)),
        delete: (k) => ask(() => void s.rows.delete(key(k))), clear: () => ask(() => s.rows.clear()), openCursor: () => ask(() => null),
      };
    };
    const t = { objectStore, error: null, abort: () => { if (over) return; over = true; from.stores = before; t.onabort?.(); } };
    turn = turn.then(async () => {
      await new Promise(setImmediate);
      while (todo.length && !over) {
        const [request, work] = todo.shift();
        request.result = work();
        request.onsuccess?.({ target: request });
        await new Promise(setImmediate); // whoever waits for it may ask for more in the same transaction
      }
      if (!over) { over = true; t.oncomplete?.(); }
    });
    return t;
  };
  return {
    open(name, version) {
      const request = {};
      setImmediate(() => {
        const mine = data;
        const db = {
          open: true, close() { db.open = false; },
          createObjectStore: (store, { keyPath } = {}) => { mine.stores[store] = { keyPath, last: 0, rows: new Map() }; },
          transaction: () => { if (!db.open) throw new DOMException('The connection is closed.', 'InvalidStateError'); return transaction(mine); },
        };
        connections.add(db);
        request.result = db;
        const oldVersion = mine.version;
        if (oldVersion < version) {
          mine.version = version;
          request.transaction = { objectStore: () => ({ openCursor: () => ({}) }) };
          request.onupgradeneeded({ oldVersion });
        }
        request.onsuccess();
      });
      return request;
    },
    clear() {
      data = { version: 0, stores: {} };
      for (const db of connections) { db.open = false; db.onclose?.(); }
      connections.clear();
    },
  };
}

const DEVICES = {
  safari: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 },
  homeScreen: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5, standalone: true },
  chrome: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', maxTouchPoints: 0 },
};

/**
 * A browser on `device` (see DEVICES) that is signed in with `cookie`, talking to the server on `port`:
 * - `net.lose` / `net.never`: how many of the next POSTs to /sync are saved without an answer / never arrive. `net.down`: nothing gets through. `net.asked`: every request.
 * - `net.meanwhile`: called once, while the next POST to /sync is on its way.
 * - `load()`: opens the page, again too; what the page before it had in memory is gone. `load({ tab: true })`: in a second tab. Gives the app's modules: { sync, waiting, session, drafts, saveList, db, leftList, step }.
 * - `show(component)`: draws a component that has only hooks, with React itself. Gives what takes it off the screen.
 * - `clear({ all })`: the browser throws away IndexedDB, or all it kept but the cookie.
 */
function openBrowser(device, port, cookie) {
  const kept = new Map();
  const indexedDB = fakeIndexedDB();
  const net = { lose: 0, never: 0, down: false, meanwhile: null, asked: [] };
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const realFetch = globalThis.fetch.real ?? globalThis.fetch;
  const lost = () => { throw new TypeError('Failed to fetch'); };
  define('fetch', Object.assign(async (url, init = {}) => {
    if (!String(url).startsWith('http://app.test')) return realFetch(url, init);
    const { pathname, search } = new URL(url);
    net.asked.push(`${init.method ?? 'GET'} ${pathname.slice(4)}`);
    if (net.down) lost();
    const isSave = pathname === '/api/sync' && init.method === 'POST';
    if (isSave && net.meanwhile) { const { meanwhile } = net; net.meanwhile = null; await meanwhile(); }
    if (isSave && net.never) { net.never -= 1; lost(); }
    const res = await realFetch(`http://127.0.0.1:${port}${pathname}${search}`, { ...init, cache: undefined, headers: { ...Object.fromEntries(new Headers(init.headers)), cookie } });
    if (isSave && net.lose) { net.lose -= 1; await res.arrayBuffer(); lost(); }
    return res;
  }, { real: realFetch }));
  define('localStorage', { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } });
  define('indexedDB', indexedDB);
  define('navigator', { onLine: true, ...DEVICES[device] });
  define('matchMedia', () => ({ matches: Boolean(DEVICES[device].standalone) }));
  define('BroadcastChannel', class { postMessage() {} });
  define('document', Object.assign(new EventTarget(), { visibilityState: 'visible', querySelectorAll: () => [] }));
  // One tab keeps the lists (drafts.ts), and one sends at a time.
  let held = false;
  let turn = Promise.resolve();
  navigator.locks = { request: (name, ...rest) => {
    const work = rest.at(-1);
    if (name !== 'invex-lists') return (turn = turn.then(work, work));
    if (held) return new Promise(() => {});
    held = true;
    return Promise.resolve().then(work);
  } };

  const load = async ({ tab = false } = {}) => {
    held &&= tab;
    turn = Promise.resolve();
    define('toasts', []);
    define('window', Object.assign(new EventTarget(), { location: { replace() {}, reload() {} }, HTMLIFrameElement: class {} }));
    const page = `?page=${load.pages = (load.pages ?? openBrowser.pages ?? 0) + 1}`;
    openBrowser.pages = load.pages;
    const get = (file) => import(`${SRC}lib/${file}.ts${page}`);
    const [sync, waiting, session, drafts, saveList, db, leftList, step] = await Promise.all(['offline/sync', 'offline/waiting', 'session', 'offline/drafts', 'offline/useSaveList', 'offline/db', 'offline/leftList', 'useTransferStep'].map(get));
    await sync.openDevice();
    await sync.syncNow();
    return { sync, waiting, session, drafts, saveList, db, leftList, step };
  };
  const show = (component) => {
    const { createElement } = frontend('react');
    const { createRoot } = frontend('react-dom/client');
    const { flushSync } = frontend('react-dom');
    const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', ownerDocument: document }));
    flushSync(() => root.render(createElement(component)));
    return () => flushSync(() => root.unmount());
  };
  return { net, load, show, kept, clear: ({ all = false } = {}) => { indexedDB.clear(); if (all) kept.clear(); } };
}

module.exports = { openBrowser, SRC };
