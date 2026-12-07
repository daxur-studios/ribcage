// Purpose: record the runway plane's take-off and climb (Plan 017, 17.1) and write it to
// test/fixtures/takeoff.rcrd.
// Value: the fixture `test/takeoff.test.ts` checks this build against, and the flight later phases replay.
// Usage: node --experimental-strip-types scripts/takeoff-recording.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { recordTakeoff } = await src('takeoff.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const f = recordTakeoff(core, readFileSync(join(root, 'test', 'fixtures', 'plane.craft.json'), 'utf8'));
const bytes = encodeRecording(f.recording);
writeFileSync(join(root, 'test', 'fixtures', 'takeoff.rcrd'), bytes);
console.log(`takeoff.rcrd: ${bytes.length} bytes, ${f.recording.steps} steps, final hash ${f.recording.finalHash.toString(16)}`);
