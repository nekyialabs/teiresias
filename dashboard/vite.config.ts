import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The Teiresias dashboard: a Vite + React SPA, built to dashboard/dist and served by the local server
// (src/local/server.ts), which falls back to index.html for any address that is not a file or an API path.
//
// In development the dashboard runs on its own port and proxies the server's paths to the real one, so the
// session cookie and the X-Teiresias header work with no CORS. Set MIND_PROXY when the server is not on
// loopback:8797.
const target = process.env.MIND_PROXY || 'http://127.0.0.1:8797';

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.PORT) || 4321,
    proxy: {
      '/api': { target, changeOrigin: true },
      '/health': { target, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
  },
});
