/**
 * Purpose: 16-hopper pooled-step checks for 0 and 1 pool lanes, split from `sim-host.test.ts`
 * (Plan 027) so the lane counts run side by side.
 */
import { registerHopperPoolTests } from "./sim-host-lib.ts";

registerHopperPoolTests([0, 1]);
