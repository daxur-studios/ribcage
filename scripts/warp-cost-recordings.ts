// Purpose: Plan 029, 29.1: records the cost-sweep scenes (src/warp-cost-scenes.ts) to <out>/<id>.rcrd
// with an index.json the native bench and the browser harness read: each entry's timed window is
// steps `from` up to `limit` (the recording's last step).
// Value: native (core/examples/m8_bench.rs) and WebAssembly in the browser (scripts/scale-browser.mjs)
// time the same command streams, each checking its replay against the recorded hash.
// Usage: node --experimental-strip-types scripts/warp-cost-recordings.ts [outDir]
//   (needs the release WebAssembly build; default artifacts/29-1/rcrd)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { encodeRecording, Recorder } from '../src/recording.ts';
import { WARP_SCENES, warpCostScene } from '../src/warp-cost-scenes.ts';
import { World } from '../src/world.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'artifacts', '29-1', 'rcrd');
mkdirSync(out, { recursive: true });
const fixture = (name: string): Buffer => readFileSync(join(root, 'test', 'fixtures', name));
const inputs = {
  rocket: fixture('tall-rocket.craft.json').toString('utf8'),
  hopper: fixture('hopper.craft.json').toString('utf8'),
  planeCircuit: new Uint8Array(fixture('plane-circuit.rcrd')),
  parked: new Uint8Array(gunzipSync(fixture('planet-parked.rcrd.gz'))),
};
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const index: object[] = [];
for (const id of WARP_SCENES) {
  const scene = warpCostScene(id, inputs);
  const world = new World(core);
  const rec = new Recorder(world);
  const res = rec.setup(CommandBatch.fromBytes(scene.setup));
  if (res.rejected !== 0) throw new Error(`${id}: setup rejected ${res.rejected} commands`);
  for (let s = 0; s < scene.steps; s++) {
    const l = scene.list(s);
    rec.step(l.byteLength > 0 ? CommandBatch.fromBytes(l) : undefined);
  }
  const done = rec.finish();
  if (scene.tape && scene.steps % scene.tape.interval === 0 && done.finalHash !== scene.tape.checkpoints[scene.steps / scene.tape.interval - 1]) throw new Error(`${id}: the replay left its tape at step ${scene.steps}`);
  writeFileSync(join(out, `${id}.rcrd`), encodeRecording(done));
  const entry = { name: id, label: scene.label, status: 'ok', steps: scene.steps, from: scene.from, limit: scene.steps, nodes: world.nodeCount, hash: done.finalHash.toString(16) };
  console.log(JSON.stringify(entry));
  index.push(entry);
  world.free();
}
writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 1));
