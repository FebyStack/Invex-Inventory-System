import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backendOrigin = env.VITE_BACKEND_ORIGIN || 'http://localhost:3000'

  return {
    plugins: [react(), tailwindcss()],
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
