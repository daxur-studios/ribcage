// Purpose: record the reference raft in the reference waves with one tank holed (plan 007, phase 7.9)
// and write it to test/fixtures/raft-breach.rcrd.
// Value: the fixture `cargo test --test raft` replays natively (same hash, no freeze, clamp or yield)
// and `test/water-scenes.test.ts` re-records in WebAssembly and compares byte for byte.
// Usage: node scripts/raft-recording.mjs   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { recordRaft } = await src('water-scenes.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const t = performance.now();
const recording = recordRaft(core, readFileSync(join(root, 'test', 'fixtures', 'raft.craft.json'), 'utf8'));
const ms = performance.now() - t;
const bytes = encodeRecording(recording);
writeFileSync(join(root, 'test', 'fixtures', 'raft-breach.rcrd'), bytes);
console.log(`${bytes.length} bytes, ${recording.steps} steps, final hash ${recording.finalHash.toString(16)}, ${(ms / recording.steps).toFixed(3)} ms/step`);
