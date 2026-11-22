// Purpose: record the collision scenes of plan 008, phase 8.10 (the hopper dropped onto the parked
// rover, the two rovers head-on, and the head-on pair on frictionless rock for the momentum check)
// and write them to test/fixtures/collide-*.rcrd.
// Value: the fixtures `cargo test --test collide_scenes` replays natively on 1 and 8 threads (same
// hashes, no freeze or clamp, momentum kept) and `test/collision-scenes.test.ts` re-records in
// WebAssembly and compares byte for byte.
// Usage: node scripts/collision-recordings.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { COLLISION_FIXTURES } = await src('collision-scenes.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const fixture = (name) => readFileSync(join(root, 'test', 'fixtures', name), 'utf8');
for (const { file, scene } of COLLISION_FIXTURES) {
  const { recording, metrics } = scene(core, fixture);
  const bytes = encodeRecording(recording);
  writeFileSync(join(root, 'test', 'fixtures', file), bytes);
  console.log(`${file}: ${bytes.length} bytes, ${recording.steps} steps, final hash ${recording.finalHash.toString(16)}, ${metrics.ms.toFixed(3)} ms/step`);
}
