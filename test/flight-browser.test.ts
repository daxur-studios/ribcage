/**
 * Purpose: part 1 of 2 of the craft-page Flight scenes (see flight-browser-lib.ts); split so the
 * 16,625-step runway flight runs side by side with the shorter flight scenes (Plan 027, phase 23.5).
 * Value: same checks as before, running concurrently on the two browser workers.
 */
import { registerFlightBrowserTests } from './flight-browser-lib.ts';

registerFlightBrowserTests(['flightrun']);
