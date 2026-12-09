// Plan 024, phase 24.3: byte equality of the event stream. core/tests/event_bytes.rs replays
// five recordings on 1, 2 and 8 threads and digests, after every step, the counts (events,
// impacts, splashes, overflow, each a u32), then the event records, the impact rows and the
// splash rows, with FNV-1a 64. The WebAssembly build must give the same digests from the bytes
// the host reads through Core's views.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { decodeRecording, Player } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

/** The scenes and their digests; the same table is in core/tests/event_bytes.rs. */
const SCENES: [string, bigint][] = [
  ['weak-bridge', 0x4491_155b_b438_425en],
  ['catch-ram-crush', 0x925b_14c2_a6ac_ca24n],
  ['raft-breach', 0xf4e5_1361_1db9_48c3n],
  ['teleport-k8-landing-split', 0xad24_5a6d_9062_a57cn],
  ['mech-catch', 0xf443_bcde_96ff_e6bbn],
];

const PRIME = 0x0000_0100_0000_01b3n;
const MASK = (1n << 64n) - 1n;

/** FNV-1a 64 over `bytes`, continuing from `h`. */
function feed(h: bigint, bytes: Uint8Array): bigint {
  for (const b of bytes) h = ((h ^ BigInt(b)) * PRIME) & MASK;
  return h;
}

const bytesOf = (v: DataView): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

test('five scenes give the native event-stream digest in WebAssembly', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  for (const [name, want] of SCENES) {
    const rec = decodeRecording(new Uint8Array(readFileSync(new URL(`./fixtures/${name}.rcrd`, import.meta.url))));
    const world = new World(core);
    try {
      const p = new Player(world, rec);
      p.start();
      let h = 0xcbf2_9ce4_8422_2325n;
      const counts = new Uint8Array(16);
      const cv = new DataView(counts.buffer);
      while (!p.done) {
        p.advance();
        const e = core.eventsView(world.host);
        const i = core.impactsView(world.host);
        const s = core.splashesView(world.host);
        cv.setUint32(0, e.byteLength / 24, true);
        cv.setUint32(4, i.byteLength / 64, true);
        cv.setUint32(8, s.byteLength / 48, true);
        cv.setUint32(12, core.eventOverflow(world.host), true);
        h = feed(h, counts);
        h = feed(h, bytesOf(e));
        h = feed(h, bytesOf(i));
        h = feed(h, bytesOf(s));
      }
      assert.equal(p.mismatch, null, `${name}: the replay's hashes differ`);
      assert.equal(h.toString(16), want.toString(16), `${name}: event-stream digest`);
    } finally {
      world.free();
    }
  }
});
