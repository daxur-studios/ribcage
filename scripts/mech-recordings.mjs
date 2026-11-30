// Purpose: record the mechanism scenes of plan 014, phase 14.7 (wheel-unit rover, arm, compact
// legs, plane gear), each with its buttons pressed, and write them to test/fixtures/mech-*.rcrd.
// Value: the fixtures `cargo test --test mech_scenes` replays natively on 1, 2 and 8 threads in
// several task orders (J7) and `test/mech-scenes.test.ts` re-records in WebAssembly and compares.
// Usage: node scripts/mech-recordings.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { MECH_RECORDINGS, recordMech } = await src('mech-scenes.ts');
const { scenarioFor } = await src('craft-page.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const text = (n) => readFileSync(join(root, 'test', 'fixtures', n), 'utf8');
const kinds = { 'mech-unit.rcrd': 'unit', 'mech-arm.rcrd': 'arm', 'mech-legs.rcrd': 'legs', 'mech-gear.rcrd': 'gear', 'mech-catch.rcrd': 'catch' };
for (const { file, steps, presses } of MECH_RECORDINGS) {
  const scenario = scenarioFor(kinds[file], text('hopper.craft.json'), { hopperText: text('hopper.craft.json'), planeText: text('plane.craft.json') });
  const rec = recordMech(core, scenario, steps, presses);
  const bytes = encodeRecording(rec);
  writeFileSync(join(root, 'test', 'fixtures', file), bytes);
  console.log(`${file}: ${bytes.length} bytes, ${rec.steps} steps, final hash ${rec.finalHash.toString(16)}`);
}
