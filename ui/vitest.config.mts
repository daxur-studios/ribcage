import { defineConfig } from 'vitest/config';

/** Keep normal test output alongside optional local case timings. */
const TIMING_REPORTER = process.env['VITEST_TIMING_REPORTER'];

/** Keep CPU use bounded when several checkouts run tests at once. */
const MAX_WORKERS = 3;

export default defineConfig({
  cacheDir: 'artifacts/vitest-cache',
  test: {
    ...(TIMING_REPORTER ? { reporters: ['default', TIMING_REPORTER] } : {}),
    include: ['src/**/*.test.ts'],
    environment: 'node',
    pool: 'threads',
    maxWorkers: MAX_WORKERS,
  },
});
