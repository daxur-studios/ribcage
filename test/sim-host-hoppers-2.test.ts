/**
 * Purpose: 16-hopper pooled-step checks for 2 and 4 pool lanes, split from `sim-host.test.ts`
 * (Plan 027) so the lane counts run side by side.
 */
import { registerHopperPoolTests } from "./sim-host-lib.ts";

registerHopperPoolTests([2, 4]);
