// Purpose: ms/step of a craft with driven joints (compact-leg hopper) with self-collision off/on/forced,
// in the air (gear stroke) and standing on the ground (legs loaded). Plan 016 cost bug.
// Usage: node scripts/self-gear-cost.mjs   (needs the release WebAssembly build)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (n) => import(pathToFileURL(join(root, 'src', n)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch, SELF_FORCED, SELF_ON } = await src('commands.ts');
const { prepareFlight } = await src('flight.ts');
const { legMech, compactHopperText, HOPPER_LOCK_BREAK } = await src('mech-scenes.ts');
const { compileCollide, compilePartTags } = await src('parts/assemble.ts');
const { loadCraft, saveCraft } = await src('parts/craft-file.ts');
const { flatTerrain } = await src('terrain.ts');
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const HOPPER = readFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), 'utf8');
const STEPS = 600;
for (const where of ['air', 'ground']) {
  for (const mode of ['off', 'on', 'forced']) {
    const text = compactHopperText(HOPPER);
    const y = where === 'air' ? 2000 : 0;
    const file = { ...loadCraft(text).file, place: { x: 0, y, z: 0, yaw: 0, pitch: 0 } };
    const flight = prepareFlight(saveCraft(file), flatTerrain(9, 9, -100, -100, 25), { rigid: true, segments: true });
    const craft = flight.loaded.craft;
    const setup = flight.setup;
    setup.setSleeping(false);
    if (mode !== 'off') {
      compileCollide(setup, craft);
      compilePartTags(setup, craft);
      setup.setSelfCollide(mode === 'forced' ? SELF_FORCED : SELF_ON);
    }
    const world = new World(core);
    world.apply(setup);
    const { mech, script } = legMech(craft, HOPPER_LOCK_BREAK);
    const times = [];
    let pairs = 0, activeSteps = 0, active = 0;
    for (let s = 0; s < STEPS; s++) {
      const b = new CommandBatch();
      script(b, s);
      if (where === 'air' && s === 60) mech.press(b, 'retract', s);
      if (where === 'air' && s === 300) mech.press(b, 'deploy', s);
      world.apply(b);
      const t = performance.now();
      world.step();
      times.push(performance.now() - t);
      const st = world.selfStats();
      pairs = Math.max(pairs, st.pairs);
      if (st.active > 0) activeSteps++;
      active = Math.max(active, st.active);
    }
    const sorted = [...times].sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(`${where.padEnd(6)} ${mode.padEnd(7)} nodes ${craft.nodes.length} mean ${mean.toFixed(3)} ms median ${sorted[STEPS >> 1].toFixed(3)} max ${sorted[STEPS - 1].toFixed(3)} | steps with active ${activeSteps}/${STEPS}, max active nodes ${active}, max pairs ${pairs}`);
    world.free();
  }
}
