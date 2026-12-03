// Purpose: a node:test reporter that records how long each test file took, next to the normal output.
// Value: makes `pnpm test` keep the local test-times list current with no extra step.
// Usage: node --test --test-reporter=./scripts/time-reporter.mjs --test-reporter-destination=stdout ...
import { relative } from 'node:path';
import { recordTimes } from './test-times-lib.mjs';

export default async function* timeReporter(source) {
  const files = {};
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const d = event.data;
    if (!d.file) continue;
    const file = relative(process.cwd(), d.file).replaceAll('\\', '/');
    const seconds = (d.details?.duration_ms ?? 0) / 1000;
    // The file itself is reported as a test named after its path; its tests are what we add up.
    if (d.nesting === 0 && !/\.test\.ts$/.test(String(d.name))) files[file] = (files[file] ?? 0) + seconds;
    // Keep individual tests that take 5 s or more, so a slow case inside a file shows up by name.
    if (seconds >= 5 && !/\.test\.ts$/.test(String(d.name))) files[`${file} > ${d.name}`] = seconds;
  }
  if (Object.keys(files).length) recordTimes('ts', files);
}
