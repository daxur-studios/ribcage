// Purpose: run the TypeScript tests in two passes: files side by side, then the timing files alone.
// Value: tests that assert a cost (mean ms, a ratio) are not moved by other files running beside them,
// and the reporters and concurrency are set in one place (Plan 027 phase 23.2).
// Usage: node scripts/run-ts-tests.mjs [file ...]   (RIBCAGE_TEST_CONCURRENCY overrides the default)
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Files whose assertions read a measured cost. Add a file here when a test compares wall time.
const BS = String.fromCharCode(92);
const TIMING = ['test/debris.test.ts', 'test/dust.test.ts', 'test/effects-all.test.ts', 'test/wheel-units.test.ts'];
const requested = process.argv.slice(2).map((f) => f.replaceAll(BS, '/'));
const all = requested.length
  ? requested
  : readdirSync(join(root, 'test'), { recursive: true }).map((f) => String(f).replaceAll(BS, '/')).filter((f) => f.endsWith('.test.ts')).map((f) => `test/${f}`).sort();
const concurrency = Number(process.env.RIBCAGE_TEST_CONCURRENCY) || Math.max(1, Math.floor(availableParallelism() * 0.75));
const reporters = [
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=./scripts/time-reporter.mjs', '--test-reporter-destination=stdout',
];
const passes = [
  { name: 'side by side', files: all.filter((f) => !TIMING.includes(f)), conc: concurrency },
  { name: 'timing, alone', files: all.filter((f) => TIMING.includes(f)), conc: 1 },
].filter((p) => p.files.length);
let failed = false;
passes.forEach((p, i) => {
  console.log(JSON.stringify({ type: 'progress', done: i, total: passes.length, unit: 'steps', message: `steps: ${p.name}` }));
  const r = spawnSync(process.execPath, ['--test', `--test-concurrency=${p.conc}`, ...reporters, ...p.files], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) failed = true;
});
process.exit(failed ? 1 : 0);
