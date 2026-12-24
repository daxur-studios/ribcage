// Purpose: what a solid fuselage saves (plan 031, phase 31.7): the reference plane all lattice against
// the one with a solid fuselage, nose, tail and engine and live wings, in trimmed flight, with the
// collision surface off and on.
// Value: the numbers in ER 031; run it alone on the machine.
// Usage: node scripts/mixed-plane-cost.mjs   (about a minute; needs the release WebAssembly build)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { preparePlaneFlight, trimFromDegrees, LIVE_TRIM_DEGREES, SOLID_TRIM_DEGREES } = await src('plane-flight.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const kinds = [['lattice', 'plane', LIVE_TRIM_DEGREES], ['solid core', 'plane-solid', SOLID_TRIM_DEGREES]];
const STEPS = 600;
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
for (const collide of [false, true]) {
  const rounds = kinds.map(() => []);
  let substeps = 0;
  // In turns, so a slow moment falls on both.
  for (let round = 0; round < 7; round++) {
    for (const [k, [, file, trim]] of kinds.entries()) {
      const flight = preparePlaneFlight(readFileSync(join(root, 'test', 'fixtures', `${file}.craft.json`), 'utf8'), { trim: trimFromDegrees(trim), collide, selfCollide: collide });
      const w = new World(core);
      w.apply(flight.setup);
      for (let s = 0; s < 60; s++) w.step();
      const t = performance.now();
      for (let s = 0; s < STEPS; s++) substeps = Math.max(substeps, w.step());
      rounds[k].push((performance.now() - t) / STEPS);
      w.free();
    }
  }
  const [lattice, solid] = rounds.map(median);
  console.log(`collision ${collide ? 'on' : 'off'}: lattice ${lattice.toFixed(3)} ms/step, solid core ${solid.toFixed(3)} ms/step, ${(100 * (1 - solid / lattice)).toFixed(0)}% less; ${substeps} substeps`);
}
