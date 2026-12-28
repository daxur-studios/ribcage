import type { Stick } from '../app/examples/takeoff/hand-pilot';

/** Nobody at the controls. */
export const HANDS_OFF: Stick = { throttle: () => 0, pitch: () => 0, turn: () => 0, brake: () => false, gearDown: () => true };
