// Purpose: write the two scenes of plan 013's phase 13.2 as setup command bytes: the awake craft
// stack (a truss and five tanks on rock, sleeping off, test/stability-support.ts
// `stackScene(core, { sleeping: false })`) to test/fixtures/stack-awake.cmds, and the owner's pinned
// wing (span 5 m, aluminium, spar 3e-5 m², 600 kg, 5 bays, fuselage pinned, generator damping,
// `wingScene(core, { material: 'aluminium', sparArea: OWNER_SPAR }, true)`) to
// test/fixtures/wing-owner-pinned.cmds.
// Value: the energy ledger of phase 13.2 (core/tests/ledger.rs) runs the same scenes natively, where
// every velocity, rest length and contact is readable and the substep count can be fixed.
// Usage: node scripts/stack-fixture.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(join(root, ...p.split('/'))).href);
const { STACK_CRAFT, OWNER_SPAR, wingScene, loadCore } = await imp('test/stability-support.ts');
const { prepareDrop } = await imp('src/landing.ts');
const { World } = await imp('src/world.ts');

function write(name, bytes, what) {
  const out = join(root, 'test', 'fixtures', name);
  writeFileSync(out, bytes);
  console.log(`wrote ${bytes.byteLength} bytes (${bytes.byteLength / 64} records, ${what}) to test/fixtures/${name}`);
}

const flight = prepareDrop(STACK_CRAFT, { name: 'pad', x: 0, z: 0, yaw: 0 }, 0, undefined, { sleeping: false });
write('stack-awake.cmds', flight.setup.bytes.slice(), `${flight.loaded.craft.nodes.length} nodes, ${flight.loaded.craft.beams.length} beams`);

// `wingScene` builds its world from one batch; the bytes are taken as it is applied.
const core = await loadCore();
const apply = World.prototype.apply;
let wing = null;
World.prototype.apply = function (batch) {
  wing ??= batch.bytes.slice();
  return apply.call(this, batch);
};
const scene = wingScene(core, { material: 'aluminium', sparArea: OWNER_SPAR }, true);
World.prototype.apply = apply;
scene.world.free();
write('wing-owner-pinned.cmds', wing, `${scene.craft.nodes.length} nodes, ${scene.pinned.length} pinned`);
