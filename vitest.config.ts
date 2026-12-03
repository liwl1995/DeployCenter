import { defineConfig } from 'vitest/config';
import fs from 'node:fs';
import { changelogPlugin } from './scripts/changelog.mjs';
export default defineConfig({
  define: { __PROTOTYPE__: 'true' },
  plugins: [
    changelogPlugin(),
    {
      name: 'shell-as-text',
      load(id) {
        if (id.endsWith('.sh'))
          return 'export default ' + JSON.stringify(fs.readFileSync(id, 'utf8'));
      },
    },
  ],
  test: {
    environment: 'jsdom',
    globals: false,
    fileParallelism: false,
    pool: 'forks',
    maxWorkers: 1,
    exclude: ['**/node_modules/**', '**/dist/**', '**/.test-data/**', 'smoke/**'],
  },
});
