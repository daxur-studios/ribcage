// Purpose: plan 008, phase 8.13: record the B3 (many craft) and B4 (a chain of craft in one island)
// benchmark scenes to .rcrd files so `core/examples/m8_bench.rs` can replay them natively on any
// thread count. The recordings are regenerable and stay local (default outDir artifacts/timing-m8,
// gitignored); the scene bytes come from src/thread-scenes.ts, the same ones the browser harness runs.
// Usage: node --experimental-strip-types scripts/m8-recordings.mjs [outDir]
//   (needs the release WebAssembly build)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'artifacts', 'timing-m8');
mkdirSync(out, { recursive: true });
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { Recorder, encodeRecording } = await src('recording.ts');
const { b3ThreadScene, b4ThreadScene, hopperSelfThreadScene } = await src('thread-scenes.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const rigid = new Uint8Array(readFileSync(join(root, 'test', 'fixtures', 'hard-landing-rigid.rcrd')));

/** A thread scene as a recording: its step-0 bytes are the setup list, the rest go in as step lists. */
function record(name, scene) {
  const world = new World(core);
  const rec = new Recorder(world);
  const [first, ...more] = scene.before(0);
  if (rec.setup(CommandBatch.fromBytes(first)).rejected !== 0) throw new Error(`${name} setup rejected`);
  for (let s = 0; s < scene.steps; s++) {
    const lists = s === 0 ? more : scene.before(s);
    if (lists.length > 1) throw new Error('one list per step expected');
    rec.step(lists.length === 1 ? CommandBatch.fromBytes(lists[0]) : undefined);
  }
  const res = rec.finish();
  writeFileSync(join(out, `${name}.rcrd`), encodeRecording(res));
  console.log(`${name}: ${res.steps} steps, ${world.nodeCount} nodes, final hash ${res.finalHash.toString(16)}`);
  world.free();
}

record('b3', b3ThreadScene(rigid, 300));
record('b4', b4ThreadScene(rigid, 300));

// Plan 016, phase 16.1: B3 with self-collision forced on every part of every hopper and rover.
const { loadCraft } = await src('parts/craft-file.ts');
const { partTags } = await src('parts/assemble.ts');
const { rover } = await src('parts/rover.ts');
const { ROVER_PARAMS } = await src('ground-scenes.ts');
const hopper = partTags(loadCraft(readFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), 'utf8')).craft);
const r = rover({ ...ROVER_PARAMS, x: 0, z: 0 });
const roverTags = new Array(r.craft.nodes.length).fill(0);
r.wheels.forEach((w, k) => w.nodes.forEach((n) => (roverTags[n] = k + 1)));
record('b3-self', b3ThreadScene(rigid, 300, { hopper, rover: roverTags }));

// Plan 016, phase 16.3: the same B3 with self-collision on as the assembler sends it (activation:
// no part of an intact craft is active, so this is B3's normal cost).
const { SELF_ON } = await src('commands.ts');
record('b3-self-on', b3ThreadScene(rigid, 300, { hopper, rover: roverTags, mode: SELF_ON }));

// Plan 016, phase 16.6: one active part per craft (one beam of every craft broken at step 60), and
// the 16-hopper hard-landing break-up with self-collision on.
record('b3-self-one', b3ThreadScene(rigid, 300, { hopper, rover: roverTags, mode: SELF_ON, breakAt: 60 }));
record('b16-self-on', hopperSelfThreadScene(rigid, hopper, 300));
