/**
 * Purpose: the one thing an effect is given each frame (plan 009, phase 9.0): what the page already
 * reads from the core after a step, as read-only data, and nothing else. There is no world, no
 * command batch and no core handle in it, so an effect has nothing to write with.
 * Value: the visual-only wall. Effects are a function of this input (and their own state), so a
 * replayed recording gives the same effect on any machine, and the core cannot feel the layer.
 * Later phases add reads here (the deform grid, the water function) only as read-only copies.
 */

import type { PackedSea } from '../water-f32.ts';
import type { CoreBlast, CoreEvent, CraftPairView, VesselProps, VesselView } from '../core.ts';

/** What one frame shows: the core's step number and the page's reads after that step. */
export interface FrameInput {
  /** The core's step count after the step this frame shows. Effects are driven by this, never by the wall clock. */
  readonly step: number;
  /** Optional local velocity in m/s. Read synchronously during the fixed step. */
  readonly windAt?: (x:number, y:number, z:number) => readonly [number, number, number];
  /** Node positions in metres, three numbers per node slot (a copy). */
  readonly positions: Readonly<Float64Array>;
  /** The events of the step (breaks, yields, wakes, contacts), in the core's order. */
  readonly events: readonly Readonly<CoreEvent>[];
  /** Per beam slot the core's `BEAM_*` flags (plan 010, 10.3b): which beams have broken. Absent when a feed does not read it. */
  readonly beamFlags?: Readonly<Uint32Array>;
  /** The vessels now: which vessel each node and segment belongs to. */
  readonly vessels: Readonly<VesselView>;
  /** The craft pairs of the step: where two craft are pressed (kind, a, b, gap, nearest points). */
  readonly pairs: Readonly<CraftPairView>;
  /** Mass, momentum and spin per vessel id, index = id (plan 009, 9.4). Absent when a feed does not read it. */
  readonly props?: readonly Readonly<VesselProps>[];
  /** The water surface for this step, the page's 32-bit copy (9.6). Absent with no water. */
  readonly sea?: Readonly<PackedSea>;
  /** The deform grid's corner, cell and heights, a copy (9.6). Absent with none. */
  readonly deform?: Readonly<DeformRead>;
  /** Which ground is soft at (x, z): a read the page supplies, never rock (9.6). */
  readonly soft?: (x: number, z: number) => boolean;
  /** The surface material row at (x, z): 0 rock, 1 sand, 2 mud, 3 snow (9.8). A read the page supplies. */
  readonly material?: (x: number, z: number) => number;
  /** The blast fronts live in the step (plan 022, 22.5): the rows an `EVENT_EXPLOSION` names, copies. Absent when a feed does not read them. */
  readonly blasts?: readonly Readonly<CoreBlast>[];
}

/** The deform grid as the page reads it (9.6). */
export interface DeformRead {
  readonly x0: number;
  readonly z0: number;
  readonly cell: number;
  readonly heights: Readonly<Float64Array>;
}

/** The ground and water reads of a frame (9.6). */
export interface GroundReads {
  windAt?: FrameInput['windAt'];
  sea?: PackedSea;
  deform?: DeformRead;
  soft?: (x: number, z: number) => boolean;
  material?: (x: number, z: number) => number;
  /** The step's blast rows (22.5); not ground, but read in the same place. */
  blasts?: readonly CoreBlast[];
}

/** Builds a frame input from the page's reads. The caller hands over copies; the result is frozen. */
export function frameInput(step: number, positions: Float64Array, events: readonly CoreEvent[], vessels: VesselView, pairs: CraftPairView, props?: readonly VesselProps[], ground?: GroundReads, beamFlags?: Uint32Array): FrameInput {
  return Object.freeze({ step, positions, ...(beamFlags ? { beamFlags } : {}), events: Object.freeze(events.map((e) => Object.freeze({ ...e }))), vessels: Object.freeze(vessels), pairs: Object.freeze(pairs), ...(props ? { props: Object.freeze(props.map((p) => Object.freeze({ ...p }))) } : {}), ...(ground ?? {}), ...(ground?.blasts ? { blasts: Object.freeze(ground.blasts.map((b) => Object.freeze({ ...b, impulse: [...b.impulse] as [number, number, number] }))) } : {}) });
}
