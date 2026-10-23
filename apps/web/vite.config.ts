import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const backend = process.env.PAGEBIN_BACKEND ?? 'http://localhost:3000';

// In dev, Vite serves the React app and forwards API, MCP, themes and page slugs to the NestJS server.
// Anything whose first path segment is not a Vite internal or an SPA route is treated as a page.
const spa = 'login|setup|change-password|new|manage|folders|tags|settings|admin|oauth|search';
const pageSlug = `^/(?!(?:@|src/|node_modules/|_app/|${spa})(?:/|$))[a-z0-9][a-z0-9-]*(?:/.*)?$`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/',
  build: {
    outDir: 'dist',
    assetsDir: '_app',
    emptyOutDir: true,
    sourcemap: false,
    // The design system ships all lucide icons in one module, so the main chunk is ~1 MB (see DESIGN_SYSTEM.md).
    chunkSizeWarningLimit: 1800,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: false },
      '/mcp': { target: backend, changeOrigin: false },
      '/.well-known': { target: backend, changeOrigin: false },
      '/_theme': { target: backend, changeOrigin: false },
      '/_preview': { target: backend, changeOrigin: false },
      [pageSlug]: { target: backend, changeOrigin: false },
    },
  },
});
