import { defineConfig } from 'vitest/config';

/** Keep normal test output alongside optional local case timings. */
const TIMING_REPORTER = process.env['VITEST_TIMING_REPORTER'];

export default defineConfig({
  test: {
    ...(TIMING_REPORTER ? { reporters: ['default', TIMING_REPORTER] } : {}),
  },
});
