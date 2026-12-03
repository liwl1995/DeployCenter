import { defineConfig } from 'vite';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { changelogPlugin } from './scripts/changelog.mjs';
export default defineConfig({
  base: './',
  resolve: { alias: [{ find: /^\.\/demo$/, replacement: path.resolve('src/production-data.ts') }] },
  plugins: [react(), changelogPlugin()],
  define: { __PROTOTYPE__: 'false' },
  build: {
    target: 'chrome140', outDir: 'dist',
    rollupOptions: { input: [path.resolve('index.html'), path.resolve('src/tray/index.html')] },
  },
  server: { host: '127.0.0.1', strictPort: true },
});
