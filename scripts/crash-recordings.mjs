// Purpose: record the two crash scenes (Plan 017, 17.3), a gear-up belly landing and a hard landing, and write them to
// test/fixtures/plane-belly-landing.rcrd and test/fixtures/plane-hard-landing.rcrd.
// Value: the fixtures `test/crash-landing.test.ts` checks this build against.
// Usage: node --experimental-strip-types scripts/crash-recordings.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { recordFlight, BELLY_LANDING, HARD_LANDING, crashField } = await src('runway-flight.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const plane = readFileSync(join(root, 'test', 'fixtures', 'plane.craft.json'), 'utf8');
for (const [file, plan] of [['plane-belly-landing.rcrd', BELLY_LANDING], ['plane-hard-landing.rcrd', HARD_LANDING]]) {
  const f = recordFlight(core, plane, plan, 9000, undefined, crashField());
  const bytes = encodeRecording(f.recording);
  writeFileSync(join(root, 'test', 'fixtures', file), bytes);
  console.log(`${file}: ${bytes.length} bytes, ${f.recording.steps} steps, final hash ${f.recording.finalHash.toString(16)}`);
}
