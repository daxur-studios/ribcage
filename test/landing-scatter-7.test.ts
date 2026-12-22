/**
 * Purpose: 7 m/s 30-spot unchosen scatter sweep, split from `landing.test.ts` (Plan 027) so it runs
 * side by side with the pad, rough, hop and 3 m/s scatter checks.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { prepareDrop, scatterSpots } from "../src/landing.ts";
import { HOPPER, loadCore, safetyBands, STEPS, watch } from "./landing-lib.ts";
import { Checkpoints } from "./progress.ts";

const SCATTER = 30;

test("on 30 unchosen spots a 7 m/s touchdown usually loses a leg", async (t) => {
  const core = await loadCore();
  let lostOne = 0;
  let tipped = 0;
  const cp = new Checkpoints(SCATTER, "unchosen spots");
  for (const spot of scatterSpots(SCATTER)) {
    const r = watch(core, prepareDrop(HOPPER, spot, 7), STEPS, undefined, true);
    cp.next(spot.name);
    if (r.lost.some((l) => l)) lostOne++;
    if (r.tilt > 60) tipped++;
    safetyBands(`7 m/s ${spot.name}`, r);
  }
  t.diagnostic(`7 m/s: a leg lost on ${lostOne} of ${SCATTER}, craft tipped on ${tipped}`);
  assert.ok(lostOne >= 22, `a leg was lost on only ${lostOne} of ${SCATTER} unchosen spots at 7 m/s`);
});
