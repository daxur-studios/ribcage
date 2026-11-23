/**
 * Purpose: the one thing an effect is given each frame (plan 009, phase 9.0): what the page already
 * reads from the core after a step, as read-only data, and nothing else. There is no world, no
 * command batch and no core handle in it, so an effect has nothing to write with.
 * Value: the visual-only wall. Effects are a function of this input (and their own state), so a
 * replayed recording gives the same effect on any machine, and the core cannot feel the layer.
 * Later phases add reads here (the deform grid, the water function) only as read-only copies.
 */

import type { CoreEvent, CraftPairView, VesselView } from '../core.ts';

/** What one frame shows: the core's step number and the page's reads after that step. */
export interface FrameInput {
  /** The core's step count after the step this frame shows. Effects are driven by this, never by the wall clock. */
  readonly step: number;
  /** Node positions in metres, three numbers per node slot (a copy). */
  readonly positions: Readonly<Float64Array>;
  /** The events of the step (breaks, yields, wakes, contacts), in the core's order. */
  readonly events: readonly Readonly<CoreEvent>[];
  /** The vessels now: which vessel each node and segment belongs to. */
  readonly vessels: Readonly<VesselView>;
  /** The craft pairs of the step: where two craft are pressed (kind, a, b, gap, nearest points). */
  readonly pairs: Readonly<CraftPairView>;
}

/** Builds a frame input from the page's reads. The caller hands over copies; the result is frozen. */
export function frameInput(step: number, positions: Float64Array, events: readonly CoreEvent[], vessels: VesselView, pairs: CraftPairView): FrameInput {
  return Object.freeze({ step, positions, events: Object.freeze(events.map((e) => Object.freeze({ ...e }))), vessels: Object.freeze(vessels), pairs: Object.freeze(pairs) });
}
