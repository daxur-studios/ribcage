/**
 * Plan 016, phase 16.5, L6: each self-collision scene is recorded in WebAssembly, written to
 * `test/fixtures/self-*.rcrd` when missing or with `SELF_RECORD=1`, equal to the committed bytes
 * on a second run, and replayed in WebAssembly to its checkpoints and hash. `core/tests/self_l6.rs`
 * replays the same files natively on 1, 2 and 8 threads in any task order.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { ABI_VERSION } from '../src/core.ts';
import { decodeRecording, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { L6_SCENES } from './self-collision-l6.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();

for (const scene of L6_SCENES) {
  test(`L6 ${scene.file}: ${scene.note}`, () => {
    const bytes = scene.make(core);
    const url = new URL(`./fixtures/${scene.file}`, import.meta.url);
    if (process.env.SELF_RECORD === '1' || !existsSync(url)) writeFileSync(url, bytes);
    const fixed = new Uint8Array(readFileSync(url));
    assert.equal(new DataView(fixed.buffer, fixed.byteOffset).getUint32(8, true), ABI_VERSION);
    assert.ok(Buffer.from(bytes).equals(Buffer.from(fixed)), `${scene.file}: running the scene again gives the committed bytes`);
    const rec = decodeRecording(fixed);
    const r = replayRecording(() => new World(core), rec);
    assert.ok(r.ok, `${scene.file}: ${JSON.stringify(r.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
    assert.equal(r.hash, rec.finalHash);
  });
}
