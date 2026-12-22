/**
 * Purpose: 3 m/s 30-spot unchosen scatter sweep, split from `landing.test.ts` (Plan 027) so it runs
 * side by side with the pad, rough, hop and 7 m/s scatter checks.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { prepareDrop, scatterSpots } from "../src/landing.ts";
import { HOPPER, loadCore, safetyBands, STEPS, watch } from "./landing-lib.ts";
import { Checkpoints } from "./progress.ts";

const SCATTER = 30;

test("on 30 unchosen spots a 3 m/s touchdown is nearly always clean", async (t) => {
  const core = await loadCore();
  let clean = 0;
  const cp = new Checkpoints(SCATTER, "unchosen spots");
  for (const spot of scatterSpots(SCATTER)) {
    const r = watch(core, prepareDrop(HOPPER, spot, 3), STEPS, undefined, true);
    cp.next(spot.name);
    if (r.broken.size === 0 && r.tilt < 15) clean++;
    safetyBands(`3 m/s ${spot.name}`, r);
  }
  t.diagnostic(`3 m/s: ${clean} of ${SCATTER} clean (nothing broken, tilt under 15°)`);
  assert.ok(clean >= 24, `only ${clean} of ${SCATTER} unchosen spots are clean at 3 m/s`);
});
