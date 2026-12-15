// Child of run-full-suites. Keep the queue command stable while each run uses a fresh build.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const { dir, group, gitDir, root } = JSON.parse(process.env.RIBCAGE_FULL_GROUP);
if (group.name !== process.argv[2]) throw Error('Wrong group for this run');
const cwd = join(dir, 'work');
const env = { ...process.env, CARGO_BUILD_JOBS: '2', CARGO_TARGET_DIR: join(cwd, 'target') };
delete env.RIBCAGE_FULL_GROUP;
delete env.RC_TAPE_DIR; // The runner copied replay inputs. Never regenerate external tapes in a full run.

function run(cmd, args) {
  const r = spawnSync(cmd, args, {
    cwd, env, stdio: 'inherit', windowsHide: true,
    // Only fixed build script names need the Windows package-manager shim.
    shell: process.platform === 'win32' && cmd === 'pnpm',
  });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 130);
}

function progress(message, done, total) {
  console.log(JSON.stringify({ type: 'progress', done, total, unit: 'steps', message: 'steps: ' + message }));
}
if (group.name === 'typescript-build') {
  progress('web build', 0, 2);
  run('pnpm', ['build:web']);
  progress('package build', 1, 2);
  run('pnpm', ['build:package']);
} else if (group.files) {
  // site.test.ts checks tracked hash tests against a historical revision in the original checkout.
  Object.assign(env, { GIT_DIR: gitDir, GIT_WORK_TREE: root, GIT_OPTIONAL_LOCKS: '0',
    RIBCAGE_TEST_CONCURRENCY: String(group.workers) });
  run(process.execPath, ['scripts/run-ts-tests.mjs', ...group.files]);
} else if (group.name === 'rust-examples') {
  progress('compile examples', 0, 1);
  run('cargo', ['build', '--release', '--examples']);
} else {
  // Cap harness concurrency, preserving the engine thread configurations inside each test.
  const harness = group.name === 'rust-flight_g6' ? ['--list'] : ['--test-threads=1'];
  if (group.exact) harness.push('--exact', group.exact);
  run('cargo', ['test', '--release', '--no-fail-fast', ...group.args, '--', ...harness]);
}
