import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The browser only ever talks to this origin. /api is proxied to admin-api, so
// cookies are first-party and no CORS is needed (same layout as on Vercel).
export default defineConfig({
  plugins: [react()],
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8001', changeOrigin: false },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
