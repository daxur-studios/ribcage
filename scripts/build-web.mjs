// Purpose: build the browser page into dist/ with no bundler: compile src/ and web/ with plain
// tsc (relative `.ts` imports are rewritten to `.js`), then copy the page and the wasm next to it.
// Value: the editor runs from static files, so any file server works and nothing is generated
// that a person must keep in step.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const wasm = join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm');

if (!existsSync(wasm)) {
  console.error('beam_core.wasm is missing: run `pnpm build:wasm` first.');
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.web.json')], { stdio: 'inherit' });

mkdirSync(join(dist, 'web'), { recursive: true });
// Plan 034 reuses the release core's maths and wing law in a separate demo module.
execFileSync('rustc', ['--edition=2021', '--crate-type=cdylib', '-O', '-C', 'strip=symbols', '--target', 'wasm32-unknown-unknown',
  '--extern', 'beam_core=' + join(dirname(wasm), 'libbeam_core.rlib'),
  join(root, 'core', 'experiments', 'wind.rs'), '-o', join(dist, 'web', 'wind.wasm')], { stdio: 'inherit' });
copyFileSync(join(root, 'web', 'wind.html'), join(dist, 'web', 'wind.html'));
copyFileSync(join(root, 'web', 'curved-air.html'), join(dist, 'web', 'curved-air.html'));
copyFileSync(join(root, 'web', 'giant.html'), join(dist, 'web', 'giant.html'));
copyFileSync(join(root, 'web', 'soar.html'), join(dist, 'web', 'soar.html'));
copyFileSync(join(root, 'web', 'parafoil.html'), join(dist, 'web', 'parafoil.html'));
copyFileSync(join(root, 'web', 'helicopters.html'), join(dist, 'web', 'helicopters.html'));
copyFileSync(join(root, 'web', 'harbour.html'), join(dist, 'web', 'harbour.html'));
copyFileSync(join(root, 'web', 'sky-base.html'), join(dist, 'web', 'sky-base.html'));
copyFileSync(join(root, 'web', 'balloon-crash.html'), join(dist, 'web', 'balloon-crash.html'));
copyFileSync(join(root, 'web', 'wash.html'), join(dist, 'web', 'wash.html'));
copyFileSync(join(root, 'web', 'landing-wash.html'), join(dist, 'web', 'landing-wash.html'));
copyFileSync(join(root, 'web', 'plume-deflector.html'), join(dist, 'web', 'plume-deflector.html'));
copyFileSync(join(root, 'web', 'plume-duct.html'), join(dist, 'web', 'plume-duct.html'));
copyFileSync(join(root, 'web', 'plume-crossing.html'), join(dist, 'web', 'plume-crossing.html'));
copyFileSync(join(root, 'web', 'air-budget.html'), join(dist, 'web', 'air-budget.html'));
// ER 033 runs independently of the shipped beam-core ABI.
execFileSync('rustc', ['--edition=2021', '--crate-type=cdylib', '-O', '-C', 'strip=symbols', '--target', 'wasm32-unknown-unknown',
  join(root, 'core', 'experiments', 'valley.rs'), '-o', join(dist, 'web', 'valley.wasm')], { stdio: 'inherit' });
copyFileSync(join(root, 'web', 'valley.html'), join(dist, 'web', 'valley.html'));
copyFileSync(join(root, 'web', 'index.html'), join(dist, 'web', 'index.html'));
copyFileSync(join(root, 'web', 'terrain.html'), join(dist, 'web', 'terrain.html'));
copyFileSync(join(root, 'web', 'terrain-drive.html'), join(dist, 'web', 'terrain-drive.html'));
copyFileSync(join(root, 'web', 'masonry.html'), join(dist, 'web', 'masonry.html'));
copyFileSync(join(root, 'web', 'fracture.html'), join(dist, 'web', 'fracture.html'));
copyFileSync(join(root, 'web', 'impacts.html'), join(dist, 'web', 'impacts.html'));
copyFileSync(join(root, 'web', 'station.html'), join(dist, 'web', 'station.html'));
copyFileSync(join(root, 'web', 'colony.html'), join(dist, 'web', 'colony.html'));
copyFileSync(join(root, 'web', 'spill.html'), join(dist, 'web', 'spill.html'));
copyFileSync(join(root, 'web', 'cargo.html'), join(dist, 'web', 'cargo.html'));
copyFileSync(join(root, 'web', 'tower.html'), join(dist, 'web', 'tower.html'));
copyFileSync(join(root, 'web', 'city.html'), join(dist, 'web', 'city.html'));
copyFileSync(join(root, 'web', 'liner.html'), join(dist, 'web', 'liner.html'));
copyFileSync(join(root, 'web', 'cloud-base.html'), join(dist, 'web', 'cloud-base.html'));
copyFileSync(join(root, 'web', 'megabridge.html'), join(dist, 'web', 'megabridge.html'));
copyFileSync(join(root, 'web', 'megadome.html'), join(dist, 'web', 'megadome.html'));
copyFileSync(join(root, 'web', 'arcology.html'), join(dist, 'web', 'arcology.html'));
copyFileSync(join(root, 'web', 'walker.html'), join(dist, 'web', 'walker.html'));
copyFileSync(join(root, 'web', 'spin.html'), join(dist, 'web', 'spin.html'));
copyFileSync(join(root, 'web', 'driver.html'), join(dist, 'web', 'driver.html'));
copyFileSync(join(root, 'web', 'decompression.html'), join(dist, 'web', 'decompression.html'));
copyFileSync(join(root, 'web', 'tanks.html'), join(dist, 'web', 'tanks.html'));
copyFileSync(join(root, 'web', 'max-q.html'), join(dist, 'web', 'max-q.html'));
copyFileSync(join(root, 'web', 'fuel-pickup.html'), join(dist, 'web', 'fuel-pickup.html'));
copyFileSync(join(root, 'web', 'rocket-settling.html'), join(dist, 'web', 'rocket-settling.html'));
copyFileSync(join(root, 'web', 'rocket-slosh.html'), join(dist, 'web', 'rocket-slosh.html'));
// The Rubble field page (plan 038, phase 38.5).
copyFileSync(join(root, 'web', 'rubble.html'), join(dist, 'web', 'rubble.html'));
// The Agent Benchmark visual demo page (plan 042).
copyFileSync(join(root, 'web', 'agent-bench.html'), join(dist, 'web', 'agent-bench.html'));
if (existsSync(join(root, 'web', 'agent-bench-data.json'))) copyFileSync(join(root, 'web', 'agent-bench-data.json'), join(dist, 'web', 'agent-bench-data.json'));
// The home page, where `/` lands (plan 011, phase 11.3).
copyFileSync(join(root, 'web', 'home.html'), join(dist, 'web', 'home.html'));
// The shared stylesheet (web/nav.ts is compiled with the other web/*.ts) for every page (plan 011, phase 11.1).
copyFileSync(join(root, 'web', 'site.css'), join(dist, 'web', 'site.css'));
// The site icon: one PNG, linked as the favicon on every page and shown on the home page.
copyFileSync(join(root, 'web', 'logo.png'), join(dist, 'web', 'logo.png'));
// The site root: a file server that gives `/` an index (the local-apps gateway does) lands on the home page.
// The absolute icon href is what the local-apps host reads from this index to give the app its icon.
writeFileSync(join(dist, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="icon" type="image/png" href="/web/logo.png"><meta http-equiv="refresh" content="0; url=web/home.html"><a href="web/home.html">ribcage</a>\n');
copyFileSync(wasm, join(dist, 'web', 'beam_core.wasm'));

// Three.js, copied from node_modules (pinned to one exact version in package.json) so the page
// loads it through an import map and needs no bundler. Only the files the page uses.
const three = join(root, 'node_modules', 'three');
const vendor = join(dist, 'web', 'vendor');
const vendored = [
  ['build/three.core.js', 'three.core.js'],
  ['build/three.webgpu.js', 'three.webgpu.js'],
  ['build/three.tsl.js', 'three.tsl.js'],
  ['examples/jsm/controls/OrbitControls.js', 'addons/controls/OrbitControls.js'],
  ['examples/jsm/geometries/ConvexGeometry.js', 'addons/geometries/ConvexGeometry.js'],
  ['examples/jsm/math/ConvexHull.js', 'addons/math/ConvexHull.js'],
  ['LICENSE', 'LICENSE-three.txt'],
];
for (const [from, to] of vendored) {
  const target = join(vendor, to);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(three, from), target);
}
// The sample the "Replay sample" button plays: the same file the tests replay.
// The craft page's hopper and its sample flight (the committed hard landing).
copyFileSync(join(root, 'web', 'craft.html'), join(dist, 'web', 'craft.html'));
copyFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), join(dist, 'web', 'hopper.craft.json'));
copyFileSync(join(root, 'test', 'fixtures', 'tall-rocket.craft.json'), join(dist, 'web', 'tall-rocket.craft.json'));
copyFileSync(join(root, 'test', 'fixtures', 'plane.craft.json'), join(dist, 'web', 'plane.craft.json'));
copyFileSync(join(root, 'test', 'fixtures', 'grid-fin-rocket.craft.json'), join(dist, 'web', 'grid-fin-rocket.craft.json'));
// The Flight scenes replay these recordings (plan 017, 17.5): the runway flight, the two crash landings and the wing fold.
for (const f of ['flight.rcrd', 'plane-belly-landing.rcrd', 'plane-hard-landing.rcrd', 'self-wing.rcrd']) copyFileSync(join(root, 'test', 'fixtures', f), join(dist, 'web', f));
copyFileSync(join(root, 'test', 'fixtures', 'raft.craft.json'), join(dist, 'web', 'raft.craft.json'));
copyFileSync(join(root, 'test', 'fixtures', 'hard-landing.rcrd'), join(dist, 'web', 'hard-landing.rcrd'));
copyFileSync(join(root, 'test', 'fixtures', 'weak-bridge.rcrd'), join(dist, 'web', 'weak-bridge.rcrd'));
copyFileSync(join(root, 'test', 'fixtures', 'tower-collapse.rcrd'), join(dist, 'web', 'tower-collapse.rcrd'));
// The Events page (plan 024, phase 24.6) and the crash recordings it replays (weak-bridge and raft-breach are copied above).
copyFileSync(join(root, 'web', 'events.html'), join(dist, 'web', 'events.html'));
copyFileSync(join(root, 'test', 'fixtures', 'catch-ram-crush.rcrd'), join(dist, 'web', 'catch-ram-crush.rcrd'));
// The packed package, when built, so the Events page can load the library from it (`?pkg=1`). `pnpm build:package`
// copies it again when it is built after the web (the `test` script builds the web first).
if (existsSync(join(root, 'pkg', 'index.js'))) cpSync(join(root, 'pkg'), join(dist, 'pkg'), { recursive: true });
// The Characters page (plan 028).
copyFileSync(join(root, 'web', 'characters.html'), join(dist, 'web', 'characters.html'));
// The Explosions page (plan 022, phase 22.6).
copyFileSync(join(root, 'web', 'explosions.html'), join(dist, 'web', 'explosions.html'));
// The Solids page (plan 031) and the plane with a solid fuselage.
copyFileSync(join(root, 'web', 'solids.html'), join(dist, 'web', 'solids.html'));
copyFileSync(join(root, 'test', 'fixtures', 'plane-solid.craft.json'), join(dist, 'web', 'plane-solid.craft.json'));
// The Heat page (plan 035).
copyFileSync(join(root, 'web', 'heat.html'), join(dist, 'web', 'heat.html'));
// The thread check page (plan 008, phase 8.11) and the fixtures its scenes are built from; the
// workers it starts are compiled with src/ (dist/src/sim-worker.js, dist/src/pool-worker.js).
copyFileSync(join(root, 'web', 'threads.html'), join(dist, 'web', 'threads.html'));
// The visual layer's headless frame-cost page (plan 009, phase 9.0).
copyFileSync(join(root, 'web', 'effects.html'), join(dist, 'web', 'effects.html'));
// The mesh separation scenes (plan 010, phase 10.5): the bar and slab scenes on the page's own drawing path.
copyFileSync(join(root, 'web', 'separation.html'), join(dist, 'web', 'separation.html'));
// The local scaling-curves page (plan 015, phase 15.10). The sweep's rows are copied beside it
// when this machine has measured them; they stay local (artifacts/ and dist/ are not committed).
copyFileSync(join(root, 'web', 'scaling.html'), join(dist, 'web', 'scaling.html'));
const rows = join(root, 'artifacts', 'scale', 'rows.jsonl');
if (existsSync(rows)) copyFileSync(rows, join(dist, 'web', 'scale-rows.jsonl'));

// The tiny planet page (plan 020, phase 20.8): the page and the small tapes it plays (test/fixtures, made by
// scripts/slim-planet-tapes.ts). The rover lap's tape is too big to commit; it is gzipped here when this machine has recorded it.
copyFileSync(join(root, 'web', 'planet.html'), join(dist, 'web', 'planet.html'));
// The Parts page (plan 018): part contracts, the custom part and the consumer recipe.
copyFileSync(join(root, 'web', 'parts.html'), join(dist, 'web', 'parts.html'));
// The debug view page (plan 026, phase 26.4): the scenes are committed recordings (the raft's is copied here); the sixteen-craft
// scene of the timing study is copied beside them when this machine has it, and the page offers it only then.
copyFileSync(join(root, 'web', 'debug.html'), join(dist, 'web', 'debug.html'));
copyFileSync(join(root, 'test', 'fixtures', 'raft-breach.rcrd'), join(dist, 'web', 'raft-breach.rcrd'));
const b3 = join(root, 'artifacts', 'timing-m8', 'b3.rcrd');
if (existsSync(b3)) copyFileSync(b3, join(dist, 'web', 'debug-b3.rcrd'));
for (const f of ['parked', 'raft', 'hop-vacuum', 'hop-air', 'coast-land', 'coast-hit']) copyFileSync(join(root, 'test', 'fixtures', `planet-${f}.rcrd.gz`), join(dist, 'web', `planet-${f}.rcrd.gz`));
const lap = join(root, 'artifacts', 'planet-r9', 'drive-lap-250.rcrd');
if (existsSync(lap)) writeFileSync(join(dist, 'web', 'planet-lap.rcrd.gz'), gzipSync(readFileSync(lap), { level: 9 }));

// The self-collision check page (plan 016, phase 16.7): L3 in the browser, from the committed craft files.
copyFileSync(join(root, 'web', 'selfcheck.html'), join(dist, 'web', 'selfcheck.html'));
for (const f of ['plane-thin', 'rover']) copyFileSync(join(root, 'test', 'fixtures', `${f}.craft.json`), join(dist, 'web', `${f}.craft.json`));

// The explainer shorts (docs/research/demo-and-media-plan.md): self-contained pages, recorded by
// scripts/explainers/*.demo.mjs. No build step of their own; they are plain HTML plus canvas.
mkdirSync(join(dist, 'web', 'explainers'), { recursive: true });
for (const f of ['threads.html', 'probe.html', 'catch.html', 'catch-ram.html', 'blast.html', 'heat.html', 'fire.html']) copyFileSync(join(root, 'web', 'explainers', f), join(dist, 'web', 'explainers', f));
for (const f of ['hard-landing-rigid.rcrd', 'collide-hopper.rcrd', 'collide-head-on.rcrd']) copyFileSync(join(root, 'test', 'fixtures', f), join(dist, 'web', f));
console.log('built dist/web (open /web/index.html or /web/terrain.html from a server: pnpm serve)');
