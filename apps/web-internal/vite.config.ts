import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const contracts = fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url));

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: { alias: { '@haemos/contracts': contracts } },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Proxied in development so the browser sees one origin and cookies
      // behave as they will in production behind the reverse proxy.
      '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false },
    },
  },
  build: { outDir: 'dist', sourcemap: true, target: 'es2022' },
});
