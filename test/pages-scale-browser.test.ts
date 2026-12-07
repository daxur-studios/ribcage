/**
 * Purpose: part 1 of 3 of the craft-page scale scenes (see pages-scale-lib.ts); split so the parts run in parallel.
 * Value: same checks as before, a third of the wall time each.
 */
import { pageScaleTests } from "./pages-scale-lib.ts";

pageScaleTests(0, 3);
