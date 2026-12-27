/**
 * Purpose: one simulated world as the host sees it: commands in, a step, events and render data
 * out (layout rule 8). A thin owner of one core host pointer.
 * Value: the editor, the headless tests and the recorder all drive a world through the same
 * four calls (`apply`, `step`, `events`, `snapshot`), so what is tested headlessly is what runs
 * in the page.
 */

import type { AeroView, ApplyResult, BeamView, BodyView, CoreEvent, CraftPairView, ErosionRow, EstimateView, GroundPatch, SelfStats, HostPtr, JointView, PackedVessel, SegmentProps, SegmentView, SleepView, TankFireState, VesselProps, VesselView, WaterSample } from './core.ts';
import { Core, type EngineBurn } from './core.ts';
import { CommandBatch, DEPTHS_PER_RECORD, REJECTED } from './commands.ts';
import type { Vec3 } from './render-origin.ts';

/** A patch of the cylinder. Radius in metres, bearing in radians from
 * the wall origin to local down, right-handed about the positive axis. */
export interface CylinderWind {
  axis: 'x' | 'z';
  /** Defaults to inside. Outside reverses height and lift, not frame gravity. */
  side?: 'inside' | 'outside';
  radius: number;
  bearing: number;
  /** Wall-relative m/s. Centreline runs through bearing zero at axial zero.
   * Omit halfWidth for a uniform current. */
  current?: { east: number; axial: number; halfWidth?: number };
}

function wallField(wall: CylinderWind): number[] {
  if ((wall.axis !== 'x' && wall.axis !== 'z') || !(wall.radius > 0) ||
      !Number.isFinite(wall.radius) || !Number.isFinite(wall.bearing)) {
    throw new RangeError('Invalid wind cylinder');
  }
  if (wall.side !== undefined && wall.side !== 'inside' && wall.side !== 'outside')
    throw new RangeError('Invalid cylinder side');
  if (wall.side === 'outside' && wall.current) throw new RangeError('Cylinder water requires the inside');
  return [wall.radius, wall.bearing, Number(wall.axis === 'x') + (wall.side === 'outside' ? 2 : 0)];
}

/** All vectors in local axes. A co-orbiting frame has zero residual gravity. */
export interface FrameMotion {
  pivot: Vec3;
  /** External gravity minus the pivot's acceleration, m/s². On a planet, leave out its gravity: the world already has it. */
  residual: Vec3;
  /** Angular velocity (rad/s) and angular acceleration (rad/s²). */
  omega: Vec3;
  alpha: Vec3;
  /** Sample weather, thermals and vortices in wall coordinates around pivot. */
  cylinder?: CylinderWind;
}

function frameField(motion: FrameMotion) {
  const field = [...motion.pivot, ...motion.residual, ...motion.omega, ...motion.alpha];
  if (motion.cylinder) {
    field.push(...wallField(motion.cylinder));
    const c = motion.cylinder.current;
    if (c) {
      if (c.halfWidth !== undefined && !(c.halfWidth > 0)) throw new RangeError('Invalid channel width');
      field.push(c.east, c.axial, c.halfWidth ?? 0);
    }
  }
  return field;
}

/** Keep both parts together. The field is the previous tick's input, in
 * pivot, residual, omega, alpha order, optionally followed by radius, bearing and X-axis flag, then optional current and half width, or null outside a moving frame. */
export interface FrameSave {
  readonly bytes: Uint8Array;
  readonly field: readonly number[] | null;
}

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
  #field?: number[];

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

  /** Atomically replace one box of flat or planetary ground between steps, or clear it with null. */
  setTerrainMesh(mesh: import('./core.ts').TerrainMesh | null): void {
    this.#core.setTerrainMesh(this.#h, mesh);
  }

  /** Build on this host, keeping the old tree active. Use the returned ticket only on this world. */
  prepareTerrainMesh(mesh: import('./core.ts').TerrainMesh): number {
    return this.#core.prepareTerrainMesh(this.#h, mesh);
  }

  /** Swap in the newest prepared tree between steps. Throws if invalidated or already used. */
  activateTerrainMesh(ticket: number): void {
    this.#core.activateTerrainMesh(this.#h, ticket);
  }

  /** One fixed 60 Hz step; returns the largest substep count used. */
  step(): number {
    if (this.#field) {
      // Leaving a moving frame also invalidates rests on the old field.
      const n = this.#core.frameStep(this.#h, true, [0, 0, 0, 0, -9.81, 0, 0, 0, 0, 0, 0, 0]);
      this.#field = undefined;
      return n;
    }
    return this.#core.step(this.#h);
  }

  /**
   * Fixed step of a local world, flat or on a planet. Supply motion each tick. A change of
   * field wakes parked islands, a change of pose alone does not. The host
   * owns the frame history. Use saveInFrame to preserve sleeping islands.
   */
  stepInFrame(motion: FrameMotion): number {
    const field = frameField(motion);
    const changed = this.#field?.length !== field.length || field.some((v, i) => v !== this.#field![i]);
    const n = this.#core.frameStep(this.#h, changed, field);
    this.#field = field;
    return n;
  }

  /** Positive depth below the free surface in metres. Velocity and normal
   * are expressed in the rotating frame, as used by the hull solve. */
  cylinderWaterAt(x: number, y: number, z: number, motion: FrameMotion) {
    const field = frameField(motion);
    if (field.length === 15) field.push(0, 0, 0);
    return this.#core.channelSample(this.#h, x, y, z, field);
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

  /** Opt in before stepping. Disabled by default and after loading a save. */
  trackEngines(enabled: boolean): void {
    this.#core.trackEngines(this.#h, enabled);
  }

  /** A copy per thruster, or [] without a captured step. Start position (m),
   * delivered exhaust (N) after fuel and gimbal, and fuel used this tick. */
  engineBurns(): EngineBurn[] {
    return this.#core.engineBurns(this.#h);
  }

  /** Each tank's fuel in kg after the last step (plan 021). */
  tankFuel(): Float64Array {
    return this.#core.tankFuel(this.#h);
  }

  /** Whether a tank leaks or burns, from where, and what it has lost; null if `setTankFire` never tagged it. */
  tankFire(tank: number): TankFireState | null {
    return this.#core.tankFire(this.#h, tank);
  }

  /** Switches the stress estimate on or off (read-only; changes no hash, not recorded). */
  setEstimate(on: boolean): void {
    this.#core.setEstimate(this.#h, on);
  }

  /** How many aero elements the world holds. */
  get aeroCount(): number {
    return this.#core.aeroCount(this.#h);
  }

  /** What each aero element did in the last step (empty before any element exists). */
  aero(): AeroView {
    return this.#core.aero(this.#h);
  }

  /** Every node's temperature in K (a copy); empty until a heat command has run. */
  temperatures(): Float64Array {
    return this.#core.temperatures(this.#h);
  }

  /** Every beam's share of its cold strength, 1 cold to 0 melted (a copy); empty until a heat command has run. */
  beamStrengths(): Float64Array {
    return this.#core.beamStrengths(this.#h);
  }

  /**
   * Every beam's signed strain against the length it was built at, as of the last `snapshot` (a copy):
   * -0.1 is squashed a tenth shorter. Draw a squashed beam bent by this much.
   */
  beamStrains(): Float32Array {
    return this.#core.beamStrains(this.#h);
  }

  /** How many nodes are moving heat now: what a heat tick costs. */
  get hotCount(): number {
    return this.#core.hotCount(this.#h);
  }

  /** Ambient velocity in local world axes at the start of the next step, m/s. */
  windAt(x: number, y: number, z: number, motion?: Pick<FrameMotion, 'pivot' | 'cylinder'>): [number, number, number] {
    const wall = motion?.cylinder && [...motion.pivot, ...wallField(motion.cylinder)];
    return this.#core.windAt(this.#h, x, y, z, wall);
  }

  /** Density in kg/m³ at the same point and in the same frame as windAt. */
  airDensityAt(x: number, y: number, z: number, motion?: Pick<FrameMotion, 'pivot' | 'cylinder'>): number {
    const wall = motion?.cylinder && [...motion.pivot, ...wallField(motion.cylinder)];
    return this.#core.airDensityAt(this.#h, x, y, z, wall);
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
    this.#field = undefined;
  }

  /** The unchanged core save plus the motion used to establish current rests. */
  saveInFrame(): FrameSave {
    return { bytes: this.save(), field: this.#field?.slice() ?? null };
  }

  /** Restore the previous field so the next step still detects real changes.
   * Validate and copy before replacing either part of the running world. */
  loadInFrame(saved: FrameSave): void {
    const field = saved.field === null ? undefined : Array.from(saved.field);
    const cylinder = field && field[12] > 0 && Number.isInteger(field[14]) && field[14] >= 0 &&
      ((field.length === 15 && field[14] <= 3) || (field.length === 18 && field[17] >= 0 && field[14] <= 1));
    if (field && ((!cylinder && field.length !== 12) || !field.every(Number.isFinite))) {
      throw new RangeError('Invalid saved frame motion');
    }
    if (cylinder) this.#core.requireWallAir();
    this.load(saved.bytes);
    if (cylinder) this.#core.restoreWallAir(this.#h, [...field.slice(0, 3), ...field.slice(12, 15)]);
    this.#field = field;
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
