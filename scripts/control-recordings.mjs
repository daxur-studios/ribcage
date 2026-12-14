// Purpose: record the control-part scenes of plan 023 (phase 23.8): gimbal hold, RCS turn, chute
// landing, chute torn, airbrake, moving surfaces and grid-fin steering, each with its host
// controller or timeline running, and write them to test/fixtures/ctl-*.rcrd.
// Value: the fixtures `cargo test --release --test control_scenes` replays natively on 1, 2 and 8
// threads in several task orders, and `test/control-recordings.test.ts` replays in WebAssembly: one
// hash everywhere, with no controller running.
// Usage: node scripts/control-recordings.mjs [ctl-rcs.rcrd ...]   (needs the release WebAssembly build;
// name fixture files to re-record only those)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { CONTROL_RECORDINGS } = await src('control-recordings.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const text = (n) => readFileSync(join(root, 'test', 'fixtures', n), 'utf8');
const fixtures = { hopper: text('hopper.craft.json'), plane: text('plane.craft.json'), tall: text('tall-rocket.craft.json') };
const only = process.argv.slice(2);
const scenes = CONTROL_RECORDINGS.filter((s) => only.length === 0 || only.includes(s.file));
for (const [k, scene] of scenes.entries()) {
  console.log(JSON.stringify({ type: 'progress', done: k, total: scenes.length, unit: 'steps', message: `steps: ${scene.file}` }));
  const rec = scene.record(core, fixtures);
  const bytes = encodeRecording(rec);
  writeFileSync(join(root, 'test', 'fixtures', scene.file), bytes);
  console.log(`${scene.file}: ${bytes.length} bytes, ${rec.steps} steps, final hash ${rec.finalHash.toString(16)}`);
}
