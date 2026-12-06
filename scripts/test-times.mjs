// Purpose: measure the whole test suite once and refresh the local test-times list.
// Value: one command to see which tests are slowest, Rust binaries and TypeScript files together.
// Usage: node scripts/test-times.mjs [--rust-only | --ts-only]
// Rust runs in release (debug takes over an hour); one progress line goes to stdout as each step
// starts, so the test queue's ticket shows where it is.
// Runs the steps one after another (never at the same time, so the times are not distorted), prints
// one summary line per step, and writes the full output to artifacts/test-times/*.log.
import { spawn } from 'node:child_process';
import { mkdirSync, createWriteStream, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordTimes } from './test-times-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const logDir = join(root, 'artifacts', 'test-times');
mkdirSync(logDir, { recursive: true });
const args = process.argv.slice(2);

const total = (args.includes('--ts-only') ? 0 : 1) + (args.includes('--rust-only') ? 0 : 1);
let started = 0;
function run(name, cmd, cmdArgs, cwd) {
  return new Promise((resolve) => {
    console.log(JSON.stringify({ type: 'progress', done: started++, total, unit: 'steps', message: `steps: ${name}` }));
    const log = join(logDir, `${name}.log`);
    const out = createWriteStream(log);
    const t0 = Date.now();
    console.log(`${name}: started (this can take many minutes; full output goes to ${log})`);
    const p = spawn(cmd, cmdArgs, { cwd, shell: true });
    p.stdout.pipe(out, { end: false });
    p.stderr.pipe(out, { end: false });
    p.on('close', (code) => {
      out.end();
      console.log(`${name}: exit ${code} in ${Math.round((Date.now() - t0) / 1000)} s (log: ${log})`);
      resolve({ code, log });
    });
  });
}

if (!args.includes('--ts-only')) {
  const r = await run('rust', 'cargo', ['test', '--release', '--no-fail-fast'], join(root, 'core'));
  // "Running tests\foo.rs" is followed (after the tests) by "test result: ... finished in 12.34s".
  const entries = {};
  let current = null;
  for (const line of readFileSync(r.log, 'utf8').split(/\r?\n/)) {
    const m = line.match(/Running (?:unittests )?(\S+)/);
    if (m) current = m[1].replaceAll('\\', '/');
    const f = line.match(/test result: .* finished in ([\d.]+)s/);
    if (f && current) entries[current] = (entries[current] ?? 0) + Number(f[1]);
  }
  recordTimes('rust', entries);
}
if (!args.includes('--rust-only')) {
  // `pnpm test` already carries the timing reporter, so it records the TypeScript times itself.
  await run('typescript', 'pnpm', ['test'], root);
}
console.log(`list: ${join(logDir, 'test-times.md')}`);
