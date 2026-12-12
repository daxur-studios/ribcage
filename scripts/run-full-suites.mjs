// Run directly, once. Each suite takes the machine alone, with a queue handoff between them.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const steps = [
  ['typescript', 'pnpm', 'test'],
  ['rust', 'cargo', 'test', '--release'],
];

// An agent may be testing local edits. Compare their content too, without requiring a clean tree.
function checkout() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const head = git('rev-parse', 'HEAD').trim();
  const changes = git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames');
  const hash = createHash('sha256').update(changes);
  for (const entry of changes.split('\0').filter(Boolean)) {
    const file = join(root, entry.slice(3));
    if (existsSync(file)) hash.update(createHash('sha256').update(readFileSync(file)).digest());
  }
  return head + '/' + hash.digest('hex');
}

function main() {
  if (process.env.AE_QUEUE_TICKET) {
    console.error('Already queued. Run node scripts/run-full-suites.mjs directly to avoid waiting on yourself.');
    return 1;
  }
  const initial = checkout();
  const base = join(root, 'artifacts', 'full-suites');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'run-'));
  console.log('Checkout ' + initial + ' | logs ' + dir);
  let failed = false;
  for (const [done, [name, ...command]] of steps.entries()) {
    console.log(JSON.stringify({ type: 'progress', done, total: steps.length, unit: 'steps', message: 'steps: ' + name }));
    const log = openSync(join(dir, name + '.log'), 'w');
    let result;
    try {
      // Keep the suite directly under the queue so it sees test progress before writing the log.
      // Only fixed arguments reach the Windows shell, which resolves the ae.cmd shim.
      const args = ['queue', 'run', '--exclusive', '--label', 'ribcage-full-' + name, '--', ...command];
      result = spawnSync('ae', args, {
        cwd: root, stdio: ['ignore', log, log], shell: process.platform === 'win32', windowsHide: true,
      });
    } finally {
      closeSync(log);
    }
    if (result.error) throw result.error;
    const code = result.status;
    console.log(name + ' exit ' + (code ?? result.signal) + ' | ' + join(dir, name + '.log'));
    // Collect both suite results on test failure, but stop after a queue timeout or interruption.
    if (code === null || code === 3 || code >= 128 || code < 0) return code ?? 1;
    if (code !== 0) failed = true;
    if (checkout() !== initial) {
      console.error('Checkout changed during the full run. Do not record a pass.');
      return 1;
    }
  }
  return failed ? 1 : 0;
}

process.exitCode = main();
