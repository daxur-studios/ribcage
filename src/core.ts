/**
 * Purpose: loads the Rust core (WebAssembly) and exposes its C-style boundary as typed methods.
 * Value: one place that knows the ABI (core/src/ffi.rs), so the rest of the host never touches raw
 * exports. Runs in Node and in the browser: it takes the module's bytes, not a file path.
 *
 * Memory rule: WebAssembly memory can move when it grows, so a view is made fresh from
 * `memory.buffer` for every read and never kept across a call into the core.
 */

import { COMMAND_BYTES, type CommandBatch } from './commands.ts';

/**
 * The ABI version this loader was written for (`ABI_VERSION` in core/src/ffi.rs). The split step
 * of phase 8.11 (`stepBegin` to `stepFinish`) only adds exports and changes no command, record or
 * hash, so it stays 24.
 */
export const ABI_VERSION = 73;

/** Last step, in thruster order. Exhaust points opposite to the push on
 * the craft. Nozzle position is meaningful only for nonzero output. */
export interface EngineBurn {
  nozzle: [number, number, number];
  exhaust: [number, number, number];
  fuelKg: number;
}

/** 32-bit floats per debug-view primitive (`RECORD_F32` in core/src/debug.rs): kind, category, a (3), b (3), radius, value, index, sub. */
export const DEBUG_RECORD_F32 = 12;

/** Debug-view category bits (`CAT_*` in core/src/debug.rs); record slot 1 holds the bit's index. Effects is the host's own. */
export const DEBUG = {
  colliders: 1 << 0,
  contacts: 1 << 1,
  joints: 1 << 2,
  sleep: 1 << 3,
  islands: 1 << 4,
  forces: 1 << 5,
  gravity: 1 << 6,
  groundPatch: 1 << 7,
  effects: 1 << 8,
  /** Every category the core writes. */
  core: 0xff,
} as const;

/** Debug-view primitive kinds (record slot 0). A line with a radius is a capsule. */
export const DEBUG_KIND = { line: 0, sphere: 1, circle: 2, arrow: 3 } as const;

/** Self-collision readouts (plan 016): see `Core.selfStats`. */
export interface SelfStats {
  impulse: number;
  pairs: number;
  filtered: number;
  active: number;
  foldCos: number;
}

/** The render origin of a plain cast (the world origin). */
const ZERO_ORIGIN = [0, 0, 0] as const;
const EMPTY_DEBUG = new Float32Array(0);

/** A host pointer inside the core (an integer to JavaScript). */
export type HostPtr = number;

interface Exports {
  rc_ruin_geometry(h: number): number;
  rc_debris_new(): number;
  rc_debris_gather(d: number, h: number, x: number, z: number, turn: number): void;
  rc_debris_solve(d: number): void;
  rc_debris_apply(d: number, h: number, plot: number): void;
  rc_debris_free(d: number): void;
  rc_ruin_step(h: number): number;
  rc_ruin_sleeping?(h: number): number;
  rc_ruin_hits_len(h: number): number;
  rc_fracture_wave(distance: number, strength: number): number;
  rc_support_new(count: number): number;
  rc_support_resolve(pointer: number, count: number): number;
  rc_support_free(pointer: number, count: number): void;
  memory: WebAssembly.Memory;
  rc_abi_version(): number;
  rc_host_new(): number;
  rc_bench_new(standard: number): number;
  rc_host_free(h: number): void;
  rc_add_node(h: number, x: number, y: number, z: number, invMass: number, radius: number): number;
  rc_add_beam(
    h: number,
    a: number,
    b: number,
    rest: number,
    compliance: number,
    damping: number,
    yieldStrain: number,
    breakStrain: number,
  ): number;
  rc_add_force(h: number, node: number, fx: number, fy: number, fz: number): void;
  rc_step(h: number): number;
  rc_air_regions_step?(h: number, previous: number): number;
  rc_air_regions_update?(h: number, mode: number): number;
  rc_air_can_jump?(h: number): number;
  rc_air_weather_limit?(h: number): bigint;
  rc_air_weather_update?(h: number, ticks: bigint, swept: number, restore: number): number;
  rc_parked_air_clear?(h: number, x: number, y: number, z: number, radius: number): number;
  rc_air_regions_swept?(h: number, swept: number): number;
  rc_wind_at(h: number, x: number, y: number, z: number): number;
  rc_temperature_ptr(h: number): number;
  rc_beam_strength_ptr(h: number): number;
  rc_hot_count(h: number): number;
  rc_tank_fire_ptr(h: number, tank: number): number;
  rc_channel_step?(h: number, changed: number, ...components: number[]): number;
  rc_channel_sample?(h: number, x: number, y: number, z: number, ...components: number[]): number;
  rc_river_speed?(speed: number, head: number, depth: number, gravity: number): number;
  rc_cylinder_step?(h: number, changed: number, ...components: number[]): number;
  rc_cylinder_wind_at?(h: number, ...components: number[]): number;
  rc_restore_air_wall?(h: number, ...components: number[]): void;
  rc_air_density_at?(h: number, ...components: number[]): number;
  rc_frame_step?(h: number, changed: number, ...components: number[]): number;
  rc_bench_step(h: number): number;
  rc_state_hash(h: number): bigint;
  rc_step_count(h: number): bigint;
  rc_node_count(h: number): number;
  rc_beam_count(h: number): number;
  rc_pos_ptr(h: number): number;
  rc_event_count(h: number): number;
  rc_events_ptr(h: number): number;
  rc_impact_count(h: number): number;
  rc_impacts_ptr(h: number): number;
  rc_splash_count(h: number): number;
  rc_splashes_ptr(h: number): number;
  rc_event_overflow(h: number): number;
  rc_set_event_floors(h: number, impactSpeed: number, impactImpulse: number, splashSpeed: number): void;
  rc_write_render(h: number, ox: number, oy: number, oz: number): number;
  rc_write_debug(h: number, mask: number, ox: number, oy: number, oz: number): number;
  rc_debug_ptr(h: number): number;
  rc_command_bytes(): number;
  rc_commands_reserve(h: number, count: number): number;
  rc_apply_commands(h: number): number;
  rc_results_ptr(h: number): number;
  rc_node_flags_ptr(h: number): number;
  rc_beam_flags_ptr(h: number): number;
  rc_write_beams(h: number): number;
  rc_beam_ratio_ptr(h: number): number;
  rc_beam_strain_ptr(h: number): number;
  rc_physics_hash(h: number): bigint;
  rc_segment_count(h: number): number;
  rc_seam_count(h: number): number;
  rc_node_segment_ptr(h: number): number;
  rc_segment_flags_ptr(h: number): number;
  rc_segment_parent_ptr(h: number): number;
  rc_segment_seam_ptr(h: number): number;
  rc_segment_mass_ptr(h: number): number;
  rc_seam_a_ptr(h: number): number;
  rc_seam_b_ptr(h: number): number;
  rc_seam_area_ptr(h: number): number;
  rc_seam_bending_ptr(h: number): number;
  rc_segment_props(h: number, segment: number): number;
  rc_body_slot_count(h: number): number;
  rc_body_flags_ptr(h: number): number;
  rc_body_centre_ptr(h: number): number;
  rc_body_rot_ptr(h: number): number;
  rc_body_vel_ptr(h: number): number;
  rc_body_omega_ptr(h: number): number;
  rc_body_mass_ptr(h: number): number;
  rc_node_body_ptr(h: number): number;
  rc_segment_body_ptr(h: number): number;
  rc_joint_count(h: number): number;
  rc_tank_count(h: number): number;
  rc_tank_fuel_ptr(h: number): number;
  rc_track_engines?(h: number, enabled: number): void;
  rc_burn_count?(h: number): number;
  rc_burn_ptr?(h: number): number;
  rc_joint_angle_ptr(h: number): number;
  rc_joint_torque_ptr(h: number): number;
  rc_joint_peak_ptr(h: number): number;
  rc_set_estimate(h: number, on: number): void;
  rc_est_seam_count(h: number): number;
  rc_est_seam_force_ptr(h: number): number;
  rc_est_seam_moment_ptr(h: number): number;
  rc_est_seam_centre_ptr(h: number): number;
  rc_est_seam_ratio_ptr(h: number): number;
  rc_est_seam_measured_ptr(h: number): number;
  rc_est_segment_ratio_ptr(h: number): number;
  rc_aero_count(h: number): number;
  rc_aero_force_ptr(h: number): number;
  rc_aero_flow_ptr(h: number): number;
  rc_sleep_segment_count(h: number): number;
  rc_sleep_asleep_ptr(h: number): number;
  rc_sleep_ratio_ptr(h: number): number;
  rc_sleep_flying_ptr(h: number): number;
  rc_sleep_check_count(h: number): number;
  rc_sleep_checks_ptr(h: number): number;
  rc_vessel_ids(h: number): number;
  rc_vessel_nodes(h: number): number;
  rc_vessel_segments(h: number): number;
  rc_vessel_props(h: number, vessel: number): number;
  rc_pack_count(h: number): number;
  rc_pack_ptr(h: number): number;
  rc_blast_count(h: number): number;
  rc_blast_ptr(h: number): number;
  rc_water_sample(h: number, x: number, z: number, depth: number): number;
  rc_prepare_terrain_mesh(h: number): number;
  rc_activate_terrain_mesh(h: number, ticket: number): number;
  rc_ground_sample(h: number, x: number, y: number, z: number): number;
  rc_compartment_flooded(h: number, index: number): number;
  rc_pressure_surface?(h: number, index: number): number;
  rc_pressure_load?(h: number, index: number, inside: number, outside: number): number;
  rc_pressure_load_liquid?(h: number, index: number, inside: number, outside: number, liquid: number): number;
  rc_water_drag_capped(h: number): number;
  rc_vessel_check_count(h: number): number;
  rc_vessel_checks_ptr(h: number): number;
  rc_deform_grid_ptr(h: number): number;
  rc_deform_grid_corner(h: number, axis: number): number;
  rc_ground_changed(h: number, which: number): number;
  rc_patch_heights_ptr(h: number): number;
  rc_patch_removed_ptr(h: number): number;
  rc_patch_compaction_ptr(h: number): number;
  rc_patch_corner(h: number, which: number): number;
  rc_erosion_count(h: number): number;
  rc_erosion_ptr(h: number): number;
  rc_step_begin(h: number): number;
  rc_island_weight(h: number, i: number): number;
  rc_island_solve_local(h: number, i: number): void;
  rc_island_pack(h: number, i: number): number;
  rc_packet_ptr(h: number): number;
  rc_inbox_reserve(h: number, len: number): number;
  rc_save(h: number): number;
  rc_save_ptr(h: number): number;
  rc_load(h: number): number;
  rc_task_run(h: number): number;
  rc_island_unpack(h: number, i: number): number;
  rc_step_finish(h: number): number;
  rc_step_abandon(h: number): void;
  rc_craft_pair_count(h: number): number;
  rc_craft_pairs(h: number): number;
  rc_self_impulse(h: number): number;
  rc_self_pair_count(h: number): number;
  rc_self_filtered_count(h: number): number;
  rc_self_active_nodes(h: number): number;
  rc_self_fold_cos(h: number): number;
}

/** Segments, seams and each node's segment, as copies (plan 005, phase 5.1). */
export interface SegmentView {
  /** Segment per node slot (`NO_SEGMENT` for none). */
  nodeSegment: Uint32Array;
  flags: Uint32Array;
  /** Parent segment per segment (`NO_SEGMENT` for a root). */
  parent: Uint32Array;
  /** Seam to the parent per segment (`NO_SEGMENT` for a root). */
  seam: Uint32Array;
  /** Stored mass per segment. */
  mass: Float64Array;
  /** Per seam: the parent segment, the child segment, axial area and bending section. */
  seamA: Uint32Array;
  seamB: Uint32Array;
  seamArea: Float64Array;
  seamBending: Float64Array;
}

/** Rigid bodies, as copies (plan 005, phase 5.2). A slot is numbered as its body's lowest segment. */
export interface BodyView {
  /** Flags per slot (`BODY_ALIVE`); empty until the first body is made. */
  flags: Uint32Array;
  /** Per slot, three numbers each: centre of mass, linear velocity, angular velocity (world frame). */
  centre: Float64Array;
  vel: Float64Array;
  omega: Float64Array;
  /** Per slot, four numbers `w x y z`: the rotation from the body frame to the world. */
  rot: Float64Array;
  mass: Float64Array;
  /** Body per node slot and per segment (`NO_BODY` for none). */
  nodeBody: Uint32Array;
  segmentBody: Uint32Array;
}

/** Joint outputs after the last step, one number per joint, as copies (plan 005, phase 5.5). */
export interface JointView {
  /** Angle about the hinge axis, radians from the pose the joint was added in, in (-pi, pi]. */
  angle: Float64Array;
  /** Drive torque in the last substep, newton-metres (zero for a free joint). */
  torque: Float64Array;
  /** Largest drive torque magnitude over the step's substeps; never above the cap. */
  peak: Float64Array;
}

/**
 * What each aero element did in the last step (plan 006, phase 6.12), as copies: per element the
 * force it applied (newtons) and the air velocity relative to it (m/s), three numbers each; zero
 * for an inert element. Read-only: it changes no hash.
 */
export interface AeroView {
  force: Float64Array;
  flow: Float64Array;
}

/**
 * The stress estimate after the last step (plan 005, phase 5.7), as copies. Empty arrays when
 * the estimate is off or no step has run with it on. Read-only: it changes no hash.
 */
export interface EstimateView {
  /** Per seam: force from the parent side on the child's subtree, newtons, x y z. */
  force: Float64Array;
  /** Per seam: the moment about `centre`, newton-metres, x y z. */
  moment: Float64Array;
  /** Per seam: where the moment is taken (mean of its beams' midpoints), x y z. */
  centre: Float64Array;
  /** Per seam: estimated worst |force| / yield force of its beams (0 with no beams). */
  ratio: Float64Array;
  /** Per seam: the solver's own worst |force| / yield force of the same beams (NaN if none solved). */
  measured: Float64Array;
  /** Per segment: worst estimated ratio over the seams it touches. */
  segment: Float64Array;
}

/** A segment's mass, centre and inertia from the current positions (`segment::SegmentProps`). */
export interface SegmentProps {
  mass: number;
  centre: [number, number, number];
  /** `[xx, yy, zz, xy, xz, yz]`, the products negated. */
  inertia: [number, number, number, number, number, number];
}

/** What one batch of commands did: a result per record and the number rejected. */
export interface ApplyResult {
  /** New index for an add, 1 for another accepted command, `REJECTED` for a rejected one. */
  results: Uint32Array;
  rejected: number;
}

/** Per-beam output for drawing (one entry per beam slot, live or not). */
export interface BeamView {
  /** Two node indices per beam. */
  ends: Uint32Array;
  /** Signed strain in units of the yield strain: 1 is at yield, negative is compression. */
  ratio: Float32Array;
  /** `BEAM_*` flags. */
  flags: Uint32Array;
}

export const BEAM_ALIVE = 1;
export const BEAM_BROKEN = 2;
export const BEAM_YIELDED = 4;

/**
 * Whether a beam still holds: alive and not broken. A broken beam keeps `BEAM_ALIVE` and gains
 * `BEAM_BROKEN`, so drawing every alive beam draws the broken ones too (a long line between the
 * two ends once the pieces fly apart). Draw and count beams with this.
 */
export function beamIsLive(flags: number): boolean {
  return (flags & BEAM_ALIVE) !== 0 && (flags & BEAM_BROKEN) === 0;
}
export const NODE_ALIVE = 1;
export const NODE_PINNED = 2;
export const NODE_FROZEN = 4;
/** Parked (ABI 37, plan 020, phase 20.3): its island is frozen at rest until woken. */
export const NODE_PARKED = 8;

/** One event record (`event::Event`: 24 bytes, little endian). */
export interface CoreEvent {
  kind: number;
  index: number;
  step: bigint;
  value: number;
}

export const EVENT_YIELD = 1;
export const EVENT_BREAK = 2;
export const EVENT_FREEZE = 3;
/** A sleeping segment woke (phase 5.8): `index` is the segment, `value` a `WAKE_*` reason. */
export const EVENT_WAKE = 4;
/** A segment went to sleep (phase 5.8): `index` is the segment, `value` its last reading. */
export const EVENT_SLEEP = 5;
/**
 * A new vessel split off (phase 5.10): `index` is its id, `value` the id it came from
 * (`NO_VESSEL` for a piece made only of nodes added since the last check). Its segments follow
 * as `EVENT_VESSEL_SEGMENT` records.
 */
export const EVENT_SPLIT = 6;
/** One segment of the vessel just split off: `index` is the segment, `value` the vessel's id. */
export const EVENT_VESSEL_SEGMENT = 7;
/** A compartment opened (phase 7.8): `index` is the compartment, `value` the area of its opening in m². */
export const EVENT_COMPARTMENT_BREACHED = 8;
/**
 * Two vessels began to touch (ABI 23): a craft pair between them was listed this step and none the
 * step before. `index` is the lower vessel id; `value` the higher. One per vessel pair, ascending.
 */
export const EVENT_CONTACT_BEGAN = 9;
/**
 * A joint's lock reached its break torque and let go (ABI 27): `index` is the joint, `value` its
 * break torque in newton-metres. After the island's beam events, ascending joint.
 */
export const EVENT_JOINT_BROKEN = 10;
/** An island parked (ABI 37): `index` its lowest movable node, `value` its movable node count. */
export const EVENT_PARK = 11;
/** A parked island woke (ABI 37): `index` its lowest movable node, `value` the wake reason. */
export const EVENT_UNPARK = 12;
/**
 * Two craft hit, or a craft hit the ground (ABI 40, plan 024): `index` is the row in this step's
 * impact table ({@link Core.impacts}), `value` its summed normal impulse in N·s.
 */
export const EVENT_IMPACT = 13;
/**
 * A vessel's nodes went into or out of the water fast (ABI 40): `index` is the row in this step's
 * splash table ({@link Core.splashes}), `value` the fastest speed through the surface in m/s,
 * positive entering, negative leaving.
 */
export const EVENT_SPLASH = 14;
/** Two vessels stopped touching (ABI 40): `index` the lower vessel id, `value` the higher. */
export const EVENT_CONTACT_ENDED = 15;
/**
 * A fed thruster ran dry (ABI 43, plan 021): `index` the thruster, `value` the share of that
 * step's fuel it still got (0 to below 1). Its throttle is zero from the next step.
 */
export const EVENT_FLAMEOUT = 16;
/**
 * A decoupler fired (ABI 45, plan 021, phase 21.3): `index` its break group, `value` the push
 * impulse in newton-seconds. First among the events of the step after the fire command.
 */
export const EVENT_STAGED = 17;
/**
 * A blast went off (ABI 55, plan 022, phases 22.1 and 22.2b): `index` its front's row in the step's
 * blast list (`Core.blasts`: centre, yield, radius, vessel, nodes reached and impulse given so far,
 * the front's radius), `value` the yield in kilograms of TNT. Once per blast, first among the
 * events of the step after the blast command; the row stays in the list while the front travels
 * (ABI 56).
 */
export const EVENT_EXPLOSION = 18;
/**
 * A character fell (ABI 42, plan 028): `index` the character, `value` its tilt in radians when the
 * assist gave up.
 */
export const EVENT_CHARACTER_FELL = 19;
/**
 * A character stood up again (ABI 45, plan 028, phase 28.1): a get-up ended upright within five
 * degrees. `index` the character, `value` its tilt in radians. Once per fall; a get-up that fails
 * and starts over sends none.
 */
export const EVENT_CHARACTER_STOOD = 20;
/**
 * A walking character's foot touched down (ABI 46, plan 028, phase 28.2). `index` the character,
 * `value` the leg (0 or 1 for a biped). Sent from the gait clock, so it is deterministic.
 */
export const EVENT_FOOTSTEP = 21;
/**
 * A character told to move has made no progress for two seconds (ABI 46, plan 028, phase 28.2).
 * `index` the character, `value` the distance it moved in that time, metres. Once until it moves again.
 */
export const EVENT_CHARACTER_STUCK = 22;
/**
 * A hurtable hinge went from healthy to hurt (ABI 50, plan 028, phase 28.5): its servo is weaker
 * and its limits wider. `index` the joint, `value` the pin force that did it, or the landing speed
 * when a hard landing hurt a leg.
 */
export const EVENT_JOINT_HURT = 23;
/** A hinge that could be hurt tore apart (ABI 50): sent beside `EVENT_JOINT_BROKEN`. `index` the joint, `value` the threshold. */
export const EVENT_LIMB_LOST = 24;
/** A character landed hard (ABI 50): once per fall. `index` the character, `value` its downward speed, m/s. */
export const EVENT_HARD_LANDING = 25;
/** A character took its seat in a rover (ABI 50). `index` is the character, `value` the seat node. */
export const EVENT_SEATED = 26;
/** A character left its seat, by impact or command (ABI 50). `index` is the character, `value` its speed just after. */
export const EVENT_EJECTED = 27;
/** A parachute stage began (ABI 52): one per `deployChute`. `index` is the chute, `value` the target fraction. */
export const EVENT_CHUTE_DEPLOYED = 28;
/**
 * The ground patch moved this step (ABI 53, plan 030): once per such step, only on a world that has
 * sent a surface load. `index` the step's erosion rows and `value` the mass eroded, kg (ABI 54;
 * both 0 when nothing eroded). `World.groundChanged()` gives the vertices, `World.erosion()` the rows.
 */
export const EVENT_GROUND_CHANGED = 29;
/**
 * A tagged tank ruptured (ABI 58, plan 022, phase 22.3): once per tank. `index` the tank, `value`
 * its yield in kg of TNT, 0 for a burst. A blast's `EVENT_EXPLOSION` follows in the same step.
 */
export const EVENT_TANK_RUPTURED = 30;
/**
 * Heat melted a beam (ABI 61, plan 035): `index` the beam, `value` its hotter end in K. Its own
 * `EVENT_BREAK` follows in the same step.
 */
export const EVENT_MELTED = 31;
/** A tank began to leak (ABI 64, plan 035, phase 35.2b): `index` the tank, `value` the hit's speed in m/s, 0 if no hit did it. */
export const EVENT_TANK_LEAK = 32;
/** A leaking tank caught fire: `index` the tank, `value` its hottest wall in K. */
export const EVENT_TANK_LIT = 33;
/** A tank fire went out: `index` the tank, `value` the fuel left in kg, 0 if it burned dry. */
export const EVENT_TANK_FIRE_OUT = 34;
/** A command took a whole vessel out of the world (ABI 65, plan 038, phase 38.3): `index` its id, never used again, `value` how many nodes went. */
export const EVENT_VESSEL_RETIRED = 35;
/** Vertices along a side of the ground patch (the flat deform grid or the planet patch). */
export const PATCH_SIDE = 128;
/** Patch vertices along a side of an erosion tile (1 m on the flat grid). */
export const EROSION_TILE_VERTICES = 4;
/** Bytes per erosion row (`surface_load::ErosionRow`). */
export const EROSION_ROW_BYTES = 80;

/**
 * One row of a step's erosion table (plan 030, phase 30.2): what one 1 m tile of the patch lost of
 * one material that step. Rows come in ascending `tileJ`, `tileI`, `material`, whatever the order
 * of the loads.
 */
export interface ErosionRow {
  /** The tile: patch vertices `4·tileI` to `4·tileI + 3` along `i`, likewise along `j`. */
  tileI: number;
  tileJ: number;
  /** The material row it eroded from. */
  material: number;
  /** How many of the tile's vertices lost it. */
  vertices: number;
  /** Kilograms removed: `volume · density`. */
  mass: number;
  /** Cubic metres removed: each vertex's depth times its ground area, summed. */
  volume: number;
  /** Volume-weighted place of the eroded vertices on the new surface, world frame: where debris starts. */
  point: { x: number; y: number; z: number };
  /** Unit direction of the tile's summed tangential stress, world frame; all zero when it cancels (throw radially). */
  throw: { x: number; y: number; z: number };
}

/**
 * The ground patch as a site to save (plan 030, phase 30.3): the flat deform grid's or the planet
 * patch's 128 by 128 vertices, `i + 128 j`. Every height is `base − removed − compaction` once the
 * world has sent a surface load, erosion or restore command; before that the depths read 0.
 */
export interface GroundPatch {
  /** The corner: `x0`, `z0` on the flat grid; `u0`, `v0` on the planet patch's face. */
  corner0: number;
  corner1: number;
  /** Vertex spacing: metres on the flat grid, face units on the planet. */
  spacing: number;
  /** The planet patch's face, 0 to 5; −1 for the flat grid. */
  face: number;
  /** Heights: metres on the flat grid, radial metres above the planet's radius on the planet. */
  heights: Float64Array;
  /** Metres eroded below the base. */
  removed: Float64Array;
  /** Metres compacted below `base − removed`. */
  compaction: Float64Array;
}

/** `CoreImpact.vesselB` of an impact with the ground (`hooks::GROUND`). */
export const IMPACT_GROUND = 0xffff_fffe;
/** `CoreImpact.material` of a craft-against-craft impact (`hooks::NO_MATERIAL`). */
export const IMPACT_NO_MATERIAL = 0xffff_ffff;

/** One row of the impact table (`hooks::Impact`, 64 bytes). */
export interface CoreImpact {
  /** The lower vessel (the only one for the ground). */
  vesselA: number;
  /** The higher vessel, or {@link IMPACT_GROUND}. */
  vesselB: number;
  /** The node on each side that took the most impulse (`nodeB` is `0xffffffff` for the ground). */
  nodeA: number;
  nodeB: number;
  /** Ground material, or {@link IMPACT_NO_MATERIAL}. */
  material: number;
  /** Contacts summed into the row. */
  contacts: number;
  /** Summed normal impulse, N·s. */
  impulse: number;
  /** Fastest closing speed at the step's start, m/s. */
  speed: number;
  /** Impulse-weighted mean place, as the step ended. */
  x: number;
  y: number;
  z: number;
}

/** One row of the splash table (`hooks::Splash`, 48 bytes). */
export interface CoreSplash {
  vessel: number;
  /** The node that crossed fastest, and how many crossed. */
  node: number;
  nodes: number;
  entering: boolean;
  /** Fastest speed through the surface relative to the water, m/s: positive entering. */
  speed: number;
  /** Mean place of the crossing nodes. */
  x: number;
  y: number;
  z: number;
}

/** No vessel: a dead node slot, a node added since the last check (`vessel::NO_VESSEL`). */
export const NO_VESSEL = 0xffff_ffff;
/** Wake reasons (`sleep::WAKE_*`). */
export const WAKE_CONTACT = 1;
export const WAKE_IMPACT = 2;
export const WAKE_THRUST = 3;
export const WAKE_JOINT = 4;
export const WAKE_ESTIMATE = 5;
export const WAKE_NEIGHBOUR = 6;
export const WAKE_OFF = 7;
/** An applied force on one of its nodes changed by more than the node's weight. */
export const WAKE_FORCE = 8;
/** Its vessel entered flight (plan 006, phase 6.7). */
export const WAKE_FLIGHT = 9;
/** A blast's front reached one of its nodes (ABI 55, plan 022, phase 22.1; each step it pushes, ABI 56); the rest of its craft wakes as neighbours. */
export const WAKE_BLAST = 14;
/** A change of spatial wind could move this parked group. */
export const WAKE_WIND = 15;
/** Heat left a beam close to failing under its load, or melted it (plan 035). */
export const WAKE_HEAT = 16;
/** One of its tanks began to leak (plan 035, phase 35.2b). */
export const WAKE_LEAK = 17;
/** It entered water while resting in flight (`setSleeping('coast')` or `'air'`, ABI 67, plan 040). */
export const WAKE_WATER = 18;

/** A tank's fire (`World.tankFire`). */
export interface TankFireState {
  state: 'whole' | 'leaking' | 'burning';
  /** The node it leaks from, or -1. */
  node: number;
  /** Fuel gone through the leak so far, kg, and how much of that burned. */
  lost: number;
  burned: number;
}

/** Numbers per row of the core's blast list (`blast::BLAST_ROW`, ABI 56). */
export const BLAST_REALS = 14;

/**
 * One blast front live in the last step (ABI 56): a blast's front travels out from its centre and
 * keeps a row each step until every node it reached has taken its whole impulse. An
 * `EVENT_EXPLOSION`'s `index` is its row in the step the blast starts.
 */
export interface CoreBlast {
  /** The centre, metres. */
  x: number;
  y: number;
  z: number;
  /** The yield, kilograms of TNT. */
  yieldKg: number;
  /** The cut-off radius it was sent with, metres. */
  radius: number;
  /** The vessel it came from, or 0xFFFFFFFF for none. */
  vessel: number;
  /** Nodes that have taken some of their impulse so far. */
  nodes: number;
  /** Impulses whose speed change was clipped to the max speed, so far. */
  clipped: number;
  /** The impulse given so far, summed over the nodes, newton-seconds. */
  impulse: [number, number, number];
  /** The sum of the sizes of the impulse given so far, newton-seconds. */
  impulseSize: number;
  /** The front's radius at the end of the step, metres, at most its reach (the cut-off radius or 40 m per cube root of a kilogram). */
  front: number;
  /** The time since the blast at the end of the step, seconds. */
  time: number;
}

/** One switch pass of the last step (`sleep::SwitchCheck`): totals before and after. */
export interface SwitchCheck {
  /** 1 a wake pass, 2 a sleep pass, 3 a body division at a split (phase 5.10). */
  kind: number;
  momentumBefore: [number, number, number];
  spinBefore: [number, number, number];
  energyBefore: number;
  momentumAfter: [number, number, number];
  spinAfter: [number, number, number];
  energyAfter: number;
}

/** Vessels now, as copies (phase 5.10). Every node and segment is in vessel 0 before the first split. */
export interface VesselView {
  /** Ids handed out so far: one more than the highest. */
  ids: number;
  /** Vessel per node slot (`NO_VESSEL` for a dead slot). */
  nodeVessel: Uint32Array;
  /** Vessel per segment (`NO_VESSEL` for a segment with no live node). */
  segmentVessel: Uint32Array;
  /** The last step's body division (kind 3), if it divided any body. */
  checks: SwitchCheck[];
}

/** One vessel now: mass in kg, momentum, and angular momentum about the origin. */
/** The water at one place: surface height, unit normal and orbital velocity (height NaN with no water). */
export interface WaterSample {
  height: number;
  normal: [number, number, number];
  velocity: [number, number, number];
}

export interface VesselProps {
  mass: number;
  momentum: [number, number, number];
  spin: [number, number, number];
}

/**
 * A packed vessel's rigid state as it packed (plan 025, phase 25.4): its lowest node (pass it to
 * `unpackVessel`), vessel id, mass (kg), centre of mass (m), velocity (m/s), spin (rad/s) and
 * inertia about the centre in the world frame at pack, `[xx, yy, zz, xy, xz, yz]` (kg m²).
 */
export interface PackedVessel {
  node: number;
  vessel: number;
  mass: number;
  centre: [number, number, number];
  velocity: [number, number, number];
  spin: [number, number, number];
  inertia: [number, number, number, number, number, number];
}

/** Numbers per record in the core's packed list. */
export const PACK_REALS = 18;

/** Numbers per pair in the core's craft pair read: kind, a, b, gap, then the two points. */
export const CRAFT_PAIR_REALS = 10;
/** Craft pair kinds (`core/src/collide.rs`): node against node, node against beam, beam against beam. */
export const PAIR_SPHERE_SPHERE = 0;
export const PAIR_SPHERE_CAPSULE = 1;
export const PAIR_CAPSULE_CAPSULE = 2;

/**
 * The last contact search's craft pairs (the step's, after a step), as copies in the core's order
 * (sorted by kind, a, b; phase 8.12a). Pair `i` is `kind[i]`, features `a[i]` and `b[i]` (node or
 * beam indices as the kind says), `gap[i]` metres between the surfaces, and the nearest points of
 * the two features' centre lines, `pa`/`pb` at `3 i`, all at the step's start.
 */
export interface CraftPairView {
  kind: Uint32Array;
  a: Uint32Array;
  b: Uint32Array;
  gap: Float64Array;
  pa: Float64Array;
  pb: Float64Array;
}

/** The sleep state after the last step, as copies (phase 5.8). Empty before sleeping ran. */
export interface SleepView {
  /** Per segment: 1 when asleep. */
  asleep: Uint32Array;
  /** Per segment: the last reading as a fraction of yield (measured live, estimated rigid). */
  ratio: Float64Array;
  /** Per segment: 1 while its vessel is in flight (plan 006, phase 6.7). */
  flying: Uint32Array;
  checks: SwitchCheck[];
}

const EVENT_BYTES = 24;
const IMPACT_BYTES = 64;
const SPLASH_BYTES = 48;

export class Core {
  readonly #x: Exports;

  private constructor(x: Exports) {
    this.#x = x;
  }

  /** Compiles and starts the core from the bytes of `beam_core.wasm`. */
  static async load(bytes: BufferSource): Promise<Core> {
    // The module imports nothing (checked by test/wasm.test.ts), so the import object is empty.
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return Core.#start(instance);
  }

  /** Starts the core from a compiled module (a worker is sent the module, not the bytes). */
  static async instantiate(module: WebAssembly.Module): Promise<Core> {
    return Core.#start(await WebAssembly.instantiate(module, {}));
  }

  static #start(instance: WebAssembly.Instance): Core {
    const x = instance.exports as unknown as Exports;
    const version = x.rc_abi_version();
    if (version !== ABI_VERSION) {
      throw new Error(`core ABI version ${version}, loader expects ${ABI_VERSION}: rebuild the wasm`);
    }
    if (x.rc_command_bytes() !== COMMAND_BYTES) {
      throw new Error(`core command record is ${x.rc_command_bytes()} bytes, loader expects ${COMMAND_BYTES}`);
    }
    return new Core(x);
  }

  /** Size of the module's linear memory in bytes (grows as scenes grow). */
  get memoryBytes(): number {
    return this.#x.memory.buffer.byteLength;
  }

  fractureWave(distance: number, blast: CoreBlast): number {
    return distance <= blast.radius ? this.#x.rc_fracture_wave(distance, blast.yieldKg) : 0;
  }

  /** Check one damaged structure, in place. Rows are defined in core/src/fracture.rs. */
  resolveSupports(rows: Uint32Array): void {
    const count = rows.length / 8;
    if (!Number.isInteger(count) || !count || count > 4096) throw new RangeError('Invalid support count');
    const x = this.#x;
    const p = x.rc_support_new(count);
    try {
      new Uint32Array(x.memory.buffer, p, rows.length).set(rows);
      if (!x.rc_support_resolve(p, count)) throw new Error('Invalid support graph');
      rows.set(new Uint32Array(x.memory.buffer, p, rows.length));
    } finally {
      x.rc_support_free(p, count);
    }
  }

  /** Optional geometry for an isolated ruin, rebuilt after each topology change. */
  ruinGeometry(h: HostPtr, loops: Uint32Array): void {
    this.#inbox(h, new Uint8Array(loops.buffer,loops.byteOffset,loops.byteLength));
    if (!this.#x.rc_ruin_geometry(h)) throw new Error('Invalid ruin geometry');
  }

  ruinStep(h: HostPtr): number {
    return this.#x.rc_ruin_step(h);
  }

  ruinSleeping(h: HostPtr): number {
    return this.#x.rc_ruin_sleeping?.(h) ?? 0;
  }

  /** One shared tick for loose sections before each plot solves its fixed contacts. */
  debrisContacts(plots: {host:HostPtr; x:number; z:number; turn:boolean}[]) {
    const x = this.#x, d = x.rc_debris_new();
    try {
      for (const plot of plots) x.rc_debris_gather(d,plot.host,plot.x,plot.z,+plot.turn);
      x.rc_debris_solve(d);
      plots.forEach(({host},i)=>x.rc_debris_apply(d,host,i));
    } finally { x.rc_debris_free(d); }
  }

  /** Solved falling-piece contacts from the last local step. Read before
   * another packet is packed or geometry is rebuilt. */
  ruinHits(h: HostPtr) {
    const x = this.#x, len = x.rc_ruin_hits_len(h);
    if (!len) return;
    const data = new DataView(x.memory.buffer,x.rc_packet_ptr(h),len);
    const hits = [];
    for (let k=0;k<len;k+=72) {
      const v = (i:number): [number,number,number] =>
        [data.getFloat64(i,true),data.getFloat64(i+8,true),data.getFloat64(i+16,true)];
      hits.push({node:data.getUint32(k,true),fixed:data.getUint32(k+4,true),
        impulse:data.getFloat64(k+8,true),speed:data.getFloat64(k+16,true),
        point:v(k+24),normal:v(k+48)});
    }
    return hits;
  }

  hostNew(): HostPtr {
    return this.#x.rc_host_new();
  }

  /** The benchmark scene: `standard` is the reported 11,136-beam scene, otherwise the small one. */
  benchNew(standard: boolean): HostPtr {
    return this.#x.rc_bench_new(standard ? 1 : 0);
  }

  hostFree(h: HostPtr): void {
    this.#x.rc_host_free(h);
  }

  addNode(h: HostPtr, x: number, y: number, z: number, invMass: number, radius: number): number {
    return this.#x.rc_add_node(h, x, y, z, invMass, radius);
  }

  addBeam(
    h: HostPtr,
    a: number,
    b: number,
    spec: { rest: number; compliance: number; damping: number; yieldStrain: number; breakStrain: number },
  ): number {
    return this.#x.rc_add_beam(h, a, b, spec.rest, spec.compliance, spec.damping, spec.yieldStrain, spec.breakStrain);
  }

  addForce(h: HostPtr, node: number, fx: number, fy: number, fz: number): void {
    this.#x.rc_add_force(h, node, fx, fy, fz);
  }

  /** One fixed 60 Hz step; returns the largest substep count any island used. */
  step(h: HostPtr): number {
    return this.#x.rc_step(h);
  }

  /** Experimental single-host step. The caller owns both climate samples. */
  airRegionsStep(h: HostPtr, rows: Float64Array, previous: number): number {
    if (!this.#x.rc_air_regions_step) throw new Error('Rebuild the core for regional air');
    if (!Number.isInteger(previous) || previous < 0 || previous > 32 || rows.length > 9 * 64) {
      throw new RangeError('Invalid air region count');
    }
    this.#inbox(h, new Uint8Array(rows.buffer, rows.byteOffset, rows.byteLength));
    const n = this.#x.rc_air_regions_step(h, previous);
    if (n === -1) throw new RangeError('Invalid air regions or incompatible frame, heat or fire');
    return n;
  }

  requireRegionalAir(): void {
    if (!this.#x.rc_air_regions_update) throw new Error('Rebuild the core for blended air regions');
  }

  /** The host still sets the deadline for non-physics events. */
  airCanJump(h: HostPtr): boolean {
    if (!this.#x.rc_air_can_jump) throw new Error('Rebuild the core for storm forecasts');
    return this.#x.rc_air_can_jump(h) === 1;
  }

  requireWeatherWarp(): void {
    if (!this.#x.rc_air_weather_limit || !this.#x.rc_air_weather_update) {
      throw new Error('Rebuild the core for local weather warp');
    }
  }

  /** Upper bound on skipped ticks, capped at the host's exact date range. */
  weatherLimit(h: HostPtr): number {
    this.requireWeatherWarp();
    // Wasm exposes i64 results as signed, including the open-ended u64 horizon.
    const limit = BigInt.asUintN(64, this.#x.rc_air_weather_limit!(h));
    return Math.min(Number.MAX_SAFE_INTEGER, Number(limit));
  }

  /** Older builds conservatively step through moving regional air. */
  parkedAirClear(h: HostPtr, x: number, y: number, z: number, radius: number): boolean {
    return this.#x.rc_parked_air_clear?.(h, x, y, z, radius) === 1;
  }

  /** The regional driver restores its last input alongside the world. */
  updateAirRegions(h: HostPtr, rows: Float64Array, mode: 'step' | 'restore' | 'jump', swept = 0, weatherTicks = 0): number {
    this.requireRegionalAir();
    if (rows.length % 10 || rows.length > 320) throw new RangeError('Invalid air region count');
    if (swept && (!this.#x.rc_air_regions_swept || mode === 'restore')) throw new Error('Unsupported storm sweep');
    if (weatherTicks !== 0) {
      this.requireWeatherWarp();
      if (!Number.isSafeInteger(weatherTicks) || weatherTicks < 0 || mode === 'step') throw new RangeError('Invalid weather ticks');
    }
    this.#inbox(h, new Uint8Array(rows.buffer, rows.byteOffset, rows.byteLength));
    const n = weatherTicks ? this.#x.rc_air_weather_update!(h, BigInt(weatherTicks), swept, Number(mode === 'restore'))
      : swept ? this.#x.rc_air_regions_swept!(h, swept)
      : this.#x.rc_air_regions_update!(h, mode === 'restore' ? 1 : mode === 'jump' ? 2 : 0);
    if (n === -1) throw new RangeError('Invalid regions, local weather during a jump, or incompatible frame, heat or fire');
    return n;
  }

  /** A copy of every node's temperature in K; empty until a heat command has run. */
  temperatures(h: HostPtr): Float64Array {
    const ptr = this.#x.rc_temperature_ptr(h);
    return ptr === 0 ? new Float64Array(0) : new Float64Array(this.#x.memory.buffer, ptr, this.#x.rc_node_count(h)).slice();
  }

  /** A copy of every beam's share of its cold strength, 0 once melted; empty until a heat command has run. */
  beamStrengths(h: HostPtr): Float64Array {
    const ptr = this.#x.rc_beam_strength_ptr(h);
    return ptr === 0 ? new Float64Array(0) : new Float64Array(this.#x.memory.buffer, ptr, this.#x.rc_beam_count(h)).slice();
  }

  /** Nodes moving heat now. */
  hotCount(h: HostPtr): number {
    return this.#x.rc_hot_count(h);
  }

  /** A tank's fire, or null for a tank `setTankFire` never tagged. */
  tankFire(h: HostPtr, tank: number): TankFireState | null {
    const ptr = this.#x.rc_tank_fire_ptr(h, tank);
    if (ptr === 0) return null;
    const [state, node, lost, burned] = new Float64Array(this.#x.memory.buffer, ptr, 4) as unknown as [number, number, number, number];
    return { state: state === 2 ? 'burning' : state === 1 ? 'leaking' : 'whole', node, lost, burned };
  }

  /** Ambient velocity in world axes for the upcoming tick, m/s. */
  windAt(h: HostPtr, x: number, y: number, z: number, wall?: readonly number[]): [number, number, number] {
    if (![x, y, z].every(Number.isFinite)) throw new RangeError('Invalid wind probe position');
    if (wall && (wall.length !== 6 || !wall.every(Number.isFinite) || wall[3] <= 0))
      throw new RangeError('Invalid wind cylinder');
    if (wall) this.requireWallAir();
    const ptr = wall ? this.#x.rc_cylinder_wind_at!(h, x, y, z, ...wall) : this.#x.rc_wind_at(h, x, y, z);
    if (!ptr) throw new Error('Cylindrical wind requires a frame without a planet');
    const v = new Float64Array(this.#x.memory.buffer, ptr, 3);
    return [v[0]!, v[1]!, v[2]!];
  }

  requireWallAir(): void {
    if (!this.#x.rc_restore_air_wall || !this.#x.rc_cylinder_wind_at)
      throw new Error('Rebuild the core for cylindrical wind');
  }

  restoreWallAir(h: HostPtr, wall: readonly number[]): void {
    this.#x.rc_restore_air_wall!(h, ...wall);
  }

  airDensityAt(h: HostPtr, x: number, y: number, z: number, wall?: readonly number[]): number {
    if (!this.#x.rc_air_density_at) throw new Error('Rebuild the core for local air density');
    const patch = wall ?? [0, 0, 0, 0, 0, 0];
    if (patch.length !== 6 || ![x, y, z, ...patch].every(Number.isFinite) || (wall && patch[3] <= 0))
      throw new RangeError('Invalid air probe');
    const density = this.#x.rc_air_density_at(h, x, y, z, ...patch);
    if (Number.isNaN(density)) throw new Error('Cylindrical air requires a frame without a planet');
    return density;
  }

  /** One 30 Hz virtual pipe update of a uniform reach. Head is the
   * maintained drop per metre. Input and result are in m/s. */
  riverSpeed(speed: number, head: number, depth: number, gravity = 9.81): number {
    if (!this.#x.rc_river_speed) throw new Error('Rebuild the core for river flow');
    if (![speed, head, depth, gravity].every(Number.isFinite) ||
        !(depth > 0) || gravity < 0) throw new RangeError('Invalid river inputs');
    return this.#x.rc_river_speed(speed, head, depth, gravity);
  }

  channelSample(h: HostPtr, x: number, y: number, z: number, field: readonly number[]) {
    if (!this.#x.rc_channel_sample) throw new Error('Rebuild the core for cylinder water');
    if (field.length !== 18 || ![x, y, z, ...field].every(Number.isFinite)) throw new RangeError('Invalid channel');
    const ptr = this.#x.rc_channel_sample(h, x, y, z, ...field);
    if (!ptr) throw new Error('Expected cylinder water with steady spin and no waves');
    const s = new Float64Array(this.#x.memory.buffer, ptr, 7);
    return { depth: s[0]!, normal: [s[1]!, s[2]!, s[3]!] as const, velocity: [s[4]!, s[5]!, s[6]!] as const };
  }

  /** Local pivot, residual gravity, angular velocity and angular acceleration, xyz each. */
  frameStep(h: HostPtr, changed: boolean, field: readonly number[]): number {
    if (!this.#x.rc_frame_step) throw new Error('Rebuild the core for moving frames');
    if (!field.every(Number.isFinite)) throw new RangeError('Invalid frame motion');
    if (field.length === 18 && field[12] > 0) {
      this.requireWallAir();
      if (!this.#x.rc_channel_step) throw new Error('Rebuild the core for cylinder water');
      const n = this.#x.rc_channel_step(h, Number(changed), ...field);
      if (n === -1) throw new Error('Expected steady cylinder spin without waves or planet');
      return n;
    }
    if (field.length === 15 && field[12] > 0) {
      this.requireWallAir();
      if (!this.#x.rc_cylinder_step) throw new Error('Rebuild the core for cylindrical wind');
      const n = this.#x.rc_cylinder_step(h, Number(changed), ...field);
      if (n === -1) throw new Error('Unsupported cylinder water or planet');
      return n;
    }
    if (field.length !== 12) throw new RangeError('Invalid frame motion');
    return this.#x.rc_frame_step(h, Number(changed), ...field);
  }

  /** The benchmark scene's gust, then one step. */
  benchStep(h: HostPtr): number {
    return this.#x.rc_bench_step(h);
  }

  stateHash(h: HostPtr): bigint {
    // i64 comes back signed; the hash is an unsigned 64-bit value.
    return BigInt.asUintN(64, this.#x.rc_state_hash(h));
  }

  /** The state hash without the segment section (equal to `stateHash` until a segment exists). */
  physicsHash(h: HostPtr): bigint {
    return BigInt.asUintN(64, this.#x.rc_physics_hash(h));
  }

  stepCount(h: HostPtr): bigint {
    return BigInt.asUintN(64, this.#x.rc_step_count(h));
  }

  nodeCount(h: HostPtr): number {
    return this.#x.rc_node_count(h);
  }

  beamCount(h: HostPtr): number {
    return this.#x.rc_beam_count(h);
  }

  /** A copy of the node positions at full precision, three numbers per node. */
  positions(h: HostPtr): Float64Array {
    const n = this.#x.rc_node_count(h) * 3;
    const ptr = this.#x.rc_pos_ptr(h);
    return new Float64Array(this.#x.memory.buffer, ptr, n).slice();
  }

  /**
   * A copy of the render buffer: positions relative to the render origin `origin` (ABI 31), taken in
   * 64 bits and then rounded to 32-bit floats, three per node. Call once per frame. The origin is the
   * host's (`renderOriginFor` in `src/render-origin.ts`); zero, the default, is the plain cast.
   */
  render(h: HostPtr, origin: readonly [number, number, number] = ZERO_ORIGIN): Float32Array {
    const n = this.#x.rc_node_count(h) * 3;
    const ptr = this.#x.rc_write_render(h, origin[0], origin[1], origin[2]);
    return new Float32Array(this.#x.memory.buffer, ptr, n).slice();
  }

  /**
   * The debug view's primitives (ABI 39, plan 026): what the physics sees for the categories in
   * `mask` (`DEBUG`, the bits of core/src/debug.rs), `DEBUG_RECORD_F32`
   * 32-bit floats each, points relative to `origin` as `render`. Reads the world only: no mask
   * changes the hash. The forces bit asks the next steps to keep their forces; mask 0 writes
   * nothing and stops that. Call once per frame, after the step.
   */
  writeDebug(h: HostPtr, mask: number, origin: readonly [number, number, number] = ZERO_ORIGIN): Float32Array {
    const n = this.#x.rc_write_debug(h, mask >>> 0, origin[0], origin[1], origin[2]);
    if (n === 0) return new Float32Array(0);
    return new Float32Array(this.#x.memory.buffer, this.#x.rc_debug_ptr(h), n * DEBUG_RECORD_F32).slice();
  }

  /**
   * As {@link writeDebug}, but returns a view onto the core's own buffer in wasm memory, with no
   * copy. The view is valid only until the next call into the core (a step, a command batch or
   * another debug write may overwrite it, and growing wasm memory detaches it): read it at once
   * and keep nothing. The same view object is returned while the memory, the buffer's address and
   * the record count stay the same, so a steady scene allocates nothing per frame. Mask 0 (or no
   * core category) returns an empty view.
   */
  writeDebugView(h: HostPtr, mask: number, origin: readonly [number, number, number] = ZERO_ORIGIN): Float32Array {
    const n = this.#x.rc_write_debug(h, mask >>> 0, origin[0], origin[1], origin[2]);
    if (n === 0) return EMPTY_DEBUG;
    const buffer = this.#x.memory.buffer;
    const ptr = this.#x.rc_debug_ptr(h);
    const v = this.#debugView;
    if (v !== null && v.buffer === buffer && v.byteOffset === ptr && v.length === n * DEBUG_RECORD_F32) return v;
    return (this.#debugView = new Float32Array(buffer, ptr, n * DEBUG_RECORD_F32));
  }

  #debugView: Float32Array | null = null;

  /** The events of the last step, in the core's order. */
  events(h: HostPtr): CoreEvent[] {
    const n = this.#x.rc_event_count(h);
    const ptr = this.#x.rc_events_ptr(h);
    const view = new DataView(this.#x.memory.buffer, ptr, n * EVENT_BYTES);
    const out: CoreEvent[] = [];
    for (let i = 0; i < n; i++) {
      const o = i * EVENT_BYTES;
      out.push({
        kind: view.getUint32(o, true),
        index: view.getUint32(o + 4, true),
        step: view.getBigUint64(o + 8, true),
        value: view.getFloat64(o + 16, true),
      });
    }
    return out;
  }

  /** The blast fronts live in the last step (ABI 56); an `EVENT_EXPLOSION`'s `index` is its row. */
  blasts(h: HostPtr): CoreBlast[] {
    const n = this.#x.rc_blast_count(h);
    const v = new Float64Array(this.#x.memory.buffer, this.#x.rc_blast_ptr(h), n * BLAST_REALS);
    const out: CoreBlast[] = [];
    for (let i = 0; i < n; i++) {
      const o = i * BLAST_REALS;
      out.push({
        x: v[o], y: v[o + 1], z: v[o + 2], yieldKg: v[o + 3], radius: v[o + 4], vessel: v[o + 5],
        nodes: v[o + 6], clipped: v[o + 7], impulse: [v[o + 8], v[o + 9], v[o + 10]], impulseSize: v[o + 11],
        front: v[o + 12], time: v[o + 13],
      });
    }
    return out;
  }

  /** The last step's impact table (ABI 40); an `EVENT_IMPACT`'s `index` is its row. */
  impacts(h: HostPtr): CoreImpact[] {
    const n = this.#x.rc_impact_count(h);
    const view = new DataView(this.#x.memory.buffer, this.#x.rc_impacts_ptr(h), n * IMPACT_BYTES);
    const out: CoreImpact[] = [];
    for (let i = 0; i < n; i++) {
      const o = i * IMPACT_BYTES;
      out.push({
        vesselA: view.getUint32(o, true),
        vesselB: view.getUint32(o + 4, true),
        nodeA: view.getUint32(o + 8, true),
        nodeB: view.getUint32(o + 12, true),
        material: view.getUint32(o + 16, true),
        contacts: view.getUint32(o + 20, true),
        impulse: view.getFloat64(o + 24, true),
        speed: view.getFloat64(o + 32, true),
        x: view.getFloat64(o + 40, true),
        y: view.getFloat64(o + 48, true),
        z: view.getFloat64(o + 56, true),
      });
    }
    return out;
  }

  /** The last step's splash table (ABI 40); an `EVENT_SPLASH`'s `index` is its row. */
  splashes(h: HostPtr): CoreSplash[] {
    const n = this.#x.rc_splash_count(h);
    const view = new DataView(this.#x.memory.buffer, this.#x.rc_splashes_ptr(h), n * SPLASH_BYTES);
    const out: CoreSplash[] = [];
    for (let i = 0; i < n; i++) {
      const o = i * SPLASH_BYTES;
      out.push({
        vessel: view.getUint32(o, true),
        node: view.getUint32(o + 4, true),
        nodes: view.getUint32(o + 8, true),
        entering: view.getUint32(o + 12, true) !== 0,
        speed: view.getFloat64(o + 16, true),
        x: view.getFloat64(o + 24, true),
        y: view.getFloat64(o + 32, true),
        z: view.getFloat64(o + 40, true),
      });
    }
    return out;
  }

  // Live views (plan 024, phase 24.2), for `src/events.ts`. Each is a view onto the core's own
  // buffer in wasm memory, not a copy: valid only until the next call into the core (any fill or
  // step may overwrite it, and growing memory detaches it). The same view object comes back while
  // the memory, address and length stay the same, so a steady scene allocates nothing per step.

  /** The last step's event records, 24 bytes each (live view). */
  eventsView(h: HostPtr): DataView {
    return this.#bytes(0, this.#x.rc_events_ptr(h), this.#x.rc_event_count(h) * EVENT_BYTES);
  }

  /** The last step's impact table, 64 bytes a row (live view). */
  impactsView(h: HostPtr): DataView {
    return this.#bytes(1, this.#x.rc_impacts_ptr(h), this.#x.rc_impact_count(h) * IMPACT_BYTES);
  }

  /** The blast fronts live in the last step, {@link BLAST_REALS} f64s a row (live view, ABI 56). */
  blastsView(h: HostPtr): DataView {
    return this.#bytes(3, this.#x.rc_blast_ptr(h), this.#x.rc_blast_count(h) * BLAST_REALS * 8);
  }

  /** The last step's splash table, 48 bytes a row (live view). */
  splashesView(h: HostPtr): DataView {
    return this.#bytes(2, this.#x.rc_splashes_ptr(h), this.#x.rc_splash_count(h) * SPLASH_BYTES);
  }

  /** Node positions, three per node slot (live view). */
  positionsView(h: HostPtr): Float64Array {
    const n = this.#x.rc_node_count(h) * 3;
    const ptr = this.#x.rc_pos_ptr(h);
    const buf = this.#x.memory.buffer;
    const v = this.#f64View;
    if (v !== null && v.buffer === buf && v.byteOffset === ptr && v.length === n) return v;
    return (this.#f64View = new Float64Array(buf, ptr, n));
  }

  /** Beam ends, two per beam slot (live view). Fills a buffer: O(beams), may grow memory. */
  beamEndsView(h: HostPtr): Uint32Array {
    const ptr = this.#x.rc_write_beams(h);
    return this.#u32(0, ptr, this.#x.rc_beam_count(h) * 2);
  }

  /**
   * Vessel per node slot (live view). Fills a buffer: O(nodes), may grow memory. Shares that buffer
   * with {@link segmentVesselView}: calling one overwrites what the other returned.
   */
  nodeVesselView(h: HostPtr): Uint32Array {
    const ptr = this.#x.rc_vessel_nodes(h);
    return this.#u32(1, ptr, this.#x.rc_node_count(h));
  }

  /** Vessel per segment (live view); shares its buffer with {@link nodeVesselView}. */
  segmentVesselView(h: HostPtr): Uint32Array {
    const ptr = this.#x.rc_vessel_segments(h);
    return this.#u32(2, ptr, this.#x.rc_segment_count(h));
  }

  #byteViews: (DataView | null)[] = [null, null, null, null];
  #u32Views: (Uint32Array | null)[] = [null, null, null];
  #f64View: Float64Array | null = null;

  #bytes(slot: number, ptr: number, len: number): DataView {
    const buf = this.#x.memory.buffer;
    const v = this.#byteViews[slot];
    if (v !== null && v.buffer === buf && v.byteOffset === ptr && v.byteLength === len) return v;
    return (this.#byteViews[slot] = new DataView(buf, ptr, len));
  }

  #u32(slot: number, ptr: number, len: number): Uint32Array {
    const buf = this.#x.memory.buffer;
    const v = this.#u32Views[slot];
    if (v !== null && v.buffer === buf && v.byteOffset === ptr && v.length === len) return v;
    return (this.#u32Views[slot] = new Uint32Array(buf, ptr, len));
  }

  /** Impacts and splashes the last step dropped past the core's caps (256 each). */
  eventOverflow(h: HostPtr): number {
    return this.#x.rc_event_overflow(h);
  }

  /**
   * Sets the event floors (ABI 40): the closing speed a contact needs to count toward an impact
   * (m/s, default 1), the summed impulse an impact needs (N·s, default 0) and the speed through
   * the water a splash needs (m/s, default 1). A negative value keeps the current one. Events only:
   * in no hash and not recorded, so a replay that wants the same events sets the same floors.
   */
  setEventFloors(h: HostPtr, impactSpeed = -1, impactImpulse = -1, splashSpeed = -1): void {
    this.#x.rc_set_event_floors(h, impactSpeed, impactImpulse, splashSpeed);
  }

  /**
   * Applies a batch of commands in order (rule 8). Call before the step, never during one.
   * An empty batch is a no-op.
   */
  applyCommands(h: HostPtr, batch: CommandBatch): ApplyResult {
    const n = batch.count;
    if (n === 0) return { results: new Uint32Array(0), rejected: 0 };
    // Reserve first (it can grow memory), then take a fresh view to copy the bytes in.
    const ptr = this.#x.rc_commands_reserve(h, n);
    new Uint8Array(this.#x.memory.buffer, ptr, n * COMMAND_BYTES).set(batch.bytes);
    const rejected = this.#x.rc_apply_commands(h);
    const results = new Uint32Array(this.#x.memory.buffer, this.#x.rc_results_ptr(h), n).slice();
    return { results, rejected };
  }

  /** Beam ends, strain ratios and flags, as copies. Call once per rendered frame. */
  beams(h: HostPtr): BeamView {
    const n = this.#x.rc_beam_count(h);
    const endsPtr = this.#x.rc_write_beams(h);
    const ratioPtr = this.#x.rc_beam_ratio_ptr(h);
    const flagsPtr = this.#x.rc_beam_flags_ptr(h);
    const mem = this.#x.memory.buffer;
    return {
      ends: new Uint32Array(mem, endsPtr, n * 2).slice(),
      ratio: new Float32Array(mem, ratioPtr, n).slice(),
      flags: new Uint32Array(mem, flagsPtr, n).slice(),
    };
  }

  /**
   * A copy of every beam's signed strain, `(length now - length built) / length built`, as of the
   * last `beams` call: -0.1 is squashed a tenth shorter. A host can draw a squashed beam bent.
   */
  beamStrains(h: HostPtr): Float32Array {
    return new Float32Array(this.#x.memory.buffer, this.#x.rc_beam_strain_ptr(h), this.#x.rc_beam_count(h)).slice();
  }

  /** A copy of the node flags, one per node slot. */
  nodeFlags(h: HostPtr): Uint32Array {
    return new Uint32Array(this.#x.memory.buffer, this.#x.rc_node_flags_ptr(h), this.#x.rc_node_count(h)).slice();
  }

  /** Segments, seams and the node-to-segment table, as copies. */
  segments(h: HostPtr): SegmentView {
    const x = this.#x;
    const nodes = x.rc_node_count(h);
    const segs = x.rc_segment_count(h);
    const seams = x.rc_seam_count(h);
    const mem = x.memory.buffer;
    return {
      nodeSegment: new Uint32Array(mem, x.rc_node_segment_ptr(h), nodes).slice(),
      flags: new Uint32Array(mem, x.rc_segment_flags_ptr(h), segs).slice(),
      parent: new Uint32Array(mem, x.rc_segment_parent_ptr(h), segs).slice(),
      seam: new Uint32Array(mem, x.rc_segment_seam_ptr(h), segs).slice(),
      mass: new Float64Array(mem, x.rc_segment_mass_ptr(h), segs).slice(),
      seamA: new Uint32Array(mem, x.rc_seam_a_ptr(h), seams).slice(),
      seamB: new Uint32Array(mem, x.rc_seam_b_ptr(h), seams).slice(),
      seamArea: new Float64Array(mem, x.rc_seam_area_ptr(h), seams).slice(),
      seamBending: new Float64Array(mem, x.rc_seam_bending_ptr(h), seams).slice(),
    };
  }

  /** Rigid bodies and the node and segment tables, as copies. */
  bodies(h: HostPtr): BodyView {
    const x = this.#x;
    const slots = x.rc_body_slot_count(h);
    const mem = x.memory.buffer;
    return {
      flags: new Uint32Array(mem, x.rc_body_flags_ptr(h), slots).slice(),
      centre: new Float64Array(mem, x.rc_body_centre_ptr(h), slots * 3).slice(),
      vel: new Float64Array(mem, x.rc_body_vel_ptr(h), slots * 3).slice(),
      omega: new Float64Array(mem, x.rc_body_omega_ptr(h), slots * 3).slice(),
      rot: new Float64Array(mem, x.rc_body_rot_ptr(h), slots * 4).slice(),
      mass: new Float64Array(mem, x.rc_body_mass_ptr(h), slots).slice(),
      nodeBody: new Uint32Array(mem, x.rc_node_body_ptr(h), x.rc_node_count(h)).slice(),
      segmentBody: new Uint32Array(mem, x.rc_segment_body_ptr(h), x.rc_segment_count(h)).slice(),
    };
  }

  /** Joint angles and drive torques after the last step, as copies. */
  joints(h: HostPtr): JointView {
    const x = this.#x;
    const n = x.rc_joint_count(h);
    const mem = x.memory.buffer;
    return {
      angle: new Float64Array(mem, x.rc_joint_angle_ptr(h), n).slice(),
      torque: new Float64Array(mem, x.rc_joint_torque_ptr(h), n).slice(),
      peak: new Float64Array(mem, x.rc_joint_peak_ptr(h), n).slice(),
    };
  }

  trackEngines(h: HostPtr, enabled: boolean): void {
    if (!this.#x.rc_track_engines) throw new Error('Rebuild the core for engine readings');
    this.#x.rc_track_engines(h, Number(enabled));
  }

  engineBurns(h: HostPtr): EngineBurn[] {
    const x = this.#x;
    if (!x.rc_burn_count || !x.rc_burn_ptr) throw new Error('Rebuild the core for engine readings');
    const n = x.rc_burn_count(h);
    if (!n) return [];
    const a = new Float64Array(x.memory.buffer, x.rc_burn_ptr(h), 7 * n);
    const burns: EngineBurn[] = [];
    for (let i = 0; i < a.length; i += 7) {
      burns.push({ nozzle: [a[i], a[i+1], a[i+2]], exhaust: [a[i+3], a[i+4], a[i+5]], fuelKg: a[i+6] });
    }
    return burns;
  }

  /** Each tank's fuel in kg after the last step (plan 021), as a copy. */
  tankFuel(h: HostPtr): Float64Array {
    const x = this.#x;
    return new Float64Array(x.memory.buffer, x.rc_tank_fuel_ptr(h), x.rc_tank_count(h)).slice();
  }

  /** Read a single inventory without copying every tank for each pressure hull. */
  tankFuelKg(h: HostPtr, tank: number): number {
    const x = this.#x;
    if (!Number.isInteger(tank) || tank < 0 || tank >= x.rc_tank_count(h)) throw new RangeError('Invalid fuel tank');
    return new Float64Array(x.memory.buffer, x.rc_tank_fuel_ptr(h) + 8 * tank, 1)[0];
  }

  /** Switches the stress estimate on or off. Not a command: recordings do not hold it. */
  setEstimate(h: HostPtr, on: boolean): void {
    this.#x.rc_set_estimate(h, on ? 1 : 0);
  }

  /** How many aero elements the world holds. */
  aeroCount(h: HostPtr): number {
    return this.#x.rc_aero_count(h);
  }

  /** What each aero element did in the last step, as copies. */
  aero(h: HostPtr): AeroView {
    const x = this.#x;
    const n = x.rc_aero_count(h);
    const mem = x.memory.buffer;
    return {
      force: new Float64Array(mem, x.rc_aero_force_ptr(h), n * 3).slice(),
      flow: new Float64Array(mem, x.rc_aero_flow_ptr(h), n * 3).slice(),
    };
  }

  /** The stress estimate after the last step, as copies. */
  estimate(h: HostPtr): EstimateView {
    const x = this.#x;
    const n = x.rc_est_seam_count(h);
    const segs = n === 0 ? 0 : x.rc_segment_count(h);
    const mem = x.memory.buffer;
    return {
      force: new Float64Array(mem, x.rc_est_seam_force_ptr(h), n * 3).slice(),
      moment: new Float64Array(mem, x.rc_est_seam_moment_ptr(h), n * 3).slice(),
      centre: new Float64Array(mem, x.rc_est_seam_centre_ptr(h), n * 3).slice(),
      ratio: new Float64Array(mem, x.rc_est_seam_ratio_ptr(h), n).slice(),
      measured: new Float64Array(mem, x.rc_est_seam_measured_ptr(h), n).slice(),
      segment: new Float64Array(mem, x.rc_est_segment_ratio_ptr(h), segs).slice(),
    };
  }

  /** The sleep state after the last step, as copies. */
  sleep(h: HostPtr): SleepView {
    const x = this.#x;
    const n = x.rc_sleep_segment_count(h);
    const k = x.rc_sleep_check_count(h);
    const mem = x.memory.buffer;
    const checks = readChecks(new Float64Array(mem, x.rc_sleep_checks_ptr(h), k * 15).slice());
    return {
      asleep: new Uint32Array(mem, x.rc_sleep_asleep_ptr(h), n).slice(),
      ratio: new Float64Array(mem, x.rc_sleep_ratio_ptr(h), n).slice(),
      flying: new Uint32Array(mem, x.rc_sleep_flying_ptr(h), n).slice(),
      checks,
    };
  }

  /** Vessels now, as copies (phase 5.10). */
  vessels(h: HostPtr): VesselView {
    const x = this.#x;
    const nodes = x.rc_node_count(h);
    const segs = x.rc_segment_count(h);
    // Each fill may grow memory: read the buffer after each call.
    const nodeVessel = new Uint32Array(x.memory.buffer, x.rc_vessel_nodes(h), nodes).slice();
    const segmentVessel = new Uint32Array(x.memory.buffer, x.rc_vessel_segments(h), segs).slice();
    const k = x.rc_vessel_check_count(h);
    const checks = readChecks(new Float64Array(x.memory.buffer, x.rc_vessel_checks_ptr(h), k * 15).slice());
    return { ids: x.rc_vessel_ids(h), nodeVessel, segmentVessel, checks };
  }

  /** The deformable ground grid (plan 007): its corner and a copy of its heights, or null when none is placed. */
  deformGrid(h: HostPtr): { x0: number; z0: number; heights: Float64Array } | null {
    const x = this.#x;
    const ptr = x.rc_deform_grid_ptr(h);
    if (ptr === 0) return null;
    return {
      x0: x.rc_deform_grid_corner(h, 0),
      z0: x.rc_deform_grid_corner(h, 1),
      heights: new Float64Array(x.memory.buffer, ptr, 128 * 128).slice(),
    };
  }

  /** The ground patch: corner, spacing, face and its three per-vertex arrays (copies), or null. */
  groundPatch(h: HostPtr): GroundPatch | null {
    const x = this.#x;
    const hp = x.rc_patch_heights_ptr(h);
    if (hp === 0) return null;
    const n = PATCH_SIDE * PATCH_SIDE;
    const read = (ptr: number) => new Float64Array(x.memory.buffer, ptr, n).slice();
    return {
      corner0: x.rc_patch_corner(h, 0),
      corner1: x.rc_patch_corner(h, 1),
      spacing: x.rc_patch_corner(h, 2),
      face: x.rc_patch_corner(h, 3),
      heights: read(hp),
      removed: read(x.rc_patch_removed_ptr(h)),
      compaction: read(x.rc_patch_compaction_ptr(h)),
    };
  }

  /** The last step's erosion table (plan 030, phase 30.2), one object per row. */
  erosion(h: HostPtr): ErosionRow[] {
    const x = this.#x;
    const count = x.rc_erosion_count(h) >>> 0;
    if (count === 0) return [];
    const v = new DataView(x.memory.buffer, x.rc_erosion_ptr(h), count * EROSION_ROW_BYTES);
    const rows: ErosionRow[] = [];
    for (let r = 0; r < count; r++) {
      const o = r * EROSION_ROW_BYTES;
      const f = (k: number) => v.getFloat64(o + 16 + k * 8, true);
      rows.push({
        tileI: v.getUint32(o, true),
        tileJ: v.getUint32(o + 4, true),
        material: v.getUint32(o + 8, true),
        vertices: v.getUint32(o + 12, true),
        mass: f(0),
        volume: f(1),
        point: { x: f(2), y: f(3), z: f(4) },
        throw: { x: f(5), y: f(6), z: f(7) },
      });
    }
    return rows;
  }

  /** The ground patch vertices the last step moved (plan 030), inclusive, or null for none. */
  groundChanged(h: HostPtr): { i0: number; j0: number; i1: number; j1: number } | null {
    const x = this.#x;
    const i0 = x.rc_ground_changed(h, 0) >>> 0;
    const i1 = x.rc_ground_changed(h, 2) >>> 0;
    if (i0 > i1) return null;
    return { i0, j0: x.rc_ground_changed(h, 1) >>> 0, i1, j1: x.rc_ground_changed(h, 3) >>> 0 };
  }

  /** Live volume and breach area. Null when the enclosure is lost. */
  pressureSurface(h: HostPtr, index: number): [number, number] | null {
    const read = this.#x.rc_pressure_surface;
    if (!read) throw new Error('Pressure needs a core built with the pressure surface reader');
    const ptr = read(h, index);
    if (!ptr) return null;
    const v = new Float64Array(this.#x.memory.buffer, ptr, 2);
    return [v[0], v[1]];
  }

  pressureLoad(h: HostPtr, index: number, inside: number, outside: number, liquid = 0): boolean {
    if (liquid !== 0) return this.#x.rc_pressure_load_liquid?.(h, index, inside, outside, liquid) === 1;
    return this.#x.rc_pressure_load?.(h, index, inside, outside) === 1;
  }

  /** The flooded fraction of a compartment, 0 to 1 (0 for one that does not exist). */
  compartmentFlooded(h: HostPtr, index: number): number {
    return this.#x.rc_compartment_flooded(h, index);
  }

  /** How many aero elements had their water drag capped in the last step (ABI 20). */
  waterDragCapped(h: HostPtr): number {
    return this.#x.rc_water_drag_capped(h);
  }

  /** Water height, surface normal and orbital velocity at `(x, z)` and `depth` below the surface; height is NaN with no water. */
  waterSample(h: HostPtr, x: number, z: number, depth: number): WaterSample {
    const ptr = this.#x.rc_water_sample(h, x, z, depth);
    const v = new Float64Array(this.#x.memory.buffer, ptr, 7);
    return { height: v[0]!, normal: [v[1]!, v[2]!, v[3]!], velocity: [v[4]!, v[5]!, v[6]!] };
  }

  /**
   * Replace the active ground inside one box between steps. The anchor is in world metres on
   * a flat map and relative to the centre on a planet. Vertices and bounds are anchor-local,
   * axes parallel to the world. Wind faces towards free space. Pass null to restore ground.
   * Throws on invalid geometry or missing ground. Save files include the active mesh.
   */
  setTerrainMesh(h: HostPtr, mesh: TerrainMesh | null): void {
    this.activateTerrainMesh(h, mesh ? this.prepareTerrainMesh(h, mesh) : null);
  }

  /** Build synchronously without changing contacts. Only the newest ticket on this host is valid. */
  prepareTerrainMesh(h: HostPtr, mesh: TerrainMesh): number {
    const { anchorM, minM, maxM, positions, indices } = mesh;
    if (anchorM.length !== 3 || minM.length !== 3 || maxM.length !== 3
        || positions.length % 3 || indices.length % 3 || indices.length > 3 * 16384) {
      throw new RangeError('invalid terrain mesh size');
    }
    const data = new Float64Array(9 + indices.length * 3);
    data.set(anchorM);
    data.set(minM, 3);
    data.set(maxM, 6);
    for (let i = 0; i < indices.length; i++) {
      const k = indices[i]!;
      if (!Number.isInteger(k) || k < 0 || k >= positions.length / 3) throw new RangeError('invalid terrain vertex');
      for (let j = 0; j < 3; j++) data[9 + i * 3 + j] = positions[k * 3 + j]!;
    }
    this.#inbox(h, new Uint8Array(data.buffer));
    const ticket = this.#x.rc_prepare_terrain_mesh(h);
    if (!ticket) throw new Error('terrain mesh refused: check geometry, ground and step boundary');
    return ticket;
  }

  /** Commit a ticket once between steps. Rebase, ground reset and loading discard pending work. */
  activateTerrainMesh(h: HostPtr, ticket: number | null): void {
    if (ticket !== null && (!Number.isInteger(ticket) || ticket <= 0 || ticket > 0xffffffff)) {
      throw new RangeError('invalid terrain mesh ticket');
    }
    if (!this.#x.rc_activate_terrain_mesh(h, ticket ?? 0)) throw new Error('terrain mesh activation refused');
  }

  /**
   * The ground under `(x, y, z)` (plan 020, phase 20.4): the contact plane's normal and offset,
   * the material, and the ground height (radial on a planet). All NaN with no ground.
   */
  groundSample(h: HostPtr, x: number, y: number, z: number): { normal: [number, number, number]; offset: number; material: number; height: number } {
    const ptr = this.#x.rc_ground_sample(h, x, y, z);
    const v = new Float64Array(this.#x.memory.buffer, ptr, 6);
    return { normal: [v[0]!, v[1]!, v[2]!], offset: v[3]!, material: v[4]!, height: v[5]! };
  }

  /** One vessel's mass, momentum and angular momentum about the origin now. */
  /** Every packed vessel, by lowest node (plan 025, phase 25.4). Copied out; empty when none. */
  packed(h: HostPtr): PackedVessel[] {
    const x = this.#x;
    const k = x.rc_pack_count(h);
    if (k === 0) return [];
    const v = new Float64Array(x.memory.buffer, x.rc_pack_ptr(h), k * PACK_REALS);
    const out: PackedVessel[] = [];
    for (let r = 0; r < k; r++) {
      const o = r * PACK_REALS;
      out.push({
        node: v[o]!,
        vessel: v[o + 1]!,
        mass: v[o + 2]!,
        centre: [v[o + 3]!, v[o + 4]!, v[o + 5]!],
        velocity: [v[o + 6]!, v[o + 7]!, v[o + 8]!],
        spin: [v[o + 9]!, v[o + 10]!, v[o + 11]!],
        inertia: [v[o + 12]!, v[o + 13]!, v[o + 14]!, v[o + 15]!, v[o + 16]!, v[o + 17]!],
      });
    }
    return out;
  }

  vesselProps(h: HostPtr, vessel: number): VesselProps {
    const ptr = this.#x.rc_vessel_props(h, vessel);
    const v = new Float64Array(this.#x.memory.buffer, ptr, 7);
    return { mass: v[0]!, momentum: [v[1]!, v[2]!, v[3]!], spin: [v[4]!, v[5]!, v[6]!] };
  }

  /**
   * Self-collision readouts (plan 016, 16.1): the last step's summed normal impulse of contacts
   * inside one vessel (N·s), the last search's same-vessel pairs, and the same-vessel candidates
   * filter 1 dropped; with activation (16.3) the nodes of active parts and the smallest fold
   * cosine the last step measured (1 with no fold entry). Not state.
   */
  selfStats(h: HostPtr): SelfStats {
    const x = this.#x;
    return {
      impulse: x.rc_self_impulse(h),
      pairs: x.rc_self_pair_count(h),
      filtered: x.rc_self_filtered_count(h),
      active: x.rc_self_active_nodes(h),
      foldCos: x.rc_self_fold_cos(h),
    };
  }

  /** The last search's craft pairs, as copies (phase 8.12a). Read only. */
  craftPairs(h: HostPtr): CraftPairView {
    const x = this.#x;
    const n = x.rc_craft_pair_count(h);
    // The fill may grow memory: take the buffer after it.
    const ptr = x.rc_craft_pairs(h);
    const v = new Float64Array(x.memory.buffer, ptr, n * CRAFT_PAIR_REALS);
    const out: CraftPairView = {
      kind: new Uint32Array(n),
      a: new Uint32Array(n),
      b: new Uint32Array(n),
      gap: new Float64Array(n),
      pa: new Float64Array(3 * n),
      pb: new Float64Array(3 * n),
    };
    for (let i = 0; i < n; i++) {
      const o = i * CRAFT_PAIR_REALS;
      out.kind[i] = v[o]!;
      out.a[i] = v[o + 1]!;
      out.b[i] = v[o + 2]!;
      out.gap[i] = v[o + 3]!;
      for (let k = 0; k < 3; k++) {
        out.pa[3 * i + k] = v[o + 4 + k]!;
        out.pb[3 * i + k] = v[o + 7 + k]!;
      }
    }
    return out;
  }

  // The split step (plan 008, phase 8.11): begin, solve each island here or from a copy on
  // another core, finish. Bit for bit `step`, wherever each island was solved.

  /** Starts a step up to the island solves; returns the island count. */
  stepBegin(h: HostPtr): number {
    return this.#x.rc_step_begin(h);
  }

  /** A begun island's rough cost for scheduling (0 for one that needs no solve). */
  islandWeight(h: HostPtr, i: number): number {
    return this.#x.rc_island_weight(h, i);
  }

  /** Solves begun island `i` here. */
  islandSolveLocal(h: HostPtr, i: number): void {
    this.#x.rc_island_solve_local(h, i);
  }

  /** Begun island `i` packed as a task: a copy, its own buffer, ready to transfer. */
  islandPack(h: HostPtr, i: number): Uint8Array {
    const n = this.#x.rc_island_pack(h, i);
    return new Uint8Array(this.#x.memory.buffer, this.#x.rc_packet_ptr(h), n).slice();
  }

  /** Copies `bytes` into the host's inbox (reserve first: it can grow memory). */
  #inbox(h: HostPtr, bytes: Uint8Array): void {
    const ptr = this.#x.rc_inbox_reserve(h, bytes.byteLength);
    new Uint8Array(this.#x.memory.buffer, ptr, bytes.byteLength).set(bytes);
  }

  /**
   * The whole world as a save (ABI 41): every field of the core state, so a world loaded from it
   * steps on to the same hashes as the one saved. A copy, its own buffer. Throws between
   * `stepBegin` and `stepFinish`, where a world cannot be saved.
   */
  saveWorld(h: HostPtr): Uint8Array {
    const n = this.#x.rc_save(h);
    if (n === 0) throw new Error('cannot save the world in the middle of a step');
    return new Uint8Array(this.#x.memory.buffer, this.#x.rc_save_ptr(h), n).slice();
  }

  /**
   * Replaces the host's world with a save from `save`. Throws with the core's reason, leaving the
   * world unchanged, for a save from another ABI, a short or damaged one, or one made mid-step.
   * The loaded world keeps this host's thread count.
   */
  loadWorld(h: HostPtr, bytes: Uint8Array): void {
    this.#inbox(h, bytes);
    const n = this.#x.rc_load(h);
    if (n !== 0) {
      const reason = new TextDecoder().decode(new Uint8Array(this.#x.memory.buffer, this.#x.rc_save_ptr(h), n));
      throw new Error(`world save refused: ${reason}`);
    }
  }

  /** Pool side: solves a task packet on this (otherwise empty) host; returns the reply as a copy,
   * or null for a packet that cannot be read. */
  taskRun(h: HostPtr, task: Uint8Array): Uint8Array | null {
    this.#inbox(h, task);
    const n = this.#x.rc_task_run(h);
    if (n === 0) return null;
    return new Uint8Array(this.#x.memory.buffer, this.#x.rc_packet_ptr(h), n).slice();
  }

  /** Reads a reply into begun island `i`; false for a reply that cannot be read. */
  islandUnpack(h: HostPtr, i: number, reply: Uint8Array): boolean {
    this.#inbox(h, reply);
    return this.#x.rc_island_unpack(h, i) === 1;
  }

  /** Merges the begun step in island order; returns the largest substep count, as `step` does. */
  stepFinish(h: HostPtr): number {
    return this.#x.rc_step_finish(h);
  }

  /** Drops a begun step after a failure; the host may then only be freed. */
  stepAbandon(h: HostPtr): void {
    this.#x.rc_step_abandon(h);
  }

  /** One segment's mass, centre and inertia now; `null` when it does not exist or has no mass. */
  segmentProps(h: HostPtr, segment: number): SegmentProps | null {
    const ptr = this.#x.rc_segment_props(h, segment);
    if (ptr === 0) return null;
    const v = new Float64Array(this.#x.memory.buffer, ptr, 10);
    return {
      mass: v[0]!,
      centre: [v[1]!, v[2]!, v[3]!],
      inertia: [v[4]!, v[5]!, v[6]!, v[7]!, v[8]!, v[9]!],
    };
  }
}

/** Switch-check records, 15 numbers each (`sleep::SwitchCheck`). */
function readChecks(raw: Float64Array): SwitchCheck[] {
  const checks: SwitchCheck[] = [];
  for (let i = 0; i + 15 <= raw.length; i += 15) {
    const v = raw.subarray(i, i + 15);
    checks.push({
      kind: v[0]!,
      momentumBefore: [v[1]!, v[2]!, v[3]!],
      spinBefore: [v[4]!, v[5]!, v[6]!],
      energyBefore: v[7]!,
      momentumAfter: [v[8]!, v[9]!, v[10]!],
      spinAfter: [v[11]!, v[12]!, v[13]!],
      energyAfter: v[14]!,
    });
  }
  return checks;
}

/** One bounded 3D ground replacement. Empty indices leave a void. Up to 16,384 triangles. */
export interface TerrainMesh {
  readonly anchorM: readonly [number, number, number];
  readonly minM: readonly [number, number, number];
  readonly maxM: readonly [number, number, number];
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}
