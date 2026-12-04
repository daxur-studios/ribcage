// Purpose: time the reference plane's scripted circuit with self-collision off, on and forced (plan 016 cost bug).
// Usage: node scripts/self-plane-cost.mjs [craft-fixture]   (needs the release WebAssembly build)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch, SELF_FORCED } = await src('commands.ts');
const { preparePlaneFlight, CircuitPilot, CIRCUIT } = await src('plane-flight.ts');
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const text = readFileSync(join(root, 'test', 'fixtures', (process.argv[2] ?? 'plane') + '.craft.json'), 'utf8');
const STEPS = 1500;
for (const mode of ['plain', 'collide-off', 'on', 'forced', 'cut-off', 'cut-on']) {
  const flight = preparePlaneFlight(text, mode === 'plain' ? {} : { collide: true, selfCollide: !['collide-off', 'cut-off'].includes(mode) });
  const craft = flight.craft;
  const owner = (n) => craft.tree.find((t) => t.nodeOf.includes(n)).id;
  const root = [];
  for (const [i, b] of craft.beams.entries()) {
    const x = owner(b.a), y = owner(b.b);
    if ((x === 'wingR' && y === 'fuselage') || (x === 'fuselage' && y === 'wingR')) root.push(i);
  }
  if (mode === 'forced') flight.setup.setSelfCollide(SELF_FORCED);
  const world = new World(core);
  world.apply(flight.setup);
  const pilot = new CircuitPilot(flight, CIRCUIT);
  const times = [];
  let pairs = 0, active = 0, impulse = 0;
  for (let s = 1; s <= STEPS; s++) {
    const b = new CommandBatch();
    pilot.commands(b, world, s);
    if (pilot.done) break;
    if (mode.startsWith('cut') && s === 300) for (const k of root.slice(2)) b.breakBeam(k);
    world.apply(b);
    const t = performance.now();
    world.step();
    times.push(performance.now() - t);
    const st = world.selfStats();
    pairs = Math.max(pairs, st.pairs); active = Math.max(active, st.active); impulse = Math.max(impulse, st.impulse);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(`${mode.padEnd(12)} steps ${times.length} mean ${mean.toFixed(3)} ms median ${times[times.length >> 1].toFixed(3)} p99 ${times[Math.floor(times.length * 0.99)].toFixed(3)} max ${times[times.length - 1].toFixed(3)} | max self pairs ${pairs} active nodes ${active} impulse ${impulse.toFixed(1)} | hash ${world.hash?.().toString?.(16) ?? ''}`);
  world.free();
}

// Recordings for the native run (artifacts/self-plane-*.rcrd): same circuit, three modes.
import { writeFileSync, mkdirSync } from 'node:fs';
const { recordCircuit } = await src('plane-flight.ts');
const { encodeRecording } = await src('recording.ts');
mkdirSync(join(root, 'artifacts'), { recursive: true });
for (const mode of ['plain', 'on', 'forced']) {
  const flight = preparePlaneFlight(text, mode === 'plain' ? {} : { collide: true, selfCollide: true });
  if (mode === 'forced') flight.setup.setSelfCollide(SELF_FORCED);
  const world = new World(core);
  const { recording, maxSubsteps } = recordCircuit(world, flight, CIRCUIT, STEPS);
  writeFileSync(join(root, 'artifacts', `self-plane-${mode}.rcrd`), encodeRecording(recording));
  console.log(`${mode}: ${recording.steps} steps, max substeps ${maxSubsteps}, hash ${recording.finalHash.toString(16)}`);
  world.free();
}
