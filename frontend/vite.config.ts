import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'

/**
 * Writes dist/sw.js, which keeps the built app on the device so that it opens without a connection. Only the app's own
 * files: anything under /api and /ws never passes through it. Every build gets its own cache, filled before it is used; from then on every opening gets that build.
 * A file is kept only when it is exactly the one of this build. Otherwise the older build goes on, and the browser tries again later.
 * It also shows the notifications of the restock list (lib/push.ts).
 */
function serviceWorker(): Plugin {
  let dist = ''
  return {
    name: 'invex-service-worker',
    apply: 'build',
    configResolved(config) { dist = path.resolve(config.root, config.build.outDir) },
    closeBundle() {
      const files = fs.readdirSync(dist, { recursive: true, encoding: 'utf8' })
        .filter((f) => f !== 'sw.js' && f !== 'robots.txt' && !f.includes('zxing_writer') /* half a MB for one page that needs the internet (lib/qr.ts) */ && fs.statSync(path.join(dist, f)).isFile()).sort()
      const hash = createHash('sha256')
      const known: Record<string, string> = {}
      for (const f of files) {
        const content = fs.readFileSync(path.join(dist, f))
        hash.update(f).update(content)
        known[`/${f.split(path.sep).join('/')}`] = `sha256-${createHash('sha256').update(content).digest('base64')}`
      }
      fs.writeFileSync(path.join(dist, 'sw.js'), `const CACHE = 'invex-${hash.digest('hex').slice(0, 12)}';
const FILES = ${JSON.stringify(known)};
/** All or nothing: another content (integrity) or a redirect fails, and then none of them is kept. */
const fill = async () => {
  const cache = await caches.open(CACHE);
  const kept = (await cache.keys()).map((r) => new URL(r.url).pathname);
  await cache.addAll(Object.keys(FILES).filter((f) => !kept.includes(f)).map((f) => new Request(f, { cache: 'reload', redirect: 'error', integrity: FILES[f] })));
};
self.addEventListener('install', (e) => e.waitUntil(fill().then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const { origin, pathname } = new URL(e.request.url);
  if (e.request.method !== 'GET' || origin !== location.origin || /^\\/(api|ws)/.test(pathname)) return;
  const file = e.request.mode === 'navigate' ? '/index.html' : pathname;
  if (file === '/index.html') e.waitUntil(fill().catch(() => {})); // the browser may have thrown files away
  if (FILES[file]) e.respondWith(caches.open(CACHE).then((cache) => cache.match(file)).then((hit) => hit || fetch(e.request)));
});
self.addEventListener('push', (e) => {
  let sent = null;
  try { sent = e.data.json(); } catch { /* the browser wants to see a notification for every push, so a plain one follows */ }
  const known = typeof sent?.title === 'string' && sent.title;
  const tag = known && typeof sent.tag === 'string' ? sent.tag : '';
  e.waitUntil(self.registration.showNotification(known || 'Open Invex', {
    body: known && typeof sent.body === 'string' ? sent.body : '', tag, renotify: !!tag, icon: '/icons/icon-192.png', data: { link: sent?.link },
  }));
});
/** Only a page of this app: '//other.site' starts with a / too. */
const pageOf = (link) => {
  if (typeof link !== 'string' || !link.startsWith('/')) return '/';
  try { const to = new URL(link, location.origin); return to.origin === location.origin ? to.pathname + to.search + to.hash : '/'; } catch { return '/'; }
};
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = pageOf(e.notification.data?.link);
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (open) => {
    const page = open.find((c) => c.focused) || open[0];
    if (!page) return self.clients.openWindow(link);
    page.postMessage({ link }); // the app goes there itself, so a form with something in it can ask first
    return page.focus();
  }));
});
`)
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backendOrigin = env.VITE_BACKEND_ORIGIN || 'http://localhost:3000'

  return {
    plugins: [react(), tailwindcss(), serviceWorker()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': { target: backendOrigin, changeOrigin: true },
        '/ws': { target: backendOrigin, ws: true }, // with its own Host: the server compares it with the page
        '/uploads': { target: backendOrigin, changeOrigin: true },
      },
    },
    build: { outDir: 'dist', emptyOutDir: true },
  }
})
