/**
 * Purpose: the runway plane and its autopilot, from the library's own tested scene code.
 * Value: the one place the app reaches past the package's public entry. When the old pages go (Plan 045, 45.8) this code moves here.
 */
import planeFile from '../../../../test/fixtures/plane.craft.json';

export { legMech, PLANE_LOCK_BREAK } from '../../../../pkg/mech-scenes.js';
export { controlStrips, planeState, preparePlaneFlight, type PlaneFlight } from '../../../../pkg/plane-flight.js';
export { LoadPilot, trimAt, wingMarks, type LoadPoint } from '../../../../pkg/plane-load.js';
export { FLIGHT, FlightPilot, type FlightPlan } from '../../../../pkg/runway-flight.js';
export { runwayFlight } from '../../../../pkg/takeoff.js';
export type { WorldReads } from '../../../../pkg/world-view.js';

export const PLANE = JSON.stringify(planeFile);
