import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { flightGroups, isTimed, runGroups, rustGroups, testFiles, typescriptGroups } from './suite-groups.mjs';

const root = join(import.meta.dirname, '..');

test('each TypeScript file runs once, with timing tests isolated and browser groups bounded', () => {
  const files = testFiles(root);
  const groups = typescriptGroups(files);
  assert.deepEqual(groups.flatMap(g => g.files).sort(), files);
  assert.equal(new Set(groups.map(g => g.name)).size, groups.length);
  assert(groups.some(g => !g.exclusive && !g.gpu));
  assert(groups.some(g => !g.exclusive && g.gpu));
  for (const g of groups) {
    assert(g.workers <= (g.exclusive ? 1 : g.gpu ? 2 : 4));
    for (const file of g.files) {
      assert.equal(g.exclusive, isTimed('./' + file));
      if (/--headless|from ['"].*(browser-page|browser-lib|pages-scale-lib|parts-page-lib)/.test(readFileSync(join(root, file), 'utf8'))) {
        assert(g.gpu, file);
      }
    }
  }
  for (const name of ['debug-page', 'effects-all', 'estimate', 'surface-load', 'water-balls', 'fx-rig', 'plane-browser', 'warp-page']) {
    assert(groups.some(g => g.exclusive && g.files.includes('test/' + name + '.test.ts')), name);
  }
});

test('release plan covers Cargo integration targets once plus library, examples and doc tests', () => {
  const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--offline', '--format-version', '1', '--no-deps'], { cwd: root }));
  const groups = rustGroups(metadata);
  const targets = metadata.packages[0].targets.filter(t => t.test && t.kind.includes('test'));
  const args = groups.flatMap(g => g.args);
  assert.deepEqual(args.filter((_, i) => args[i - 1] === '--test').sort(), targets.map(t => t.name).sort());
  for (const flag of ['--examples', '--doc', '--lib']) assert(args.includes(flag));
  assert.deepEqual(groups.filter(g => g.exclusive).map(g => g.name), ['rust-debug_view']);
  metadata.packages[0].targets.push({ test: true, name: 'new', kind: ['bin'] });
  assert.throws(() => rustGroups(metadata), /Unclassified/);
});

const list = 'Running flight_g6.exe\r\none: test\r\ntwo: test\r\n\r\n2 tests, 0 benchmarks\r\n';
const unchanged = () => true;
const flight = [{ name: 'rust-flight_g6' }];
const plan = [{ name: 'typescript-build' }, { name: 'typescript-node-1', files: ['a'] },
  { name: 'typescript-timing-1', files: ['b'] }, { name: 'rust-lib' }];

test('a separate exact replay per listed recording, each must really run', () => {
  const seen = [];
  const code = runGroups(flight, g => {
    seen.push(g.exact);
    return { code: 0, output: () => g.exact ? 'test result: ok. 1 passed; 0 failed;' : list };
  }, unchanged);
  assert.equal(code, 0);
  assert.deepEqual(seen, [undefined, 'one', 'two']);
  assert.throws(() => runGroups(flight, g => ({ code: 0, output: () => g.exact ? '0 passed' : list }), unchanged), /one successful/);
  for (const bad of ['', list.replace('two', 'one'), list.replace('2 tests', '3 tests')]) {
    assert.throws(() => flightGroups(bad), /Incomplete/);
  }
});

test('ordinary failures remain failures, independent groups still run', () => {
  for (const failed of [0, 1, 3]) {
    const seen = [];
    assert.equal(runGroups(plan, g => {
      seen.push(g);
      return { code: g === plan[failed] ? 1 : 0 };
    }, unchanged), 1);
    assert.deepEqual(seen, failed === 0 ? [plan[0], plan[3]] : plan);
  }
});

test('timeout, cancellation and interruption stop all later submissions', () => {
  for (const code of [3, 130, 143, -1]) {
    let calls = 0;
    assert.equal(runGroups(plan, () => { calls++; return { code }; }, unchanged), code);
    assert.equal(calls, 1);
  }
});

test('a changed checkout blocks the next submission or the final pass', () => {
  for (const limit of [0, 1, plan.length]) {
    let calls = 0;
    assert.throws(() => runGroups(plan, () => { calls++; return { code: 0 }; }, () => calls < limit), /Checkout changed/);
    assert.equal(calls, limit);
  }
});

test('an outer ticket cannot accidentally start a full run', () => {
  const r = spawnSync(process.execPath, ['scripts/run-full-suites.mjs'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, AE_QUEUE_TICKET: 'outer' },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Already queued/);
});
