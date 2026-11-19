// Purpose: fly the reference plane round its scripted circuit (plan 006, phase 6.10) and write the
// recording to test/fixtures/plane-circuit.rcrd.
// Value: the fixture `cargo test --test plane_flight` replays natively (same hash, no freeze, clamp
// or yield) and `test/plane-flight.test.ts` re-flies in WebAssembly and compares byte for byte.
// Usage: node scripts/plane-circuit.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { encodeRecording } = await src('recording.ts');
const { preparePlaneFlight, planeState, recordCircuit } = await src('plane-flight.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const flight = preparePlaneFlight(readFileSync(join(root, 'test', 'fixtures', 'plane.craft.json'), 'utf8'));
const world = new World(core);
const t = performance.now();
const { recording, pilot, maxSubsteps } = recordCircuit(world, flight);
const ms = performance.now() - t;
const st = planeState(world, flight);
const bytes = encodeRecording(recording);
const out = join(root, 'test', 'fixtures', 'plane-circuit.rcrd');
writeFileSync(out, bytes);
console.log(`steps ${recording.steps}, keys ${pilot.script.length}, heading ${pilot.heading.toFixed(1)}, height ${st.height.toFixed(1)} m, speed ${st.speed.toFixed(1)} m/s`);
console.log(`${bytes.length} bytes, final hash ${recording.finalHash.toString(16)}, max substeps ${maxSubsteps}, ${(ms / recording.steps).toFixed(3)} ms/step`);
world.free();
