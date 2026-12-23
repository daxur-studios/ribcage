// Purpose: run the TypeScript tests in two passes: files side by side, then the timing files alone.
// Value: tests that assert a cost (mean ms, a ratio) are not moved by other files running beside them,
// and the reporters and concurrency are set in one place (Plan 027 phase 23.2).
// Usage: node scripts/run-ts-tests.mjs [file ...]   (RIBCAGE_TEST_CONCURRENCY overrides the default;
//        unscoped full runs require RIBCAGE_ALLOW_FULL_TS=1 so custom scripts use run-full-suites.mjs instead)
import { spawnSync } from 'node:child_process';
import { isTimed, testFiles } from './suite-groups.mjs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const requested = process.argv.slice(2).map(f => f.replaceAll('\\', '/'));
if (!requested.length && process.env.RIBCAGE_ALLOW_FULL_TS !== '1') {
  console.error(
    'Refusing an unscoped full TypeScript test run (takes ~30m and fails timing checks in --parallel).\n' +
    '  - For a full run: start `node scripts/run-full-suites.mjs` directly (splits parallel functional + exclusive timing).\n' +
    '  - For a phase/targeted check: pass explicit test files, e.g. `node scripts/run-ts-tests.mjs test/foo.test.ts`.\n' +
    '  - To force an all-in-one run (exclusive queue slot only): set RIBCAGE_ALLOW_FULL_TS=1.'
  );
  process.exit(2);
}
const all = requested.length ? requested : testFiles(root);
const timedRequested = requested.filter(isTimed);
if (timedRequested.length && process.env.AE_QUEUE_TICKET && !process.env.RIBCAGE_TEST_CONCURRENCY) {
  console.error(
    `[run-ts-tests] Warning: ${timedRequested.length} timing test(s) requested inside a queued job ` +
    `(${timedRequested.join(', ')}). Wall-clock checks can fail under --parallel; run them with --exclusive ` +
    `or via node scripts/run-full-suites.mjs.`
  );
}
const concurrency = Number(process.env.RIBCAGE_TEST_CONCURRENCY) || Math.max(1, Math.floor(availableParallelism() * 0.75));
const reporters = [
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=./scripts/time-reporter.mjs', '--test-reporter-destination=stdout',
];
const passes = [
  { name: 'side by side', files: all.filter(f => !isTimed(f)), conc: concurrency },
  { name: 'timing, alone', files: all.filter(isTimed), conc: 1 },
].filter((p) => p.files.length);
let failed = false;
passes.forEach((p, i) => {
  console.log(JSON.stringify({ type: 'progress', done: i, total: passes.length, unit: 'steps', message: `steps: ${p.name}` }));
  const r = spawnSync(process.execPath, ['--test', `--test-concurrency=${p.conc}`, ...reporters, ...p.files], { cwd: root, stdio: 'inherit' });
  if (r.error) throw r.error;
  if (r.status === null || r.status === 3 || r.status < 0 || r.status >= 128) process.exit(r.status ?? 130);
  if (r.status !== 0) failed = true;
});
process.exit(failed ? 1 : 0);
