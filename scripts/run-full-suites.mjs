// Run directly, once. Submit one group at a time against one isolated build.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runGroups, rustGroups, testFiles, typescriptGroups } from './suite-groups.mjs';
import { recordTimes } from './test-times-lib.mjs';

const root = join(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

// Compare local edits too, without requiring a clean tree.
function checkout() {
  const head = git('rev-parse', 'HEAD').trim();
  const changes = git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames');
  const hash = createHash('sha256').update(changes);
  for (const entry of changes.split('\0').filter(Boolean)) {
    const file = join(root, entry.slice(3));
    if (existsSync(file)) hash.update(createHash('sha256').update(readFileSync(file)).digest());
  }
  return head + '/' + hash.digest('hex');
}

function snapshot(work) {
  function copy(file, from = join(root, file)) {
    const dest = join(work, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(from, dest);
  }
  // Include uncommitted sources and fixtures. Leave other agents' dist, pkg and target alone.
  for (const file of git('ls-files', '-co', '--exclude-standard', '-z').split('\0')) {
    if (file && existsSync(join(root, file))) copy(file);
  }
  for (const file of ['artifacts/timing-m8/b3.rcrd', 'artifacts/scale/rows.jsonl']) {
    if (existsSync(join(root, file))) copy(file);
  }
  const tapes = resolve(root, process.env.RC_TAPE_DIR ?? 'artifacts/planet-r9');
  if (existsSync(tapes)) {
    for (const f of readdirSync(tapes)) if (f.endsWith('.rcrd')) copy('artifacts/planet-r9/' + f, join(tapes, f));
  }
  symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'junction');
}

function submit(dir, gitDir, group) {
  const log = openSync(join(dir, group.name + '.log'), 'w');
  try {
    // No paths, test names or filters from the checkout go through the Windows shell.
    if (!/^[a-z0-9_-]+$/.test(group.name)) throw Error('Invalid group name');
    const args = ['queue', 'run', group.exclusive ? '--exclusive' : '--parallel',
      ...(group.gpu ? ['--gpu'] : []), '--label', 'ribcage-full-' + group.name,
      '--', 'node', 'scripts/full-suite-group.mjs', group.name];
    const result = spawnSync('ae', args, {
      cwd: root, stdio: ['ignore', log, log], shell: process.platform === 'win32', windowsHide: true,
      env: { ...process.env, RIBCAGE_FULL_GROUP: JSON.stringify({ dir, group, gitDir, root }) },
    });
    if (result.error) throw result.error;
    return result.status ?? 130;
  } finally {
    closeSync(log);
  }
}

function run(dir, work, initial) {
  const gitDir = git('rev-parse', '--absolute-git-dir').trim();
  const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--offline', '--format-version', '1', '--no-deps'], { cwd: work }));
  const steps = [{ name: 'typescript-build' }, ...typescriptGroups(testFiles(work)), ...rustGroups(metadata)];
  const status = runGroups(steps, (group, done, total) => {
    const { name } = group;
    console.log(JSON.stringify({ type: 'progress', done, total, unit: 'steps', message: 'steps: ' + name }));
    const code = submit(dir, gitDir, group);
    const log = join(dir, name + '.log');
    console.log(name + ' exit ' + code + ' | ' + log);
    appendFileSync(join(dir, 'results.jsonl'), JSON.stringify({ ...group, code }) + '\n');
    return { code, output: () => readFileSync(log, 'utf8') };
  }, () => checkout() === initial);
  if (status !== 0 && status !== 1) return status;
  const times = join(work, 'artifacts', 'test-times', 'times.json');
  if (existsSync(times)) {
    const entries = Object.entries(JSON.parse(readFileSync(times, 'utf8')));
    recordTimes('ts', Object.fromEntries(entries.map(([key, value]) => [key.slice(4), value.seconds])));
  }
  return status;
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
  const work = join(dir, 'work');
  console.log('Checkout ' + initial + ' | logs ' + dir);
  snapshot(work);
  try {
    return run(dir, work, initial);
  } finally {
    // Unlink the dependency junction first. Retain reports and logs, discard only this run's build.
    unlinkSync(join(work, 'node_modules'));
    if (existsSync(join(work, 'artifacts'))) renameSync(join(work, 'artifacts'), join(dir, 'artifacts'));
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

process.exitCode = main();
