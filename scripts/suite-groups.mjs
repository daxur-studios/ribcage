// The normal runner and the queued full run must agree about discovery and wall-time assertions.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export function testFiles(root) {
  return readdirSync(join(root, 'test'), { recursive: true })
    .filter(f => f.endsWith('.test.ts')).map(f => 'test/' + f.replaceAll('\\', '/')).sort();
}

const timed = new Set([
  'debris', 'debug-page', 'dust', 'effects-all', 'estimate', 'fx-rig', 'plane-browser',
  'surface-load', 'warp-page', 'water-balls', 'wheel-units',
].map(name => 'test/' + name + '.test.ts'));

export function isTimed(file) {
  return timed.has(file.replace(/^\.\//, ''));
}

function batches(items, size, make) {
  const groups = [];
  for (let i = 0; i < items.length; i += size) groups.push(make(items.slice(i, i + size), groups.length + 1));
  return groups;
}

export function typescriptGroups(files) {
  const browser = f => /browser|-(?:page|pages)\.test\.ts$|\/(?:site|craft-scenes)\.test\.ts$/.test(f);
  const functional = files.filter(f => !isTimed(f));
  const timing = files.filter(isTimed);
  const group = (name, files, workers, gpu = false, exclusive = false) =>
    ({ name: 'typescript-' + name, files, workers, gpu, exclusive });
  // A group is one turn. Limit the number of simultaneous test processes within that turn too.
  return [
    ...batches(functional.filter(f => !browser(f)), 16, (fs, n) => group('node-' + n, fs, 4)),
    ...batches(functional.filter(browser), 4, (fs, n) => group('browser-' + n, fs, 2, true)),
    ...batches(timing.filter(f => !browser(f)), 8, (fs, n) => group('timing-' + n, fs, 1, false, true)),
    ...timing.filter(browser).map(f => group(f.slice(5, -8), [f], 1, true, true)),
  ];
}

// Discover what Cargo actually builds for "test", including the library. A new kind of
// test target must get a deliberate routing decision instead of disappearing from a full pass.
export function rustGroups(metadata) {
  const [pkg] = metadata.packages;
  if (metadata.packages.length !== 1 || pkg.name !== 'beam-core') throw Error('Review workspace test targets');
  const names = [];
  const groups = [];
  const group = (name, args, exclusive = false) => ({ name: 'rust-' + name, args, exclusive });
  for (const target of pkg.targets) {
    if (!target.test) continue;
    if (target.kind.includes('test')) names.push(target.name);
    else if (target.kind.includes('rlib')) groups.push(group('lib', ['--lib']));
    else throw Error('Unclassified Rust test target: ' + target.name);
  }
  // Plain cargo test builds examples but doesn't run them.
  if (pkg.targets.some(t => t.kind.includes('example'))) groups.push(group('examples', ['--examples']));
  if (pkg.targets.some(t => t.doctest)) groups.push(group('docs', ['--doc']));
  const special = ['debug_view', 'world_save', 'flight_g6'];
  groups.push(...batches(names.filter(n => !special.includes(n)).sort(), 16,
    (ns, i) => group('integration-' + i, ns.flatMap(n => ['--test', n]))));
  for (const name of special) {
    if (names.includes(name)) groups.push(group(name, ['--test', name], name === 'debug_view'));
  }
  return groups;
}

// Each flight test already covers all thread counts and task orders for one recording.
// Discover the cases from the release harness so a newly added recording is also replayed.
export function flightGroups(list) {
  const names = [...list.matchAll(/^([^\s]+): test\r?$/gm)].map(m => m[1]);
  const count = list.match(/^(\d+) tests?, 0 benchmarks?\r?$/m);
  if (!names.length || new Set(names).size !== names.length || names.length !== Number(count?.[1])) {
    throw Error('Incomplete flight test inventory');
  }
  return names.map((name, i) => ({
    name: 'rust-flight-' + (i + 1), args: ['--test', 'flight_g6'], exact: name,
  }));
}

// Submission is synchronous. Only ask for the next slot once the previous group has returned.
export function runGroups(plan, submit, unchanged) {
  const steps = [...plan];
  let failed = false;
  let buildFailed = false;
  for (const [done, group] of steps.entries()) {
    if (buildFailed && group.files) continue;
    if (!unchanged()) throw Error('Checkout changed before ' + group.name + '. Do not record a pass.');
    const { code, output } = submit(group, done, steps.length);
    if (code === 3 || code >= 128 || code < 0) return code;
    if (code !== 0) {
      failed = true;
      if (group.name === 'typescript-build') buildFailed = true;
    } else if (group.name === 'rust-flight_g6') {
      steps.push(...flightGroups(output()));
    } else if (group.exact && !/^test result: ok\. 1 passed;/m.test(output())) {
      throw Error('Expected one successful replay for ' + group.exact);
    }
  }
  if (!unchanged()) throw Error('Checkout changed during the full run. Do not record a pass.');
  return failed ? 1 : 0;
}
