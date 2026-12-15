import fs from 'node:fs'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.DEV_BACKEND_URL || 'http://localhost:5000'
  // Phones need HTTPS for the microphone: point these at a mkcert certificate (see docs).
  const https = env.DEV_HTTPS_CERT && env.DEV_HTTPS_KEY
    ? { cert: fs.readFileSync(env.DEV_HTTPS_CERT), key: fs.readFileSync(env.DEV_HTTPS_KEY) }
    : undefined
  const proxy = {
    '/api': { target, changeOrigin: true, xfwd: true },
    '/socket.io': { target, ws: true, changeOrigin: true, xfwd: true },
  }
  if (command === 'build' && process.env.VERCEL && !env.VITE_API_URL) {
    throw new Error('Set VITE_API_URL and VITE_SOCKET_URL in the Vercel project settings.')
  }
  const server = { host: '0.0.0.0', https, proxy, allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app', '.ngrok-free.dev'] }
  return {
    plugins: [react()],
    server: { ...server, port: 5173, strictPort: true },
    preview: { ...server, port: 4173 },
    build: {
      outDir: 'dist',
      sourcemap: false,
      rollupOptions: { output: { manualChunks: { vendor: ['react', 'react-dom', 'react-router-dom'], charts: ['chart.js', 'react-chartjs-2'], socket: ['socket.io-client'] } } },
    },
  }
})
