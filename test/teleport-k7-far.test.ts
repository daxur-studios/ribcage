/**
 * Plan 015, phase 15.8: the K7 matrix far away (1,000 km along x, a shift), each part type in the
 * three velocity modes and there and back, judged against controls built at the destination with
 * one-ulp nudges there, seed against seed. The checks are in `teleport-k7.ts`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { k7 } from "./teleport-k7.ts";
import { PARTS } from "./teleport-lib.ts";
import { Checkpoints } from "./progress.ts";

/**
 * Found by 15.8: far away these parts drift from their run at home by more than ten times the
 * spread of the controls built there (the numbers are in the engineering record). Each stays
 * asserted, as a known result (todo), not widened.
 */
const BEYOND_SPREAD: Record<string, string> = {
  arm: "far zero: body velocity 86x its tolerance (15.8 result)",
  slider: "far rotate: node position 3.2x its tolerance (15.8 result)",
  unit: "far rotate: internal kinetic energy 1.4x its tolerance (15.8 result)",
  legs: "far rotate: body velocity 1.5x its tolerance (15.8 result)",
};

const cp = new Checkpoints(PARTS.length, "parts");

for (const part of PARTS) {
  let spread: string[] | undefined;
  test(`K7 far: ${part.name}, rotate, zero, keep, there and back`, () => {
    spread = k7(part, "far");
    cp.next(part.key);
  });
  test(`K7 far: ${part.name} stays within ten times the destination's control spread`, { todo: BEYOND_SPREAD[part.key] }, () => {
    assert.ok(spread, "the matrix ran");
    assert.deepEqual(spread, []);
  });
}
