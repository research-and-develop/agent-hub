import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Points HOME / USERPROFILE / LOCALAPPDATA at a temp folder: the hub file is machine-wide.
    setupFiles: ['vitest.setup.ts'],
    // Each test opens its own in-memory or temp-dir SQLite file, so files are
    // isolated and can run in parallel threads.
    pool: 'threads',
  },
});
