import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'

/**
 * Writes dist/sw.js, which keeps the built app on the device so that it opens without a connection. Only the app's own
 * files: anything under /api and /ws never passes through it. Every build gets its own cache, filled before it is used; from then on every opening gets that build.
 */
function serviceWorker(): Plugin {
  let dist = ''
  return {
    name: 'invex-service-worker',
    apply: 'build',
    configResolved(config) { dist = path.resolve(config.root, config.build.outDir) },
    closeBundle() {
      const files = fs.readdirSync(dist, { recursive: true, encoding: 'utf8' })
        .filter((f) => f !== 'sw.js' && f !== 'robots.txt' && fs.statSync(path.join(dist, f)).isFile()).sort()
      const hash = createHash('sha256')
      for (const f of files) hash.update(f).update(fs.readFileSync(path.join(dist, f)))
      fs.writeFileSync(path.join(dist, 'sw.js'), `const CACHE = 'invex-${hash.digest('hex').slice(0, 12)}';
const FILES = ${JSON.stringify(files.map((f) => `/${f.split(path.sep).join('/')}`))};
self.addEventListener('install', (e) => e.waitUntil(
  caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const { origin, pathname } = new URL(e.request.url);
  if (e.request.method !== 'GET' || origin !== location.origin || /^\\/(api|ws)/.test(pathname)) return;
  const file = e.request.mode === 'navigate' ? '/index.html' : pathname;
  if (FILES.includes(file)) e.respondWith(caches.open(CACHE).then((cache) => cache.match(file)).then((hit) => hit || fetch(e.request)));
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
        '/ws': { target: backendOrigin, ws: true, changeOrigin: true },
        '/uploads': { target: backendOrigin, changeOrigin: true },
      },
    },
    build: { outDir: 'dist', emptyOutDir: true },
  }
})
