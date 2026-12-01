// Purpose: record the catch tower ram scenes of plan 014, phase 14.8 (a second live booster flung
// at the tower: a slow bump, a crushed stock rammer, a full-scale hit that breaks tower members)
// and write them to test/fixtures/catch-ram-*.rcrd.
// Value: the fixtures `cargo test --test mech_scenes` replays natively on 1, 2 and 8 threads in
// several task orders and `test/catch-tower.test.ts` re-records in WebAssembly and compares.
// Usage: node scripts/catch-ram-recordings.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { runScene } = await src('collision-scenes.ts');
const { catchScene, CATCH_RAM_RECORDINGS } = await src('catch-scenes.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
for (const { file, spec, steps, ram } of CATCH_RAM_RECORDINGS) {
  const { recording, metrics } = runScene(core, catchScene(spec, 0, steps, { ram }).scene);
  const bytes = encodeRecording(recording);
  writeFileSync(join(root, 'test', 'fixtures', file), bytes);
  console.log(`${file}: ${bytes.length} bytes, ${recording.steps} steps, final hash ${recording.finalHash.toString(16)}, ${metrics.ms.toFixed(3)} ms/step`);
}
