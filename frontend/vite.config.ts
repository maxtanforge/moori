import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';

export default defineConfig(({ command }) => ({
  plugins: [solid()],
  base: command === 'build' ? '/console-assets/' : '/',
  build: {
    outDir: '../internal/control/web/dist/bundle',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': { target: 'http://localhost:8080', ws: true },
      '/moori-declare.sh': 'http://localhost:8080',
      '/favicon.ico': 'http://localhost:8080',
    },
  },
}));
