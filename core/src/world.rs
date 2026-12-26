//! World storage: flat arrays, one per field (layout rule 3), stable `u32` indices (rule 4),
//! and one door for external forces (rule 7). The solver never reads these directly;
//! it works on a packed [`crate::island::Island`] (rule 5).

use crate::body::{SpinForm, DEFAULT_MAX_ANGULAR_SPEED, NO_BODY};
use crate::event::Event;
use crate::maths::{Quat, Sym3};
use crate::real::{Real, Vec3};
use crate::terrain::Terrain;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

pub const NODE_ALIVE: u32 = 1;
pub const NODE_PINNED: u32 = 2;
/// Set on every movable node of an island that hit a bad number (see [`crate::solver`]). A frozen
/// node keeps its position and zero velocity, and any island containing it is not solved until
/// the host calls [`World::unfreeze_node`]. Part of the state hash.
pub const NODE_FROZEN: u32 = 4;

/// Default for [`World::max_speed`], in metres per second.
///
/// **[assumption]** 1000 m/s: far above anything a bridge or a vehicle reaches at milestone 1
/// scale, and far below the point where a substep of motion breaks the solver. Since plan 025,
/// phase 25.3a, the limit is on speed relative to the island's mean velocity
/// ([`crate::solver::clamp_frame`]), so a craft in orbit (2 to 8 km/s) coasts unclamped; the host
/// can change it with `CMD_SET_MAX_SPEED`.
pub const DEFAULT_MAX_SPEED: Real = 1000.0;

pub const BEAM_ALIVE: u32 = 1;
pub const BEAM_BROKEN: u32 = 2;
/// Set the first time a beam yields (its `rest` has moved at least once).
pub const BEAM_YIELDED: u32 = 4;
/// A rope (plan 023, phase 23.3; `CMD_SET_BEAM_ROPE`): it pulls when longer than its rest length
/// and carries nothing when slack. Decided per solver pass from the current length; a slack rope
/// gets no correction and no damping, and it breaks only in tension.
pub const BEAM_ROPE: u32 = 8;
/// `beam_group` value for a beam in no break group.
pub const NO_GROUP: u32 = u32::MAX;

/// Index plus generation. A stale handle (slot reused) is detected instead of aliasing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Handle {
    pub index: u32,
    pub generation: u32,
}

/// Parameters for a new beam.
#[derive(Clone, Copy, Debug)]
pub struct BeamSpec {
    pub rest: Real,
    pub compliance: Real,
    pub damping: Real,
    pub yield_strain: Real,
    pub break_strain: Real,
}

pub struct World {
    // Per node.
    pub pos: Vec<Vec3>,
    pub vel: Vec<Vec3>,
    pub inv_mass: Vec<Real>,
    pub radius: Vec<Real>,
    pub force: Vec<Vec3>,
    /// The part of `force` that came through [`World::add_env_force`] (air, later water): same
    /// step life as `force`, cleared with it. The force-jump wake reads `force - env_force`.
    pub env_force: Vec<Vec3>,
    pub node_flags: Vec<u32>,
    pub node_gen: Vec<u32>,
    // Per beam.
    pub beam_a: Vec<u32>,
    pub beam_b: Vec<u32>,
    pub rest: Vec<Real>,
    pub rest0: Vec<Real>,
    pub compliance: Vec<Real>,
    pub damping: Vec<Real>,
    pub yield_strain: Vec<Real>,
    pub break_strain: Vec<Real>,
    pub beam_flags: Vec<u32>,
    pub last_lambda: Vec<Real>,
    /// Per beam: its break group (phase 13.5b, [`crate::failure::group_break_pass`]), or
    /// [`NO_GROUP`]. A new or reused slot starts with none.
    pub beam_group: Vec<u32>,
    /// Per break group: the share of its beams that, once broken, breaks the rest.
    pub group_share: Vec<Real>,
    /// Per break group: its beams, ascending, as added. A member whose slot was deleted (or
    /// reused) no longer has this group in `beam_group` and is skipped.
    pub group_beams: Vec<Vec<u32>>,
    pub beam_gen: Vec<u32>,
    /// Per beam: the width that catches a blast, metres (plan 022, phase 22.2c;
    /// `CMD_SET_BEAM_BLAST_WIDTH`, [`crate::blast`]). 0, the default, catches none: the beam's end
    /// nodes take only their footprints. A new or reused slot starts at 0.
    pub beam_blast_width: Vec<Real>,
    /// Set once any beam has had a blast width above 0 (sticky: the hash section stays once it
    /// exists, and fronts look at beams only from then on).
    pub beam_blast_on: bool,
    // Dead slots, handed out lowest index first (deterministic; no hash order).
    pub(crate) free_nodes: BinaryHeap<Reverse<u32>>,
    pub(crate) free_beams: BinaryHeap<Reverse<u32>>,
    /// Events from the last step, in island order then ascending beam order (rule 8). Cleared
    /// at the start of every step; the host reads it after the step.
    pub events: Vec<Event>,
    /// Integer step counter; time is derived from it, never accumulated.
    pub step_count: u64,
    /// Speed limit for every node, in metres per second ([`DEFAULT_MAX_SPEED`]), measured from its
    /// island's mean velocity (or from rest if the island holds a pinned node). After each
    /// substep a faster node is scaled down to this speed and its position is reset to match.
    pub max_speed: Real,
    /// Threads the island tasks of a step run on (plan 008, phase 8.1). Default 1. Changes no
    /// bit of the result, so it is not in the state hash; WebAssembly always runs one.
    pub threads: u32,
    /// A command tape (plan 020, phase 20.7): when `Some`, every command the world accepts is
    /// kept, `[0]` before the first step taken with the tape on and `[k]` before the step after
    /// that, so a test can save the run as a recording and replay it elsewhere. Off by default;
    /// not hashed, changes nothing.
    #[doc(hidden)]
    pub tape: Option<Vec<Vec<crate::command::Command>>>,
    /// The order island tasks are started in. A test setting: changes no bit, not hashed.
    #[doc(hidden)]
    pub task_order: crate::task::TaskOrder,
    /// The threads island work runs on, kept between steps (B3 follow-up of phase 8.13). Not state.
    #[doc(hidden)]
    pub pool: crate::task::Pool,
    /// Nodes that were clamped to `max_speed` in the last step, each counted once however many
    /// substeps clamped it. Reset every step. A debugging number; there is no event for it.
    pub clamped_nodes: u32,
    /// Not state. Summed normal impulse of craft contacts inside one vessel over the last step,
    /// N·s, in island order (plan 016, 16.1). Zero while self-collision is off.
    pub self_impulse: Real,
    /// Aero elements evaluated in the last step above Mach 0.85, where the Prandtl-Glauert factor is
    /// held at its Mach 0.7 value (plan 006, phase 6.4). Reset every step; a debugging number.
    pub aero_mach_clamped: u32,
    /// Aero elements whose water drag hit the impulse cap in the last step (plan 007, phase 7.6).
    /// Reset every step; a debugging number.
    pub water_drag_capped: u32,
    /// How far ahead, in steps, buoyancy reads the node positions: `pos + vel · lead · Δt` (plan
    /// 007, phase 7.6, which measured why). Set to [`crate::hull::BUOYANCY_LEAD`] by default and by
    /// no command; tests change it to measure the explicit read. Not hashed.
    pub buoyancy_lead: Real,
    /// The ground, if any. Read-only for the solver; it changes only through the terrain commands
    /// ([`crate::command`]). `None` means no ground, and then the world hashes and steps exactly
    /// as it did before terrain existed.
    pub terrain: Option<Terrain>,
    // Per thruster (plan 004, phase 4.6; see [`crate::thrust`]). Never removed, so an index is
    // stable. The generations are the nodes' at the time the thruster was made: a thruster whose
    // node was deleted stays off even if the slot is reused.
    pub thr_tail: Vec<u32>,
    pub thr_head: Vec<u32>,
    pub thr_tail_gen: Vec<u32>,
    pub thr_head_gen: Vec<u32>,
    pub thr_max: Vec<Real>,
    pub thr_throttle: Vec<Real>,
    // Per thruster gimbal (plan 023, phase 23.1; see [`crate::thrust`]). `thr_gim_ref` is the node
    // that fixes the engine's frame (`NO_NODE` until `CMD_SET_GIMBAL` sets one up), with its
    // generation; the limit (radians, each axis), the slew rate (radians per second), the target
    // and the current angles, [about the frame's x, about its y]. Mixed into the hash and read by
    // the thrust only once `gimbals_used`.
    pub thr_gim_ref: Vec<u32>,
    pub thr_gim_ref_gen: Vec<u32>,
    pub thr_gim_limit: Vec<Real>,
    pub thr_gim_rate: Vec<Real>,
    pub thr_gim_target: Vec<[Real; 2]>,
    pub thr_gim_angle: Vec<[Real; 2]>,
    /// Whether any thruster was ever given a gimbal: a world without one hashes as before ABI 48.
    pub gimbals_used: bool,
    // Segments and seams (plan 005, phase 5.1; see [`crate::segment`]). `node_segment` is per node
    // slot and always kept (`NO_SEGMENT` until a command assigns it); the rest only grow, so an
    // index is stable. Read by nothing in the solver, and in the state hash only once a segment
    // exists.
    pub node_segment: Vec<u32>,
    pub seg_flags: Vec<u32>,
    pub seg_parent: Vec<u32>,
    pub seg_seam: Vec<u32>,
    pub seg_mass: Vec<Real>,
    pub seam_a: Vec<u32>,
    pub seam_b: Vec<u32>,
    pub seam_area: Vec<Real>,
    pub seam_bending: Vec<Real>,
    // Rigid bodies (plan 005, phase 5.2; see [`crate::body`]). Per node: the body it rides
    // (`NO_BODY` for none) and its offset from the body's centre in the body frame. Per segment:
    // its body. Per body slot (slot = the lowest segment of the body, so the arrays are sized by
    // segments and grow when the first body is made): the rest, one array per field.
    pub node_body: Vec<u32>,
    pub node_offset: Vec<Vec3>,
    /// Per node: its structural damping rate α (1/s, phase 13.4), 0 by default.
    pub struct_damp: Vec<Real>,
    /// Set once any node has had a non-zero rate (sticky: the hash section stays once it exists).
    pub struct_damp_on: bool,
    pub seg_body: Vec<u32>,
    pub body_flags: Vec<u32>,
    pub body_centre: Vec<Vec3>,
    pub body_rot: Vec<Quat>,
    pub body_vel: Vec<Vec3>,
    pub body_omega: Vec<Vec3>,
    pub body_mass: Vec<Real>,
    pub body_inertia: Vec<Sym3>,
    pub body_inv_inertia: Vec<Sym3>,
    pub body_prev_centre: Vec<Vec3>,
    pub body_prev_rot: Vec<Quat>,
    /// Largest angular speed a body keeps, rad/s (the spin clamp, [`crate::body`]).
    pub max_angular_speed: Real,
    /// How a body's gyroscopic (spin) term is integrated; [`SpinForm::Midpoint`] by default.
    pub spin_form: SpinForm,
    // Joints (plan 005, phase 5.5; see [`crate::joint`]). Only ever added, so an index is stable.
    // Inputs: the six nodes `[a0, a1, ra, b0, b1, rb]` and their generations when the joint was
    // made (a joint with a dead or reused node does nothing), the drive and limits, and the raw
    // angle at build time. Outputs, written every step: the angle, the last substep's drive torque
    // and the largest drive torque over the step's substeps. In the hash only once a joint exists.
    pub joint_nodes: Vec<[u32; 6]>,
    pub joint_gen: Vec<[u32; 6]>,
    pub joint_mode: Vec<u32>,
    pub joint_min: Vec<Real>,
    pub joint_max: Vec<Real>,
    pub joint_target: Vec<Real>,
    pub joint_rate: Vec<Real>,
    pub joint_cap: Vec<Real>,
    pub joint_zero: Vec<Real>,
    pub joint_angle: Vec<Real>,
    pub joint_torque: Vec<Real>,
    pub joint_peak: Vec<Real>,
    /// Joint locks (phase 14.1): locked, the angle held, the break torque (N·m), and whether the
    /// lock broke (cleared by the next lock).
    pub joint_locked: Vec<bool>,
    pub joint_lock_angle: Vec<Real>,
    pub joint_lock_break: Vec<Real>,
    pub joint_broken: Vec<bool>,
    /// A lock command ran: the lock fields join the hash from then on (older hashes unchanged).
    pub joint_locks_used: bool,
    /// Sliding joints (phase 14.2): the kind ([`crate::joint::JOINT_HINGE`] or
    /// [`crate::joint::JOINT_SLIDER`]), the slide's build offset along the line (metres; the
    /// slide position is zero there), and the spring rate (N/m), damper (N·s/m) and spring rest
    /// position (metres from the build pose). A hinge keeps them at zero.
    pub joint_kind: Vec<u32>,
    pub joint_slide_zero: Vec<Real>,
    pub joint_stiffness: Vec<Real>,
    pub joint_damping: Vec<Real>,
    pub joint_spring_rest: Vec<Real>,
    /// A slider was added: the slider fields join the hash from then on (older hashes unchanged).
    pub joint_sliders_used: bool,
    /// Wheel units (ABI 30, plan 014, phase 14.9; see [`crate::joint`]): the slide travel limits
    /// (metres from the build pose), the spin drive's target speed (rad/s) and torque cap (N·m),
    /// the hub load that breaks the unit (N), and whether it broke (a dead unit pushes nothing).
    /// A hinge or slider keeps them at their defaults.
    pub joint_slide_min: Vec<Real>,
    pub joint_slide_max: Vec<Real>,
    pub joint_spin_target: Vec<Real>,
    pub joint_spin_cap: Vec<Real>,
    pub joint_unit_break: Vec<Real>,
    pub joint_dead: Vec<bool>,
    /// A wheel unit was added: the unit fields join the hash from then on (older hashes unchanged).
    pub joint_units_used: bool,
    /// Hinges' pin-force thresholds (plan 028, phase 28.4), infinite for none, and whether one
    /// was ever set: they join the hash from then on.
    pub joint_pin_break: Vec<Real>,
    pub joint_pins_used: bool,
    /// Hurtable hinges (plan 028, phase 28.5): the pin load that hurts one (infinite: only a hard
    /// landing does), how far its limits widen and the share of its servo cap it keeps once hurt,
    /// whether it is hurtable at all and whether it is hurt. In the hash once one is set.
    pub joint_hurt_force: Vec<Real>,
    pub joint_hurt_widen: Vec<Real>,
    pub joint_hurt_weak: Vec<Real>,
    pub joint_hurtable: Vec<bool>,
    pub joint_hurt: Vec<bool>,
    pub joint_hurts_used: bool,
    /// Wheels (plan 014, phase 14.3; see [`crate::wheel`]). Only ever added, so an index is
    /// stable. The two hub nodes and their generations when the wheel was made (a wheel with a
    /// dead or reused node does nothing) and its settings. In the hash only once a wheel exists.
    pub wheel_nodes: Vec<[u32; 2]>,
    pub wheel_gen: Vec<[u32; 2]>,
    pub wheel_spec: Vec<crate::wheel::WheelSpec>,
    /// Characters (plan 028, phase 28.0; see [`crate::character`]). Only ever added, so an index
    /// is stable. In the hash only once one exists.
    pub chars: Vec<crate::character::CharSpec>,
    pub characters_used: bool,
    /// Set by the first seat command (plan 028, phase 28.6): the seat pass runs from then on.
    pub seats_used: bool,
    /// Joules the balance assists have put into the world, summed in island order each step.
    pub assist_work: Real,
    /// Per segment: a moving joint touched it in the last step (phase 5.8 reads it). Sized and
    /// cleared at the start of every step once a joint exists; empty before.
    pub seg_triggered: Vec<bool>,
    /// The stress estimate's switch, inputs and outputs (phase 5.7). Not hashed, not recorded,
    /// never read by the solve.
    pub est: crate::estimate::Estimate,
    /// Sleep and wake (phase 5.8): the switch and its per-segment state. Off by default; in the
    /// state hash once `CMD_SET_SLEEPING` has run.
    pub sleep: crate::sleep::Sleep,
    /// Loose pieces kept rigid until something could hurt them (phase 38.10).
    pub whole: crate::whole::Whole,
    /// The parked tier (plan 020, phase 20.3): sleeping mode 2. Hashed once mode 2 was sent.
    pub park: crate::park::Park,
    /// What the run of commands being applied took away or moved. Empty between batches, so
    /// neither hashed nor saved.
    pub changes: crate::near::Changes,
    /// Packing for rails (plan 025, phase 25.4). Hashed once a vessel was packed.
    pub pack: crate::pack::Pack,
    /// Splitting into vessels (phase 5.10): which vessel each node and segment is in. In the state
    /// hash once the first split happened.
    pub vessel: crate::vessel::Vessel,
    /// The air (phase 6.1): settings and density. In the state hash once `CMD_SET_AIR` has run.
    pub air: crate::aero::Air,
    /// Optional wind sources in addition to the uniform air velocity.
    pub weather: crate::weather::Weather,
    /// Active analytic ground waves (earthquakes and meteor ground shocks).
    pub ground_waves: Vec<crate::ground_wave::GroundWave>,
    /// Segments to wake with `WAKE_GROUND_WAVE` this step, ascending, once each.
    pub ground_wave_wake: Vec<u32>,
    /// Active transient blast-wind / thermal-column events in Shared Air (Stage 3).
    pub blast_winds: Vec<crate::weather::BlastWind>,
    /// Winds blown by thrusters, in thruster order, at most one each (plan 034, phase 34.8).
    pub streams: Vec<crate::stream::Stream>,
    /// Shapes on rigid bodies and static solids, in the order added (plan 031; [`crate::solid`]).
    pub shapes: Vec<crate::solid::Shape>,
    /// What they touch ([`crate::solid_contact`]).
    pub solids: crate::solid_contact::Solids,
    /// Temperatures, heat materials and hot strengths (plan 035, [`crate::heat`]).
    pub heat: crate::heat::Heat,
    /// The planet (plan 020, phase 20.1): gravity toward its centre. `None` is the flat world.
    pub planet: Option<crate::planet::Planet>,
    /// Whether `CMD_SET_PLANET` has ever run: from then on the planet is in the state hash.
    pub planet_ever: bool,
    /// The planet's ground (phase 20.3): an exact sphere at the planet radius, with this friction;
    /// from phase 20.4 face grids of radial heights, materials and a fine patch.
    /// Only with a planet and no flat terrain. In the state hash once `CMD_SET_PLANET_GROUND` ran.
    pub planet_ground: Option<crate::planet_ground::PlanetGround>,
    pub planet_ground_ever: bool,
    /// The water surface (plan 007, phase 7.4): level, density and up to four Gerstner waves. In
    /// the state hash once `CMD_SET_WATER` has run. Nothing acts on nodes from it yet.
    pub water: crate::water::Water,
    /// Host motion for this tick only, like the moving frame itself.
    pub(crate) cylinder_sea: Option<crate::water::CylinderSea>,
    /// Also used between frame steps for pressure checks on weather edits.
    pub(crate) cylinder_air: Option<crate::weather::Wall>,
    /// Previous external air for probes, weather edits and parked load changes.
    pub(crate) regions: Vec<crate::regions::Region>,
    /// Parked ticks supplied by the regional driver, saved alongside its regions.
    pub(crate) weather_skip: u64,
    /// Hull triangles and compartments (plan 007, phase 7.5). In the state hash once one exists.
    pub hull: crate::hull::Hull,
    /// External gas input for one step (compartment, inside Pa, outside Pa, liquid m³).
    pub(crate) pressure: Vec<(u32, Real, Real, Real)>,
    /// The aero elements (phase 6.2). In the state hash once one exists.
    pub aero_el: crate::aero::Elements,
    /// Collision surface flags and coarse shapes (plan 008, phase 8.3). In the state hash once a
    /// command has set any.
    pub collide: crate::collide::Collide,
    /// What each aero element pushed with in the last step, newtons, and the air velocity it saw,
    /// m/s (plan 006, phase 6.12): one entry per element, zero for an inert one. Read-only output
    /// for the host's lift and drag arrows; in no hash and read by nothing in the step.
    pub aero_force: Vec<Vec3>,
    pub aero_flow: Vec<Vec3>,
    /// The wetted fraction of each aero element in the last step (plan 007, phase 7.6): one entry
    /// per element, zero with no water. Written by the air pass, read by the water drag pass; in no
    /// hash.
    pub water_wet: Vec<Real>,
    /// The teleport commands' state (plan 015, phase 15.7). In the state hash once one has run.
    pub teleport: crate::teleport::Teleport,
    /// The game hooks (plan 024, phase 24.1): impact and splash tables, their settings and each
    /// node's wet state. In no hash and read by nothing in the step.
    pub hooks: crate::hooks::Hooks,
    /// Tanks and feeds (plan 021, phase 21.1; see [`crate::fuel`]). In the step and the state
    /// hash once a tank or feed exists.
    pub fuel: crate::fuel::Fuel,
    /// Parachutes (plan 023, phase 23.4; see [`crate::chute`]). In the step and the state hash
    /// once a chute exists.
    pub chutes: crate::chute::Chutes,
    /// Surface loads (plan 030, phase 30.1; see [`crate::surface_load`]): the coming step's list
    /// and the rectangle the last step changed. `ever` is in the state hash once set.
    pub loads: crate::surface_load::SurfaceLoads,
    /// Blasts (plan 022, phase 22.1; see [`crate::blast`]): their pending events and wakes and
    /// the last step's blast list. Saved; in no hash.
    pub blast: crate::blast::Blast,
    /// Explosive tanks (plan 022, phase 22.3; see [`crate::explode`]): the tags, the tanks gone and
    /// the ruptures waiting. Saved; in the step and the state hash once a tank has been tagged.
    pub explode: crate::explode::Explosives,
    /// Tanks that can leak and burn (plan 035, phase 35.2b; see [`crate::fire`]).
    pub fire: crate::fire::Fires,
    /// The debug view asked for forces (plan 026, see [`crate::debug`]): each step copies every
    /// node's force and environment force here just before clearing them. In no hash and read by
    /// nothing in the step.
    pub debug_keep_forces: bool,
    /// The debug energy monitor (Plan 013, 13.7): on in debug builds, off in release. Not state:
    /// in no hash, no save, read by nothing in the step.
    pub energy_monitor: crate::energy_monitor::EnergyMonitor,
    pub debug_force: Vec<Vec3>,
    pub debug_env_force: Vec<Vec3>,
    /// Optional last-step output, indexed by thruster. Nozzle xyz (m),
    /// exhaust force xyz (N) and fuel drawn (kg). Never simulation input.
    pub engine_burns: Option<Vec<[Real; 7]>>,
}

impl Default for World {
    fn default() -> World {
        World {
            pos: Vec::new(),
            vel: Vec::new(),
            inv_mass: Vec::new(),
            radius: Vec::new(),
            force: Vec::new(),
            env_force: Vec::new(),
            node_flags: Vec::new(),
            node_gen: Vec::new(),
            beam_a: Vec::new(),
            beam_b: Vec::new(),
            rest: Vec::new(),
            rest0: Vec::new(),
            compliance: Vec::new(),
            damping: Vec::new(),
            yield_strain: Vec::new(),
            break_strain: Vec::new(),
            beam_flags: Vec::new(),
            last_lambda: Vec::new(),
            beam_group: Vec::new(),
            group_share: Vec::new(),
            group_beams: Vec::new(),
            beam_gen: Vec::new(),
            beam_blast_width: Vec::new(),
            beam_blast_on: false,
            free_nodes: BinaryHeap::new(),
            free_beams: BinaryHeap::new(),
            events: Vec::new(),
            step_count: 0,
            max_speed: DEFAULT_MAX_SPEED,
            threads: 1,
            tape: None,
            task_order: crate::task::TaskOrder::Longest,
            pool: crate::task::Pool::new(),
            clamped_nodes: 0,
            self_impulse: 0.0,
            aero_mach_clamped: 0,
            water_drag_capped: 0,
            buoyancy_lead: crate::hull::BUOYANCY_LEAD,
            terrain: None,
            thr_tail: Vec::new(),
            thr_head: Vec::new(),
            thr_tail_gen: Vec::new(),
            thr_head_gen: Vec::new(),
            thr_max: Vec::new(),
            thr_throttle: Vec::new(),
            thr_gim_ref: Vec::new(),
            thr_gim_ref_gen: Vec::new(),
            thr_gim_limit: Vec::new(),
            thr_gim_rate: Vec::new(),
            thr_gim_target: Vec::new(),
            thr_gim_angle: Vec::new(),
            gimbals_used: false,
            node_segment: Vec::new(),
            seg_flags: Vec::new(),
            seg_parent: Vec::new(),
            seg_seam: Vec::new(),
            seg_mass: Vec::new(),
            seam_a: Vec::new(),
            seam_b: Vec::new(),
            seam_area: Vec::new(),
            seam_bending: Vec::new(),
            node_body: Vec::new(),
            node_offset: Vec::new(),
            struct_damp: Vec::new(),
            struct_damp_on: false,
            seg_body: Vec::new(),
            body_flags: Vec::new(),
            body_centre: Vec::new(),
            body_rot: Vec::new(),
            body_vel: Vec::new(),
            body_omega: Vec::new(),
            body_mass: Vec::new(),
            body_inertia: Vec::new(),
            body_inv_inertia: Vec::new(),
            body_prev_centre: Vec::new(),
            body_prev_rot: Vec::new(),
            max_angular_speed: DEFAULT_MAX_ANGULAR_SPEED,
            spin_form: SpinForm::Midpoint,
            joint_nodes: Vec::new(),
            joint_gen: Vec::new(),
            joint_mode: Vec::new(),
            joint_min: Vec::new(),
            joint_max: Vec::new(),
            joint_target: Vec::new(),
            joint_rate: Vec::new(),
            joint_cap: Vec::new(),
            joint_zero: Vec::new(),
            joint_angle: Vec::new(),
            joint_torque: Vec::new(),
            joint_peak: Vec::new(),
            joint_locked: Vec::new(),
            joint_lock_angle: Vec::new(),
            joint_lock_break: Vec::new(),
            joint_broken: Vec::new(),
            joint_locks_used: false,
            joint_kind: Vec::new(),
            joint_slide_zero: Vec::new(),
            joint_stiffness: Vec::new(),
            joint_damping: Vec::new(),
            joint_spring_rest: Vec::new(),
            joint_sliders_used: false,
            joint_slide_min: Vec::new(),
            joint_slide_max: Vec::new(),
            joint_spin_target: Vec::new(),
            joint_spin_cap: Vec::new(),
            joint_unit_break: Vec::new(),
            joint_dead: Vec::new(),
            joint_units_used: false,
            joint_pin_break: Vec::new(),
            joint_pins_used: false,
            joint_hurt_force: Vec::new(),
            joint_hurt_widen: Vec::new(),
            joint_hurt_weak: Vec::new(),
            joint_hurtable: Vec::new(),
            joint_hurt: Vec::new(),
            joint_hurts_used: false,
            wheel_nodes: Vec::new(),
            wheel_gen: Vec::new(),
            wheel_spec: Vec::new(),
            chars: Vec::new(),
            characters_used: false,
            seats_used: false,
            assist_work: 0.0,
            seg_triggered: Vec::new(),
            est: crate::estimate::Estimate::default(),
            sleep: crate::sleep::Sleep::default(),
            whole: crate::whole::Whole::default(),
            vessel: crate::vessel::Vessel::default(),
            air: crate::aero::Air::default(),
            weather: Default::default(),
            ground_waves: Vec::new(),
            ground_wave_wake: Vec::new(),
            blast_winds: Vec::new(),
            streams: Vec::new(),
            shapes: Vec::new(),
            solids: Default::default(),
            heat: Default::default(),
            planet: None,
            planet_ever: false,
            planet_ground: None,
            planet_ground_ever: false,
            park: Default::default(),
            changes: Default::default(),
            pack: Default::default(),
            water: crate::water::Water::default(),
            cylinder_sea: None,
            cylinder_air: None,
            regions: Vec::new(),
            pressure: Vec::new(),
            weather_skip: 0,
            hull: crate::hull::Hull::default(),
            aero_el: crate::aero::Elements::default(),
            collide: crate::collide::Collide::default(),
            teleport: crate::teleport::Teleport::default(),
            hooks: crate::hooks::Hooks::default(),
            fuel: crate::fuel::Fuel::default(),
            chutes: crate::chute::Chutes::default(),
            loads: crate::surface_load::SurfaceLoads::default(),
            blast: crate::blast::Blast::default(),
            explode: crate::explode::Explosives::default(),
            fire: crate::fire::Fires::default(),
            aero_force: Vec::new(),
            aero_flow: Vec::new(),
            water_wet: Vec::new(),
            debug_keep_forces: false,
            energy_monitor: crate::energy_monitor::EnergyMonitor::default(),
            debug_force: Vec::new(),
            engine_burns: None,
            debug_env_force: Vec::new(),
        }
    }
}

impl World {
    pub fn new() -> World {
        World::default()
    }

    /// The ground contacts read (phase 20.3): the flat terrain if there is one, else the planet's
    /// sphere if one is set, else none.
    pub fn ground(&self) -> Option<crate::terrain::Ground<'_>> {
        crate::terrain::ground_of(&self.terrain, &self.planet, &self.planet_ground)
    }

    pub fn node_frozen(&self, i: u32) -> bool {
        self.node_flags[i as usize] & NODE_FROZEN != 0
    }

    /// Clears the frozen flag. The node's position and zero velocity stay as the freeze left
    /// them; the island is solved again from the next step. The host is responsible for having
    /// fixed whatever produced the bad number.
    pub fn unfreeze_node(&mut self, i: u32) {
        self.node_flags[i as usize] &= !NODE_FROZEN;
    }

    pub fn node_count(&self) -> u32 {
        self.pos.len() as u32
    }

    pub fn beam_count(&self) -> u32 {
        self.rest.len() as u32
    }

    pub fn node_alive(&self, i: u32) -> bool {
        self.node_flags[i as usize] & NODE_ALIVE != 0
    }

    pub fn beam_alive(&self, i: u32) -> bool {
        let f = self.beam_flags[i as usize];
        f & BEAM_ALIVE != 0 && f & BEAM_BROKEN == 0
    }

    /// `inv_mass` of zero pins the node in place.
    pub fn add_node(&mut self, pos: Vec3, inv_mass: Real, radius: Real) -> Handle {
        let flags = NODE_ALIVE | if inv_mass == 0.0 { NODE_PINNED } else { 0 };
        // A new node has no vessel id until a check gives it one (the 8.4 guarantee).
        self.collide.ids_stale = true;
        let h = self.fill_node(pos, inv_mass, radius, flags);
        self.heat_node_reset(h.index);
        h
    }

    fn fill_node(&mut self, pos: Vec3, inv_mass: Real, radius: Real, flags: u32) -> Handle {
        if let Some(Reverse(i)) = self.free_nodes.pop() {
            let u = i as usize;
            self.pos[u] = pos;
            self.vel[u] = Vec3::ZERO;
            self.inv_mass[u] = inv_mass;
            self.radius[u] = radius;
            self.force[u] = Vec3::ZERO;
            self.env_force[u] = Vec3::ZERO;
            self.node_flags[u] = flags;
            // `delete_node` already released the old segment; the slot starts with none.
            self.node_segment[u] = crate::segment::NO_SEGMENT;
            self.node_body[u] = NO_BODY;
            self.node_offset[u] = Vec3::ZERO;
            self.struct_damp[u] = 0.0;
            // The slot's last holder may have lain still: a new piece earns its own rest.
            if let Some(s) = self.park.still.get_mut(u) {
                *s = 0;
            }
            Handle {
                index: i,
                generation: self.node_gen[u],
            }
        } else {
            self.pos.push(pos);
            self.vel.push(Vec3::ZERO);
            self.inv_mass.push(inv_mass);
            self.radius.push(radius);
            self.force.push(Vec3::ZERO);
            self.env_force.push(Vec3::ZERO);
            self.node_flags.push(flags);
            self.node_gen.push(0);
            self.node_segment.push(crate::segment::NO_SEGMENT);
            self.node_body.push(NO_BODY);
            self.node_offset.push(Vec3::ZERO);
            self.struct_damp.push(0.0);
            Handle {
                index: self.node_count() - 1,
                generation: 0,
            }
        }
    }

    /// Changes a live node's inverse mass; zero pins it, anything else frees it. Velocity is
    /// kept (a pinned node's is not used), and a frozen flag is left alone.
    pub fn set_inv_mass(&mut self, i: u32, inv_mass: Real) {
        let u = i as usize;
        self.inv_mass[u] = inv_mass;
        if inv_mass == 0.0 {
            self.node_flags[u] |= NODE_PINNED;
        } else {
            self.node_flags[u] &= !NODE_PINNED;
        }
        self.segment_mass_changed(i);
        self.body_node_changed(i);
    }

    /// Both endpoints must be live nodes (a beam endpoint is always a node, rule 6).
    pub fn add_beam(&mut self, a: u32, b: u32, spec: BeamSpec) -> Handle {
        assert!(
            a != b && self.node_alive(a) && self.node_alive(b),
            "beam endpoints must be distinct live nodes"
        );
        self.collide.ids_stale = true;
        let h = self.fill_beam(a, b, spec);
        self.heat_beam_reset(h.index);
        h
    }

    fn fill_beam(&mut self, a: u32, b: u32, spec: BeamSpec) -> Handle {
        if let Some(Reverse(i)) = self.free_beams.pop() {
            let u = i as usize;
            self.beam_a[u] = a;
            self.beam_b[u] = b;
            self.rest[u] = spec.rest;
            self.rest0[u] = spec.rest;
            self.compliance[u] = spec.compliance;
            self.damping[u] = spec.damping;
            self.yield_strain[u] = spec.yield_strain;
            self.break_strain[u] = spec.break_strain;
            self.beam_flags[u] = BEAM_ALIVE;
            self.last_lambda[u] = 0.0;
            self.beam_group[u] = NO_GROUP;
            self.beam_blast_width[u] = 0.0;
            Handle {
                index: i,
                generation: self.beam_gen[u],
            }
        } else {
            self.beam_a.push(a);
            self.beam_b.push(b);
            self.rest.push(spec.rest);
            self.rest0.push(spec.rest);
            self.compliance.push(spec.compliance);
            self.damping.push(spec.damping);
            self.yield_strain.push(spec.yield_strain);
            self.break_strain.push(spec.break_strain);
            self.beam_flags.push(BEAM_ALIVE);
            self.last_lambda.push(0.0);
            self.beam_group.push(NO_GROUP);
            self.beam_gen.push(0);
            self.beam_blast_width.push(0.0);
            Handle {
                index: self.beam_count() - 1,
                generation: 0,
            }
        }
    }

    pub fn node_handle_valid(&self, h: Handle) -> bool {
        (h.index as usize) < self.pos.len()
            && self.node_gen[h.index as usize] == h.generation
            && self.node_alive(h.index)
    }

    pub fn beam_handle_valid(&self, h: Handle) -> bool {
        (h.index as usize) < self.rest.len()
            && self.beam_gen[h.index as usize] == h.generation
            && self.beam_flags[h.index as usize] & BEAM_ALIVE != 0
    }

    /// Frees the slot (flag only; no other index moves). Beams touching the node are deleted too.
    pub fn delete_node(&mut self, i: u32) {
        if !self.node_alive(i) {
            return;
        }
        for b in 0..self.beam_count() {
            if self.beam_flags[b as usize] & BEAM_ALIVE != 0
                && (self.beam_a[b as usize] == i || self.beam_b[b as usize] == i)
            {
                self.delete_beam(b);
            }
        }
        self.free_node(i);
    }

    /// The rest of a node's deletion, once no beam touches it.
    fn free_node(&mut self, i: u32) {
        self.collide.rest_purge(i, false);
        self.free_node_slot(i);
    }

    /// [`World::free_node`] once the rest table has let go of the node.
    pub(crate) fn free_node_slot(&mut self, i: u32) {
        self.collide.drop_node(i);
        self.node_flags[i as usize] = 0;
        self.node_gen[i as usize] = self.node_gen[i as usize].wrapping_add(1);
        self.body_node_left(i);
        self.vessel_node_left(i);
        self.vessel_structure_changed();
        self.release_node_segment(i);
        self.heat_node_reset(i);
        self.free_nodes.push(Reverse(i));
    }

    pub fn delete_beam(&mut self, i: u32) {
        if self.beam_flags[i as usize] & BEAM_ALIVE == 0 {
            return;
        }
        self.collide.rest_purge(i, true);
        self.free_beam(i);
    }

    /// The rest of a beam's deletion, once the rest table has let go of it.
    pub(crate) fn free_beam(&mut self, i: u32) {
        self.collide.drop_beam(i);
        self.beam_flags[i as usize] = 0;
        self.beam_group[i as usize] = NO_GROUP;
        self.beam_gen[i as usize] = self.beam_gen[i as usize].wrapping_add(1);
        self.vessel_structure_changed();
        self.heat_beam_reset(i);
        self.free_beams.push(Reverse(i));
    }

    pub fn thruster_count(&self) -> u32 {
        self.thr_tail.len() as u32
    }

    /// Adds a thruster from `tail` to `head` (distinct live nodes) with its throttle at zero, and
    /// returns its index.
    pub fn add_thruster(&mut self, tail: u32, head: u32, max_thrust: Real) -> u32 {
        assert!(
            tail != head && self.node_alive(tail) && self.node_alive(head),
            "thruster ends must be distinct live nodes"
        );
        self.thr_tail.push(tail);
        self.thr_head.push(head);
        self.thr_tail_gen.push(self.node_gen[tail as usize]);
        self.thr_head_gen.push(self.node_gen[head as usize]);
        self.thr_max.push(max_thrust);
        self.thr_throttle.push(0.0);
        self.thr_gim_ref.push(crate::island::NO_NODE);
        self.thr_gim_ref_gen.push(0);
        self.thr_gim_limit.push(0.0);
        self.thr_gim_rate.push(0.0);
        self.thr_gim_target.push([0.0; 2]);
        self.thr_gim_angle.push([0.0; 2]);
        self.thruster_count() - 1
    }

    /// Whether both of a thruster's nodes are the live nodes it was made on.
    pub fn thruster_nodes_live(&self, t: usize) -> bool {
        let (a, b) = (self.thr_tail[t], self.thr_head[t]);
        self.node_alive(a)
            && self.node_alive(b)
            && self.node_gen[a as usize] == self.thr_tail_gen[t]
            && self.node_gen[b as usize] == self.thr_head_gen[t]
    }

    /// The one door for external force on a node (rule 7). Kept until the end of the step.
    pub fn add_force(&mut self, node: u32, f: Vec3) {
        let u = node as usize;
        self.force[u] = self.force[u] + f;
    }

    /// The same door for forces that come from the environment, not the host (air now, water
    /// later). Adds to `force`, so the solver and the stress estimate see it like any other force,
    /// and to `env_force`, so the force-jump wake can tell it apart: air is steady news the
    /// estimate already reads, never a push (plan 006, "The environment-force channel").
    pub fn add_env_force(&mut self, node: u32, f: Vec3) {
        let u = node as usize;
        self.force[u] = self.force[u] + f;
        self.env_force[u] = self.env_force[u] + f;
    }
}
