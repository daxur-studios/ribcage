import { defineConfig } from 'vitest/config';

/** Keep CPU use bounded when several checkouts run tests at once. */
const MAX_WORKERS = 3;

export default defineConfig({
  cacheDir: 'artifacts/vitest-cache',
  test: { include: ['src/**/*.test.ts'], environment: 'node', pool: 'threads', maxWorkers: MAX_WORKERS },
});
