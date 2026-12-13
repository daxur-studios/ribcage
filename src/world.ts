/**
 * Purpose: one simulated world as the host sees it: commands in, a step, events and render data
 * out (layout rule 8). A thin owner of one core host pointer.
 * Value: the editor, the headless tests and the recorder all drive a world through the same
 * four calls (`apply`, `step`, `events`, `snapshot`), so what is tested headlessly is what runs
 * in the page.
 */

import type { AeroView, ApplyResult, BeamView, BodyView, CoreEvent, CraftPairView, ErosionRow, EstimateView, GroundPatch, SelfStats, HostPtr, JointView, PackedVessel, SegmentProps, SegmentView, SleepView, VesselProps, VesselView, WaterSample } from './core.ts';
import { Core } from './core.ts';
import { CommandBatch, DEPTHS_PER_RECORD, REJECTED } from './commands.ts';

/** Everything a renderer needs for one frame. Copies: safe to keep. */
export interface Snapshot {
  /** Node positions, three `f32` per node slot. */
  positions: Float32Array;
  beams: BeamView;
  nodeFlags: Uint32Array;
}

export class World {
  readonly #core: Core;
  #h: HostPtr;

  constructor(core: Core) {
    this.#core = core;
    this.#h = core.hostNew();
  }

  /** The core and host pointer this world owns, for the split step (`src/sim-host.ts`). */
  get core(): Core {
    return this.#core;
  }

  get host(): HostPtr {
    return this.#h;
  }

  /** Applies the commands in order, before the next step. */
  apply(batch: CommandBatch): ApplyResult {
    return this.#core.applyCommands(this.#h, batch);
  }

  /** One fixed 60 Hz step; returns the largest substep count used. */
  step(): number {
    return this.#core.step(this.#h);
  }

  /** Events of the last step. */
  events(): CoreEvent[] {
    return this.#core.events(this.#h);
  }

  get stepCount(): bigint {
    return this.#core.stepCount(this.#h);
  }

  get stateHash(): bigint {
    return this.#core.stateHash(this.#h);
  }

  /** The state hash without the segment section: what moves, collides or pushes. */
  get physicsHash(): bigint {
    return this.#core.physicsHash(this.#h);
  }

  /** Segments, seams and each node's segment (copies). */
  segments(): SegmentView {
    return this.#core.segments(this.#h);
  }

  /** Rigid bodies (plan 005, phase 5.2), as copies. */
  bodies(): BodyView {
    return this.#core.bodies(this.#h);
  }

  /** Joint angles and drive torques after the last step (plan 005, phase 5.5). */
  joints(): JointView {
    return this.#core.joints(this.#h);
  }

  /** Each tank's fuel in kg after the last step (plan 021). */
  tankFuel(): Float64Array {
    return this.#core.tankFuel(this.#h);
  }

  /** Switches the stress estimate on or off (read-only; changes no hash, not recorded). */
  setEstimate(on: boolean): void {
    this.#core.setEstimate(this.#h, on);
  }

  /** What each aero element did in the last step (empty before any element exists). */
  aero(): AeroView {
    return this.#core.aero(this.#h);
  }

  /** The stress estimate after the last step (empty when off). */
  estimate(): EstimateView {
    return this.#core.estimate(this.#h);
  }

  /** The sleep state after the last step (phase 5.8; empty before sleeping ran). */
  sleep(): SleepView {
    return this.#core.sleep(this.#h);
  }

  /** Vessels now (phase 5.10; every node in vessel 0 before the first split). */
  vessels(): VesselView {
    return this.#core.vessels(this.#h);
  }

  /** The water surface at `(x, z)` and the orbital velocity `depth` metres below it (height NaN with no water). */
  waterSample(x: number, z: number, depth = 0): WaterSample {
    return this.#core.waterSample(this.#h, x, z, depth);
  }

  /** Every packed vessel's rigid state as it packed, by lowest node (plan 025, phase 25.4). */
  packed(): PackedVessel[] {
    return this.#core.packed(this.#h);
  }

  /** One vessel's mass, momentum and angular momentum about the origin now. */
  vesselProps(vessel: number): VesselProps {
    return this.#core.vesselProps(this.#h, vessel);
  }

  /** One segment's mass, centre and inertia from the current positions, or `null`. */
  segmentProps(segment: number): SegmentProps | null {
    return this.#core.segmentProps(this.#h, segment);
  }

  get nodeCount(): number {
    return this.#core.nodeCount(this.#h);
  }

  get beamCount(): number {
    return this.#core.beamCount(this.#h);
  }

  /** The flooded fraction of a hull compartment, 0 to 1 (ABI 19). */
  compartmentFlooded(index: number): number {
    return this.#core.compartmentFlooded(this.#h, index);
  }

  /** How many aero elements had their water drag capped in the last step (ABI 20). */
  waterDragCapped(): number {
    return this.#core.waterDragCapped(this.#h);
  }

  /** The whole world as a save; see {@link Core.saveWorld}. */
  save(): Uint8Array {
    return this.#core.saveWorld(this.#h);
  }

  /** Replaces this world with a save from {@link World.save}; throws with the reason if refused. */
  load(bytes: Uint8Array): void {
    this.#core.loadWorld(this.#h, bytes);
  }

  /** Full-precision positions, three numbers per node (tests and the recorder). */
  positions(): Float64Array {
    return this.#core.positions(this.#h);
  }

  /**
   * One frame's worth of render data. Call per rendered frame, not per step. `origin` is the render
   * origin (ABI 31, `src/render-origin.ts`): the positions are relative to it, subtracted at full
   * precision before the 32-bit cast. Zero, the default, is the world origin.
   */
  snapshot(origin?: readonly [number, number, number]): Snapshot {
    return {
      positions: this.#core.render(this.#h, origin),
      beams: this.#core.beams(this.#h),
      nodeFlags: this.#core.nodeFlags(this.#h),
    };
  }

  /** Self-collision readouts of the last step (plan 016, 16.1). See `Core.selfStats`. */
  selfStats(): SelfStats {
    return this.#core.selfStats(this.#h);
  }

  /** The last contact search's craft pairs (the step's, after a step), as copies (phase 8.12a). */
  craftPairs(): CraftPairView {
    return this.#core.craftPairs(this.#h);
  }

  /** The deformable ground grid's corner and heights (a copy), or null when none is placed. */
  deformGrid(): { x0: number; z0: number; heights: Float64Array } | null {
    return this.#core.deformGrid(this.#h);
  }

  /**
   * The rectangle of ground patch vertices (the deform grid's or the planet patch's, `i` along its
   * first axis) that moved in the last step, from wheels, feet and surface loads alike, inclusive;
   * null when none did (plan 030). Redraw only that part.
   */
  groundChanged(): { i0: number; j0: number; i1: number; j1: number } | null {
    return this.#core.groundChanged(this.#h);
  }

  /**
   * The last step's erosion table (plan 030, phase 30.2): per 1 m tile of the patch and material,
   * the mass and volume removed, where it came from and which way the scour pushed it. Empty when
   * nothing eroded. The same step's `ground-changed` event carries the row count and total mass.
   */
  erosion(): ErosionRow[] {
    return this.#core.erosion(this.#h);
  }

  /**
   * The ground patch (the flat deform grid or the planet patch) with its heights and its eroded
   * and compacted depths, or null with none (plan 030, phase 30.3). Keep `removed` and
   * `compaction` to put a landing site back later with `restorePatch`.
   */
  groundPatch(): GroundPatch | null {
    return this.#core.groundPatch(this.#h);
  }

  /**
   * Puts a saved landing site back on the patch placed now (plan 030, phase 30.3): every nonzero
   * depth of `site.compaction` and `site.removed` (as `groundPatch()` gave them, for a patch at the
   * same place), so the heights come back bit for bit. Runs of zeros are skipped; a fresh patch is
   * zero already. Returns how many records were rejected (0 when all went in): a depth past its
   * material's limit, or no patch.
   */
  restorePatch(site: { compaction: ArrayLike<number>; removed: ArrayLike<number> }): number {
    const batch = new CommandBatch();
    const add = (values: ArrayLike<number>, put: (first: number, run: number[]) => number) => {
      let v = 0;
      while (v < values.length) {
        if (values[v] === 0) {
          v++;
          continue;
        }
        const run: number[] = [];
        const first = v;
        while (v < values.length && run.length < DEPTHS_PER_RECORD && values[v] !== 0) run.push(values[v++]!);
        put(first, run);
      }
    };
    // Eroded depths first: a compaction limit does not depend on them, and the order changes no bit.
    add(site.removed, (first, run) => batch.patchRemoved(first, run));
    add(site.compaction, (first, run) => batch.patchCompaction(first, run));
    if (batch.count === 0) return 0;
    const result = this.apply(batch);
    let rejected = 0;
    for (const r of result.results) if (r === REJECTED) rejected++;
    return rejected;
  }

  /** Ends the world. Using it afterwards is an error. */
  free(): void {
    this.#core.hostFree(this.#h);
    this.#h = 0;
  }
}
