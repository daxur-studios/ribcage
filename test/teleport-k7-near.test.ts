/**
 * Plan 015, phase 15.8: the K7 matrix nearby (10 m, turned 90° about y where the ground lets it),
 * each part type in the three velocity modes and there and back, and each part's ABI 33 recording
 * (`teleport-k7-<part>.rcrd`, replayed here in WebAssembly and natively by
 * `core/tests/teleport_matrix.rs`). The checks are in `teleport-k7.ts`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { k7, k7Recording } from "./teleport-k7.ts";
import { PARTS } from "./teleport-lib.ts";
import { Checkpoints } from "./progress.ts";

const cp = new Checkpoints(PARTS.length * 2, "checks");

for (const part of PARTS) {
  test(`K7 nearby: ${part.name}, rotate, zero, keep, there and back`, () => {
    assert.deepEqual(k7(part, "near"), [], "the control-spread rule");
    cp.next(`${part.key} nearby`);
  });
  test(`K9: ${part.name}'s teleport recording replays to its hash`, () => {
    k7Recording(part);
    cp.next(`${part.key} recording`);
  });
}
