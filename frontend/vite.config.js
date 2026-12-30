import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The dashboard talks to the backend in backend/app/ (uvicorn app.main:app --port 8001).
// Everything under /api is proxied there with the /api prefix removed, so the browser
// only ever sees one origin. Set BACKEND_URL to point somewhere else.
const backend = process.env.BACKEND_URL || 'http://localhost:8001'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: backend, changeOrigin: true, rewrite: (p) => p.replace(/^\/api/, '') },
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
})
