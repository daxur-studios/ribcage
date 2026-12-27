//! Commands in (layout rule 8): fixed-layout records, applied in list order before the step.
//! Everything the host does to a world while it runs goes through here, so a recording is just
//! "the command list per step" and a replay is the same lists applied again (milestone 2.4).
//!
//! The record has one shape for every kind: two or three indices and up to six numbers. Any bit
//! pattern is a valid record, so the host can fill the buffer from untrusted bytes; a record that
//! makes no sense (a dead node, a non-finite number) is rejected, not trapped, and the rejection
//! is deterministic, so a replay rejects the same ones.

use crate::real::{Real, Vec3};
use crate::terrain::{Terrain, MAX_GRID, MAX_MATERIALS};
use crate::world::{BeamSpec, World, BEAM_ALIVE};

/// `f[0..5]` = x, y, z, inverse mass (0 pins), radius. Result: the new node's index.
pub const CMD_ADD_NODE: u32 = 1;
/// `a`, `b` = endpoint nodes; `f[0..5]` = rest length, compliance, damping, yield strain, break
/// strain. Result: the new beam's index.
pub const CMD_ADD_BEAM: u32 = 2;
/// `a` = node. Beams touching it go too. Result: 1.
pub const CMD_DELETE_NODE: u32 = 3;
/// `a` = beam. Result: 1.
pub const CMD_DELETE_BEAM: u32 = 4;
/// `a` = node; `f[0..3]` = force in newtons, kept until the end of the coming step. Result: 1.
pub const CMD_ADD_FORCE: u32 = 5;
/// `a` = node; `f[0]` = inverse mass (0 pins, anything else frees). Result: 1.
pub const CMD_SET_INV_MASS: u32 = 6;
/// Sets the terrain (plan 003, phase 3.1): `a` = points along x, `b` = points along z (each 2 to
/// [`MAX_GRID`]); `f[0..4]` = x of the first point, z of the first point, cell size in metres
/// (above zero), friction coefficient (zero or more). All heights start at zero, and any terrain
/// there was is replaced. Result: 1.
pub const CMD_SET_TERRAIN: u32 = 7;
/// Writes heights into the terrain: `a` = index of the first height (`i + j * nx`), `b` = how many
/// (1 to 6), `f[0..b]` = the heights in metres. Rejected, and nothing written, when there is no
/// terrain, the count is out of range, the run goes past the last height or a height is not a
/// finite number. Result: 1.
pub const CMD_TERRAIN_HEIGHTS: u32 = 8;
/// Adds a thruster (plan 004, phase 4.6): `a` = tail node, `b` = head node (distinct live nodes);
/// `f[0]` = maximum thrust in newtons (finite, zero or more). Its throttle starts at zero. Result:
/// the thruster's index.
pub const CMD_ADD_THRUSTER: u32 = 9;
/// `a` = thruster; `f[0]` = throttle, a finite number from 0 to 1. Result: 1.
pub const CMD_SET_THROTTLE: u32 = 10;
/// Adds a segment (plan 005, phase 5.1): `a` = parent segment, or `u32::MAX` for none; `b` = flags
/// (bit 0 is never-live, bit 1 is never-sleep, any other bit rejects the record); `f[0]` = axial area of the seam to the
/// parent in square metres, `f[1]` = its bending section, each finite and zero or more (checked for
/// a root too, then not stored). A parent must already exist: a parent that does not (the new
/// segment's own number is the cycle of length one) is rejected, so no cycle can form. Its stored
/// mass starts at zero. Result: the segment's index (numbered in the order added).
pub const CMD_ADD_SEGMENT: u32 = 11;
/// Puts a node in a segment: `a` = node, `b` = segment. Adds the node's mass to the segment's
/// stored mass. Rejected, and nothing changed, when the node is not live or is pinned (no mass to
/// store), already has a segment, or the segment does not exist. Result: 1.
pub const CMD_SET_NODE_SEGMENT: u32 = 12;
/// Makes a segment rigid (plan 005, phase 5.2): `a` = segment, `b` = a second segment whose body
/// (or which, if loose) joins the same body, or `u32::MAX` for none. Any body either segment
/// already rides is merged in whole. Momentum and angular momentum are kept, no node moves.
/// Rejected, and nothing changed, when a segment does not exist or the group has no mass or a
/// degenerate inertia (a rod, a single node). Result: the body's slot (its lowest segment).
pub const CMD_MAKE_RIGID: u32 = 13;
/// Releases a segment from its body: `a` = segment. Its nodes go loose with the body's velocity
/// at their position; the rest stays rigid with the same spin (or goes loose too, if what is left
/// has no mass or a degenerate inertia). Rejected, and nothing changed, when the segment does not
/// exist or is not rigid. Result: 1.
pub const CMD_RELEASE_RIGID: u32 = 14;

/// Adds a joint (plan 005, phase 5.5; see [`crate::joint`]): `a` = side A's first axis node,
/// `b` = side B's first axis node; `f[0]` = A's second axis node, `f[1]` = B's second axis node,
/// `f[2]` = A's reference node, `f[3]` = B's reference node, each a whole number from 0 to
/// `u32::MAX` written as a float; `f[4]` = lower limit, `f[5]` = upper limit, radians from the
/// current pose, `−π ≤ min ≤ 0 ≤ max ≤ π` (`−π` and `π` for no limit). Rejected, and nothing
/// changed, when a node is not live, two of the six are the same node, all six ride one body, a
/// limit is out of range, or the axis or a reference arm has no length now. The drive starts
/// free. Result: the joint's index (numbered in the order added).
pub const CMD_ADD_JOINT: u32 = 15;
/// Sets a joint's drive: `a` = joint, `b` = mode (0 free, 1 servo, 2 rotor); `f[0]` = target (a
/// servo's angle in `[−π, π]` from the build pose, a rotor's speed in rad/s), `f[1]` = a servo's
/// rate in rad/s, finite and zero or more, `f[2]` = torque cap in newton-metres, finite and zero or
/// more. Result: 1.
pub const CMD_SET_JOINT_TARGET: u32 = 16;
/// Switches sleeping on or off (plan 005, phase 5.8; see [`crate::sleep`]): `a` = 1 on, 0 off,
/// 2 on with parking (ABI 37, plan 020, phase 20.3; see [`crate::park`]), 3 on with
/// parking and rest in flight for craft coasting in vacuum (ABI 67, plan 040; see
/// [`crate::sleep::AIR_DENSITY`]), 4 on with parking, vacuum coasting, and whole-vessel resting
/// in steady air flight with awake substeps preserved (ABI 73, plan 040, phase 40.2); anything
/// else rejects the record. On also switches the stress estimate on, which it reads. Off wakes
/// every segment it put to sleep at the start of the next step; leaving mode 2+ wakes every
/// parked island then too.
/// In modes 2, 3 and 4 the loose pieces' settings follow ([`crate::park`]): `f[0]` = still steps
/// before one rests, `f[1]` = the slide a blast must beat to wake one, m, `f[2]` = 1 to keep a
/// woken one rigid until something could hurt it (ABI 72; [`crate::whole`]); zero for the usual
/// rules.
/// Result: 1.
pub const CMD_SET_SLEEPING: u32 = 17;
/// Breaks a beam as if it had snapped (plan 005, phase 5.10): `a` = beam. It stays in its slot,
/// flagged broken, and carries nothing; the coming step checks whether the structure fell into
/// separate vessels ([`crate::vessel`]). Rejected, and nothing changed, when the beam is not live or
/// is already broken. No break event: events are what a step did. Result: 1.
pub const CMD_BREAK_BEAM: u32 = 18;
/// Sets the air (plan 006, phase 6.1; see [`crate::aero`]): `f[0]` = sea-level density in kg/m³
/// (finite, zero or more), `f[1]` = scale height in metres (finite, zero or more; zero means
/// constant density), `f[2..5]` = wind velocity x, y, z in m/s (finite), `f[5]` = speed of sound in
/// m/s (finite, above zero). The settings are replaced whole. Result: 1.
pub const CMD_SET_AIR: u32 = 19;
/// Adds an aero element (plan 006, phase 6.2; see [`crate::aero`]): `a` = element kind (1 = body
/// station, 2 = wing strip, 3 = plate), `f[0..5]` = `[A_front, C_A, A_base, A_plan, C_base, 0]` (finite, zero or more).
/// Rejected for an unknown kind or a bad coefficient. Result: the element index. The element does
/// nothing until it has a frame and nodes.
pub const CMD_ADD_AERO_ELEMENT: u32 = 20;
/// Adds a weighted node to an aero element (phase 6.2): `a` = element (must be the newest),
/// `b` = node (live), `f[0]` = weight (finite, above zero). Result: 1, or rejected.
pub const CMD_ADD_AERO_NODE: u32 = 21;
/// Sets an aero element's frame (phase 6.2): `a` = element, `b` = frame node 0 (a station's tail),
/// `f[0..3]` = frame nodes 1..3 as whole numbers (`u32::MAX` = none; a station's nose is node 1).
/// The first two are required, live and distinct. Result: 1, or rejected.
pub const CMD_SET_AERO_FRAME: u32 = 22;
/// Sets an aero element's control deflection (plan 006, phase 6.5): `a` = element, `f[0]` = value.
/// A wing strip takes any finite angle in radians; a plate takes its deploy fraction, which must be
/// 0 to 1 (rejected outside, not clamped). A body station has no deflection and is rejected, as is
/// an unknown element or a value that is not finite. Acts from the next step. Result: 1, or rejected.
pub const CMD_SET_AERO_DEFLECTION: u32 = 23;
/// Writes one row of the surface table (plan 007, phase 7.1; see [`crate::terrain`]): `a` = row,
/// 1 to 7 (row 0 is rock and cannot be written); `f[0..5]` = pressure stiffness `k_p` in Pa/m
/// (finite, above zero), pressure damping `c_p` in Pa·s/m, friction coefficient, bearing strength
/// in Pa and maximum depth in metres (each finite, zero or more). Rejected, and nothing written,
/// when there is no terrain. A new terrain (`CMD_SET_TERRAIN`) starts with an empty table. Result: 1.
pub const CMD_SET_SURFACE: u32 = 24;
/// Writes material ids into the terrain's cells (phase 7.1): `a` = index of the first cell
/// (`i + j * (nx - 1)`), `b` = how many (1 to [`CELLS_PER_RECORD`]); the ids are packed sixteen
/// to a number, as base-8 digits, least significant first: id `k` of the run is digit `k % 16` of
/// `f[k / 16]`. Each number used must be a whole number from 0 to `8^16 − 1`; digits past the run
/// are ignored. Rejected, and nothing written, when there is no terrain, the count is out of
/// range, the run goes past the last cell or a number is not such a whole number. Result: 1.
pub const CMD_SURFACE_CELLS: u32 = 25;
/// Material ids one `CMD_SURFACE_CELLS` record carries: sixteen 3-bit ids in each of six numbers
/// (`8^16 = 2^48`, exact in a 64-bit float).
pub const CELLS_PER_RECORD: usize = 96;
const IDS_PER_NUMBER: usize = 16;
const PACK_LIMIT: Real = 281_474_976_710_656.0; // 8^16

/// Places the deformable grid (plan 007, phase 7.2; see [`crate::terrain`]): `f[0..2]` = the
/// grid's corner `x`, `z`. The grid is `GRID_N` (128) vertices a side, `GRID_CELL` (0.25 m) apart,
/// its heights sampled from the base terrain. Rejected, and nothing changed, when there is no
/// terrain, a number is not finite, the corner is not a whole number of cells from the terrain's
/// own corner, or any part of the grid would lie outside the terrain. Replaces a grid already
/// there (its dents are lost). Result: 1.
pub const CMD_SET_DEFORM_GRID: u32 = 26;
/// Shifts the deformable grid by whole cells (phase 7.2): `f[0]`, `f[1]` = cells along `x` and `z`
/// (whole numbers, either sign). Vertices still covered keep their heights, so dents stay at their
/// world place; new ones are sampled from the base terrain. Rejected, and nothing changed, when
/// there is no grid, a number is not a whole number below 1e9 in size, or the moved grid would
/// not fit the terrain. Result: 1.
pub const CMD_MOVE_DEFORM_GRID: u32 = 27;
/// Sets the water (plan 007, phase 7.4; see [`crate::water`]): `f[0]` = still level in metres,
/// `f[1]` = density in kg/m³ (1025 is sea water). Both finite, density zero or more. Clears the
/// waves. Rejected, and nothing changed, otherwise. Result: 1.
pub const CMD_SET_WATER: u32 = 28;
/// Adds a Gerstner wave (phase 7.4): `f[0..2]` = direction `x`, `z` (not both zero; normalised
/// by the core), `f[2]` = wavelength in metres, `f[3]` = amplitude in metres, `f[4]` = steepness
/// `Q` (zero or more). The period is snapped to whole steps. Rejected, and nothing changed, when
/// no water is set, four waves are already held, a number is not finite, the wavelength is not
/// above zero, the period would fall outside 2 steps to 2^24, or the waves' summed `Q k A` would
/// pass 0.9 (the surface would fold). Result: the wave's index.
pub const CMD_ADD_WAVE: u32 = 29;
/// Adds a hull triangle (plan 007, phase 7.5; see [`crate::hull`]): `a`, `b` = the first two
/// nodes, `f[0]` = the third node, `f[1]` = the compartment it bounds, both whole numbers
/// (`-1` for no compartment, an open shell). The winding `a, b, c` is outward. Rejected, and
/// nothing changed, when a node is not live, two nodes are the same, a number is not a whole
/// number, or the compartment does not exist. Result: the triangle's index.
/// ABI 19 (phase 7.8): `f[2]`, `f[3]`, `f[4]` = the beams along the edges `a→b`, `b→c`, `c→a`,
/// each the beam's index plus one (zero, as in every older list, for none). The triangle's
/// compartment breaches when one of them breaks; a beam that is not a live slot rejects the record.
pub const CMD_ADD_HULL_TRI: u32 = 30;
/// Adds a compartment (phase 7.5): `f[0]` = its rest volume in m³ (finite, above zero). Result:
/// the compartment's index. Triangles refer to a compartment, so it is sent before them.
pub const CMD_ADD_COMPARTMENT: u32 = 31;
/// Sets collision surface flags (ABI 21, phase 8.3): `a` = 0 for nodes or 1 for beams, `b` = the
/// first slot, `f[0..6]` = six whole numbers of 24 bits, bit `k` of number `n` being slot
/// `b + 24n + k` (set = on the outside of its part). Overwrites the whole window, set and clear.
/// Rejected, and nothing changed, for a bad target, a number that is not a whole number below
/// 2^24, or a slot to set that is dead or past the end. Result: 1.
pub const CMD_SET_COLLIDE: u32 = 32;
/// Adds a coarse capsule (ABI 21): `a`, `b` = the two live, distinct nodes carrying its axis,
/// `f[0]` = its radius (finite, above zero), `f[1]` = the part id (a whole number from zero),
/// which the shape's `shape_vessel` keeps. Result: the shape's index.
pub const CMD_ADD_COARSE_SHAPE: u32 = 33;
/// Sets the craft contact settings (ABI 22, phase 8.5): `f[0]` = the friction coefficient between
/// craft (finite, zero or more), `f[1]` = the recovery cap, the fastest a contact drains overlap,
/// m/s (finite, above zero). Until sent, 0.5 and 2 m/s. Result: 1.
pub const CMD_SET_CONTACT: u32 = 35;
/// Docks one node pair (ABI 24, phase 8.7): `a` = a node of the first ring, `b` = its partner on
/// the second, `f[0..4]` = compliance, damping, yield strain and break strain as for
/// `CMD_ADD_BEAM` (`f[4]`, `f[5]` unused). The beam's rest length is the pair's current distance,
/// so it carries no force when it is made; a dock is one record per pair, the records of one batch
/// together. The coming step checks the vessels (two docked craft become one). Undock with
/// `CMD_BREAK_BEAM` on the returned beams. Rejected, and nothing changed, when a node is dead, the
/// two are one node or sit at one point, or a number is out of range. Result: the beam's index.
pub const CMD_DOCK: u32 = 34;
/// Sets structural damping (ABI 25, phase 13.4): `a` = the first node, `b` = how many, `f[0]` =
/// the rate α in 1/s (finite, zero or more). Once per step each beam-connected piece's motion
/// relative to its own rigid motion (or to rest, for a piece a beam ties to a pinned node) is
/// divided by `1 + α dt`, α the piece's mass-weighted rate; momentum is kept. Dead slots in the
/// range are skipped. Rejected for an empty range or one past the end. Result: 1.
pub const CMD_SET_STRUCT_DAMP: u32 = 36;
/// Adds a break group (ABI 26, phase 13.5b; see [`crate::failure::group_break_pass`]): `f[0]` =
/// the share of its beams (above 0, at most 1) that, once broken, breaks the rest. Result: the
/// group's index. Its beams are added with `CMD_ADD_GROUP_BEAMS`.
pub const CMD_ADD_BREAK_GROUP: u32 = 37;
/// Adds beams to a break group (ABI 26): `a` = the group, `b` = how many (1 to 6), `f[0..b]` = the
/// beam indices, whole numbers. Rejected, and nothing changed, when the group does not exist, a
/// number is not a whole number, a beam is not a live unbroken slot or is already in a group, or
/// a beam is listed twice. Result: 1.
pub const CMD_ADD_GROUP_BEAMS: u32 = 38;
/// Locks or unlocks a joint (ABI 27, plan 014, phase 14.1; see [`crate::joint`]): `a` = joint,
/// `b` = 1 lock, 0 unlock (anything else rejects the record), `f[0]` = the break torque in
/// newton-metres, above zero (infinity never breaks; ignored on unlock). A lock holds the angle
/// the joint has now. Rejected, and nothing changed, for an unknown joint, a break torque not
/// above zero, or a joint whose nodes are not live. Result: 1.
pub const CMD_SET_JOINT_LOCK: u32 = 39;
/// Adds a slider (ABI 28, plan 014, phase 14.2; see [`crate::joint`]), encoded as
/// [`CMD_ADD_JOINT`]: `a` = a0, `b` = b0, `f[0]` = a1, `f[1]` = b1, `f[2]` = A's reference node,
/// `f[3]` = B's, `f[4]` and `f[5]` = the travel limits in metres from the current pose
/// (`min ≤ 0 ≤ max`, infinite for none). Travel is along A's line `a0 → a1`; `b0` and `b1` must lie
/// on it. Rejected, and nothing changed, as `World::add_slider` says. Result: the joint index.
pub const CMD_ADD_SLIDER: u32 = 40;
/// Sets a slider's spring (ABI 28, phase 14.2): `a` = joint, `f[0]` = rate N/m, `f[1]` = damper
/// N·s/m, `f[2]` = rest position in metres from the build pose. Rejected, and nothing changed, for
/// an unknown joint, a hinge, or a negative or non-finite number. Result: 1.
pub const CMD_SET_SLIDER_SPRING: u32 = 41;
/// Adds a wheel (ABI 29, plan 014, phase 14.3; see [`crate::wheel`]): `a` and `b` = the two hub
/// nodes (the axle; both ride one rigid body), `f[0]` = rolling radius in metres (rim included),
/// `f[1]` = footprint radius on soft ground in metres, `f[2]` = rolling resistance coefficient,
/// `f[3]` and `f[4]` = grip along and across the rolling direction, each in `[0, 1]`. Rejected,
/// and nothing changed, as `World::add_wheel` says. Result: the wheel index.
pub const CMD_ADD_WHEEL: u32 = 42;
/// Adds a wheel unit (ABI 30, plan 014, phase 14.9; see [`crate::joint`]), encoded as
/// [`CMD_ADD_SLIDER`]: `a` = a0, `b` = b0 (the wheel's first hub node), `f[0]` = a1, `f[1]` = b1
/// (the wheel's second hub node), `f[2]` = A's steering reference node, `f[3]` = the wheel's spin
/// reference node (off the axle), `f[4]` and `f[5]` = the suspension travel limits in metres from
/// the current pose (`min ≤ 0 ≤ max`, infinite for none). The wheel hangs on A's line `a0 → a1`
/// by its hub (the hubs' midpoint lies on the line, the axle square to it). Rejected, and nothing
/// changed, as `World::add_wheel_unit` says. Result: the joint index.
pub const CMD_ADD_WHEEL_UNIT: u32 = 43;
/// Sets a wheel unit's suspension and steering stops (ABI 30): `a` = joint, `f[0]` = spring rate
/// N/m, `f[1]` = damper N·s/m, `f[2]` = spring rest position in metres from the build pose,
/// `f[3]` = the hub load that breaks the unit in newtons (above zero, infinite for never),
/// `f[4]` and `f[5]` = steering limits in radians from the build pose (`-π ≤ min ≤ 0 ≤ max ≤ π`).
/// Rejected, and nothing changed, for an unknown joint, one that is not a wheel unit, or a bad
/// number. Result: 1.
pub const CMD_SET_UNIT: u32 = 44;
/// Sets a wheel unit's spin drive (ABI 30): `a` = joint, `f[0]` = target speed in rad/s about the
/// axle `b0 → b1`, `f[1]` = torque cap in newton-metres (zero: the wheel spins free; a target of
/// zero with a cap is a brake). Steering uses [`CMD_SET_JOINT_TARGET`]. Rejected for an unknown
/// joint, a joint that is not a wheel unit, a negative cap, or a non-finite number. Result: 1.
pub const CMD_SET_UNIT_SPIN: u32 = 45;
/// Stages a rigid move for this step (plan 015, phase 15.7; ABI 32; see [`crate::teleport`]):
/// `f[0..3]` = shift in metres, `f[3..6]` = rotation vector (axis times angle, radians, at most π).
/// Replaces any transform staged earlier in the step, and clears its list of moved vessels; the
/// staged transform is cleared at the end of the step. Result: 1, or 0 refused with nothing
/// changed (a value not finite, a rotation above π).
pub const CMD_SET_MOVE: u32 = 46;
/// Moves the vessel holding node `a` by the staged transform (plan 015, phase 15.7; ABI 32):
/// `x' = R (x - pivot) + pivot + shift`, pivot `f[0..3]`, `b` = velocity mode (0 rotate with the
/// craft, 1 zero, 2 keep world velocities). Several in one step under one staged transform move a
/// group. Forces a current vessel check first. Result: 1 moved, or 0 refused with nothing changed
/// (no staged transform, `a` dead or out of range, mode above 2, a pivot not finite, the vessel
/// already moved under this transform, a live beam or joint across the moved set).
pub const CMD_MOVE_VESSEL: u32 = 47;
/// Shifts the whole ground and keeps what it holds (plan 015, phase 15.9; ABI 33; the rebase):
/// `f[0..3]` = shift in metres. The terrain's corner and the deform grid's corner move by
/// `(f[0], f[2])` and every height of both by `f[1]`; every stored height is kept, so the dents
/// move with the ground (unlike [`CMD_MOVE_DEFORM_GRID`], which keeps them at their world place).
/// With a staged shift and [`CMD_MOVE_VESSEL`] in mode 2 for every craft, the same shift moves the
/// whole scene; send it before the moves, which recompute their sleep caches against the ground.
/// Water and air are not moved. Rejected, and nothing changed, when there is no terrain, a part is
/// not finite or not below 1e9 m in size, or `f[0]` or `f[2]` is not a whole multiple of the grid
/// cell (0.25 m), which keeps the corners exact. Result: 1.
///
/// With a planet set (plan 020, phase 20.1; ABI 36) the planet's centre moves with the ground on
/// all three axes, terrain or none; then every part must be a whole multiple of 1,024 m (exact
/// steps, brief D1), and a terrain present shifts too.
pub const CMD_SHIFT_GROUND: u32 = 48;
/// Tags a run of nodes with a part (plan 016, phase 16.1; ABI 34): `a` = first node, `b` = count,
/// `f[0]` = tag, a whole number below 2^32 − 1 (the assembler sends its tree entry). Dead slots in
/// the run are skipped. A node keeps its tag until it is deleted or tagged again. Tags only matter
/// to self-collision, and are hashed only once [`CMD_SET_SELF_COLLIDE`] has run. Rejected, and
/// nothing changed, for an empty run, a run past the end or a bad tag. Result: 1.
pub const CMD_SET_PART: u32 = 49;
/// Sets the self-collision mode (plan 016, phases 16.1 and 16.3; ABI 35): `a` = 0 off, 1 on (with
/// activation: only damaged, folded or driven parts collide with the rest of their vessel; see
/// `activate.rs`; the assembler's default), 2 forced (every tagged part active; tests only).
/// Features of one vessel whose part tags are disjoint, one side active, are searched as craft
/// pairs after filter 1 (no shared node, no direct live link); they are solved like any craft pair
/// but start no ghost and no contact event. Hashed (with every part tag) from the first one on.
/// Sending 1 while already 1 changes nothing. Rejected for any other mode. Result: 1.
pub const CMD_SET_SELF_COLLIDE: u32 = 50;
/// Sets or removes the planet (plan 020, phase 20.1; ABI 36; brief D2): `a` = 0 sets it with
/// `f[0..3]` = centre (world metres), `f[3]` = ground radius `R`, `f[4]` = surface gravity `g0`
/// (m/s²), `f[5]` = sea radius (0 for none); `a` = 1 removes it (flat gravity again). Gravity is
/// then `−μ (p − c) / r³` with `μ = g0 R²`, a solid ball inside `R / 2`. Hashed from the first one
/// on. Rejected, and nothing changed, for a radius not finite or not above zero, a surface gravity
/// not finite or below zero, a sea radius not finite or below zero, a centre not finite, or `a`
/// above 1. Result: 1.
pub const CMD_SET_PLANET: u32 = 51;
/// Sets or removes the planet's ground (plan 020, phase 20.3; ABI 37): an exact sphere at the
/// planet's ground radius, rock with friction `f[0]`. `a` = 0 sets it, `a` = 1 removes it. It acts
/// only while a planet is set and no flat terrain is; flat terrain wins. Hashed from the first one
/// on. Rejected, and nothing changed, for a friction not finite or below zero, setting it with no
/// planet or with flat terrain, or `a` above 1. Result: 1.
///
/// Phase 20.4 (ABI 38): `b` is the face grid size `n` (see [`crate::planet_ground`]): 0 for the
/// exact sphere, else 2 to 129 with `n − 1` a power of two, every height zero, all rock. Rejected
/// for any other `b`. Setting it again starts a fresh ground (no patch, no surface table).
///
/// With planet ground and no flat terrain, `CMD_SET_SURFACE` and `CMD_SURFACE_CELLS` write the
/// planet ground's table and its face cells (cell `f·(n − 1)² + i + j·(n − 1)`), and the deform
/// grid commands place and move its fine patch: `CMD_SET_DEFORM_GRID` with `a` = anchor face,
/// `f[0..3]` = `u0`, `v0`, `du` (rejected unless a face grid exists, `du` a power of two, the
/// corner whole spacings and the window inside `|u|, |v| ≤ 1.25`; `b` = 0 a fresh patch, `b` = 1
/// carries the old patch's dents where the windows overlap (phase 20.6, for re-anchoring on the
/// next face), any other `b` rejected); `CMD_MOVE_DEFORM_GRID` by
/// `f[0..2]` whole spacings, rejected if the window would leave that range.
pub const CMD_SET_PLANET_GROUND: u32 = 52;
/// Writes up to six radial heights of the planet ground's face grids (phase 20.4, ABI 38): `a` =
/// first index (`f·n² + i + j·n`), `b` = count 1 to 6, `f[0..b]` metres above the ground radius.
/// A vertex on a face edge has one height, its canonical face's (the first face in the order
/// `+x, −x, +y, −y, +z, −z` it lies on): writing it there writes every copy; writing a copy is
/// accepted and changes nothing. The fine patch keeps its heights. Rejected, and nothing changed,
/// with no face grid, a range past the end, or a height not finite or not inside half the ground
/// radius either way. Result: 1.
pub const CMD_PLANET_HEIGHTS: u32 = 53;
/// Adds a character (ABI 42, plan 028, phase 28.0; see [`crate::character`]): `a` = the torso node
/// (it rides a rigid body), `b` = the first foot node, `f[0]` = the foot count (the feet are
/// consecutive nodes on that body), `f[1]` = hip height in metres, `f[2]` = twist cap N·m, `f[3]`
/// = hover cap N, `f[4]` = push cap N, `f[5]` = tilt limit in radians (above 0, below π).
/// Rejected, and nothing changed, as `World::add_character` says. Result: the character index.
pub const CMD_ADD_CHARACTER: u32 = 54;
/// Sets a character's move (ABI 42): `a` = character, `f[0..3]` = heading (world, any length; its
/// part across the local up is used), `f[3]` = speed in m/s (not negative). Rejected for an
/// unknown character or a bad number. Result: 1.
pub const CMD_SET_CHARACTER_MOVE: u32 = 55;
/// Sets a character's assist dial (ABI 42): `a` = character, `f[0]` = dial, clamped to `[0, 1]`.
/// Zero: no assist, the character falls like a plain body. Rejected for an unknown character or
/// a bad number. Result: 1.
pub const CMD_SET_CHARACTER_ASSIST: u32 = 56;
/// Makes a tank or fills it with nodes (ABI 43, plan 021, phase 21.1; see [`crate::fuel`]).
/// With `b` = 0 it makes a tank: `f[0]` = capacity in kg (above zero), `f[1]` = the fuel it holds
/// (0 to capacity); result: the tank's index. With `b` = 1 to 3 it adds `b` nodes to tank `a`:
/// `f[2k]` = node index (a whole number), `f[2k + 1]` = its share of the fuel (above zero; a
/// tank's shares are meant to sum to 1). A node's mass as it joins is its fuel-free mass plus its
/// share of the fuel held then, so send this after the node's mass is set. Rejected, and nothing
/// changed, for a bad capacity or level, an unknown tank, a node not live, pinned, already in a
/// tank or listed twice, or a node not heavier than its share of the fuel. Result: 1.
pub const CMD_ADD_TANK: u32 = 57;
/// Feeds a thruster from tanks (ABI 43, plan 021, phase 21.1): `a` = thruster, `b` = how many
/// tanks (1 to 5), `f[0]` = flow in kg/s at full throttle (above zero), `f[1..=b]` = the tanks in
/// draw order, whole numbers. Each step the feed draws `throttle · flow · Δt` from its tanks in
/// order; when they cannot give it all, the thruster burns what is left, sends `EVENT_FLAMEOUT`
/// and its throttle is set to zero after that step's thrust. Rejected, and nothing changed, for an
/// unknown thruster or one already fed, a bad flow, an unknown tank or one listed twice. Result:
/// the feed's index.
pub const CMD_ADD_FEED: u32 = 58;
/// Sets a tank's fuel at once (ABI 43, plan 021, phase 21.1): a valve, a dump or a refuel. `a` =
/// tank, `f[0]` = the new level in kg, 0 to capacity. The tank's nodes take their new masses and
/// keep their velocities; a body they ride is refreshed in place and an asleep one stays asleep.
/// Rejected, and nothing changed, for an unknown tank or a level outside 0 to capacity. Result: 1.
pub const CMD_SET_FUEL: u32 = 59;
/// Fires a decoupler (ABI 45, plan 021, phase 21.3; see [`crate::stage`]): `a` = its break group,
/// `f[0]` = the push impulse in newton-seconds (zero or more), `f[1..4]` = the push direction (any
/// length above zero), from the side pushed back to the side pushed ahead. Breaks every live
/// member of the group, then adds an equal and opposite pair of forces for the coming step whose
/// impulses are `±J` along the direction, shared evenly over the ends behind and ahead; sends
/// `EVENT_STAGED`. Rejected, and nothing changed, as `World::fire_decoupler` says. Result: 1.
pub const CMD_FIRE_DECOUPLER: u32 = 60;
/// Sets the movement clamp's limit (ABI 46, plan 025, phase 25.3a): `f[0]` = the largest speed in
/// metres per second a node or body may move at relative to its island's mean velocity
/// ([`crate::solver::clamp_frame`]), above zero and finite. Rejected, and nothing changed,
/// otherwise. Result: 1.
pub const CMD_SET_MAX_SPEED: u32 = 61;
/// Packs the vessel holding node `a` for rails (plan 025, phase 25.4; [`crate::pack`]): it leaves
/// the solve and the contact search, frozen as it is, and its rigid state (mass, centre, velocity,
/// spin, inertia) is listed for the host (`rc_pack_ptr`). Rejected, and nothing changed, for a node
/// out of range, dead or packed, a vessel with a pinned node, a thruster on it with its throttle
/// above zero, a body shared with another vessel, or no mass. Result: 1. ABI 47.
pub const CMD_PACK_VESSEL: u32 = 62;
/// Unpacks the vessel holding packed node `a` (phase 25.4): moved first by the staged
/// `CMD_SET_MOVE` about its pack centre if one is staged, then given the rigid velocity
/// `f[0..3]` and spin `f[3..6]` (world frame) about its centre. Rejected, and nothing changed, for a
/// node out of range or not packed, a value not finite, or a staged move the teleport refuses.
/// Result: 1. ABI 47.
pub const CMD_UNPACK_VESSEL: u32 = 63;
/// Gimbal of thruster `a` (plan 023, phase 23.1; [`crate::thrust`]). `b` 1 sets it up: `f[0]` the
/// limit in radians on each angle (0 to 0.5), `f[1]` the slew rate in radians per second (above
/// 0), `f[2]` the node that fixes the engine's frame (a live node, not the tail or head); both
/// angles and targets go back to 0. `b` 0 sets the target angles `f[0]` (about the frame's x) and
/// `f[1]` (about its y), radians, held within the limit; rejected for a thruster with no gimbal.
/// Rejected, and nothing changed, for a thruster out of range, another `b` or a value not finite.
/// Result: 1. ABI 48.
pub const CMD_SET_GIMBAL: u32 = 64;
/// Makes beam `a` a rope (`b` 1) or a beam again (`b` 0) (plan 023, phase 23.3;
/// [`crate::world::BEAM_ROPE`]). A rope pulls when stretched past its rest length and gives no
/// force when slack; it breaks at its own `break_strain`, in tension only. Rejected, and nothing
/// changed, for a beam out of range, dead or broken, or another `b`. Result: 1. ABI 49.
pub const CMD_SET_BEAM_ROPE: u32 = 65;
/// Sets a character's gait (ABI 50, plan 028, phase 28.2; see [`crate::character`]). `a` =
/// character. With `b` = 0: the settings, `f[0]` = hip swing in radians, `f[1]` = knee swing in
/// radians (neither negative), `f[2]` = stride in metres a whole cycle carries the body (above
/// zero), `f[3]` = hip and knee servo cap in N·m (not negative), `f[4]` = servo rate in rad/s (above
/// zero). With `b` = 1 to 4: leg `b` (the legs are added in order, so `b` is one more than the
/// legs it already has), `f[0]` = its hip hinge, `f[1]` = its knee hinge (whole joint numbers),
/// `f[2]` = its offset in the cycle, `[0, 1)`. Positive hip angles swing the leg forward and
/// positive knee angles bend the shin back, so the hinges are built that way. Rejected, and nothing
/// changed, for an unknown character or joint, a joint that is not a hinge, a bad number, a leg out
/// of order or a fifth leg. Result: 1.
pub const CMD_SET_CHARACTER_GAIT: u32 = 66;
/// Sets how a character balances (plan 028, phase 28.3): `a` = character, `f[0]` = 1 to level the
/// body with the ground under it or 0 for the local up, `f[1]` = the torque cap in newton-metres of
/// the mid-air righting turn (0: none). Rejected for an unknown character, `f[0]` not 0 or 1, or a
/// negative or non-finite cap. Result: 1.
pub const CMD_SET_CHARACTER_BALANCE: u32 = 67;
/// Sets a hinge's pin-force threshold (ABI 50, plan 028, phase 28.4): `a` = joint, `f[0]` = the
/// force in newtons, above zero (infinity never breaks). A step whose mean pin force passes it
/// leaves the joint dead, with an `EVENT_JOINT_BROKEN` whose value is the threshold, and the next
/// split check puts its two sides in separate vessels. Rejected for an unknown joint, a slider or
/// wheel unit, a dead joint, or a force not above zero. Result: 1.
pub const CMD_SET_JOINT_PIN_BREAK: u32 = 68;
/// Makes a hinge hurtable (ABI 50, plan 028, phase 28.5): `a` = joint, `f[0]` = the mean pin force
/// in newtons that hurts it (above zero; infinity: only a hard landing does), `f[1]` = how far its
/// limits widen once hurt, radians, not negative, `f[2]` = the share of its servo cap it keeps,
/// `[0, 1]`. A hurt hinge sends one `EVENT_JOINT_HURT`; one that is hurtable and then torn also sends
/// `EVENT_LIMB_LOST`. Rejected for an unknown joint, a slider or wheel unit, a dead joint, or a
/// number out of range. Result: 1.
pub const CMD_SET_JOINT_HURT: u32 = 69;
/// Sets what a hard landing does (ABI 50): `a` = character, `f[0]` = the downward speed in m/s that
/// makes a landing hard (0 watches none), `f[1]` = the speed that also hurts the leg joints (above
/// zero; infinity never). Rejected for an unknown character or a bad number. Result: 1.
pub const CMD_SET_CHARACTER_DAMAGE: u32 = 70;
/// Seats a character in a rover (plan 028, phase 28.6; ABI 50): `a` = character, `b` = the seat node,
/// `f[0]` and `f[1]` = two more nodes of the rover (whole numbers; the seat and these three are not
/// on a line), `f[2]` = the change of the seat node's velocity in one step, m/s, that throws the
/// character out (`Infinity`: only by command). At the next step the character becomes one rigid
/// body held to the rover by six beams, with `EVENT_SEATED`. Rejected for an unknown, dead, seated
/// or asked character, nodes that are not three different live nodes outside it, or a limit not
/// above zero. Result: 1.
pub const CMD_SEAT_CHARACTER: u32 = 71;
/// Throws a seated character out at the next step (ABI 50): `a` = character. `EVENT_EJECTED`.
/// Rejected if it is not seated. Result: 1.
pub const CMD_EJECT_CHARACTER: u32 = 72;
/// ABI 51. Shift all live geometry and the ground together. Optional live node guards follow.
pub const CMD_REBASE: u32 = 73;
pub const CMD_REBASE_NODE: u32 = 74;
/// A mesh header (id, revision, anchor xyz, material, vertex and triangle counts), followed
/// by two local xyz vertices per record, then two index triples per record.
pub const CMD_PLANET_MESH: u32 = 75;
pub const CMD_MESH_VERTICES: u32 = 76;
pub const CMD_MESH_INDICES: u32 = 77;
pub const CMD_REMOVE_PLANET_MESH: u32 = 78;
/// Makes a parachute (ABI 52, plan 023, phase 23.4; see [`crate::chute`]) of parts already built:
/// `a` = its aero plate, `b` = its first canopy beam, `f[0]` = how many canopy beams run on from it
/// (none a rope), `f[1]` = how many lines follow them (each a rope), `f[2]` = the packed size as a
/// share of the open size, `(0, 1]`, `f[3]` = the break group that holds it packed, or −1 for
/// none. The canopy takes its packed size and the plate's fraction goes to 0. Rejected, and
/// nothing changed, for an element that is not a plate or is already a chute's, a beam out of
/// range, dead, broken, already a chute's or of the wrong kind, a count that is not a whole number
/// above zero, or a bad share or group. Result: the chute's index.
pub const CMD_ADD_CHUTE: u32 = 79;
/// Opens chute `a` (ABI 52): `f[0]` = the fraction to open to, above the last one and at most 1,
/// `f[1]` = the seconds to get there from where it is (0: at the coming step). The first deploy
/// breaks the chute's tie group. Sends `EVENT_CHUTE_DEPLOYED` with the coming step. Rejected for an
/// unknown chute, a fraction not above the last or above 1, or a time below zero. Result: 1.
pub const CMD_DEPLOY_CHUTE: u32 = 80;
/// A force on the ground spread evenly over a disk for the coming step (ABI 53, plan 030, phase
/// 30.1; see [`crate::surface_load`]): `f[0..3]` = the disk's centre (m), `f[3..6]` = the force on
/// the ground (N), world frame; `a` = the radius in whole millimetres, 1 to 1,000,000; `b` = 0.
/// Only the part along the ground's normal into it compacts soft ground, in the step's stamp pass;
/// no node is touched. Rejected for a number not finite, a radius out of range, `b` not 0, or no
/// ground. Result: how many patch vertices the disk reaches on the ground as it is now (0 off the
/// patch, which is not an error).
pub const CMD_SURFACE_LOAD: u32 = 82;
/// Erosion columns of material row `a`, 1 to 7 (ABI 54, plan 030, phase 30.2; see
/// [`crate::surface_load`]): `f[0]` = loose depth (m; 0 never erodes), `f[1]` = density (kg/m³),
/// `f[2]` = scour threshold `s_c` (Pa), `f[3]` = rate `k_e` (m/s per Pa over it), `f[4]` = `κ`, the
/// share of normal pressure that scours, 0 to 1. One table for the world's ground, flat or planet.
/// From this command on, the patch keeps its compaction and erosion depths. Rejected for row 0 or
/// past the table, a number not finite or below zero, `κ` above 1, or no ground. Result: 1.
pub const CMD_SET_EROSION: u32 = 83;
/// Writes the compaction depth (m) of patch vertices `a .. a + b` (index `i + j · 128`, `b` 1 to
/// 6) from `f[0..b]` (ABI 54, plan 030, phase 30.3), on the flat deform grid or the planet patch:
/// each height becomes `(base − removed) − compaction` at once. With `CMD_PATCH_REMOVED`, a host
/// puts back a landing site it read with `rc_patch_compaction_ptr` and `rc_patch_removed_ptr`, bit
/// for bit. Rejected with no patch, a run past it, a `b` out of range, or a depth not finite, below
/// zero or past the vertex material's max depth (0 for a vertex touching a hard cell). Result: 1.
pub const CMD_PATCH_COMPACTION: u32 = 84;
/// As `CMD_PATCH_COMPACTION`, for the eroded depth; the limit is the material's loose depth, or
/// its crater dig depth (ABI 59) where that is deeper.
pub const CMD_PATCH_REMOVED: u32 = 85;
/// Most depths one `CMD_PATCH_COMPACTION` or `CMD_PATCH_REMOVED` record carries.
pub const DEPTHS_PER_RECORD: u32 = 6;
/// A blast (ABI 55, plan 022, phases 22.1 and 22.2b; see [`crate::blast`]): `f[0..3]` = centre
/// (m), `f[3]` = yield (kg of TNT), `f[4]` = cut-off radius (m), `a` = the vessel it came from,
/// kept in its blast row (`u32::MAX` for none). Starts a shock front at the coming step: every
/// free node within the radius (and the law's reach) takes its impulse as forces from when the
/// front reaches it, over its positive phase (ABI 56), and so does every beam given a blast width
/// (ABI 57); `EVENT_EXPLOSION` at the front's first step. Rejected for a centre that is not finite or a yield or radius not finite and above zero.
/// Result: the number of nodes within reach at the command.
pub const CMD_BLAST: u32 = 81;
/// Sets beam `a`'s blast width, `f[0]` metres (ABI 57, plan 022, phase 22.2c; see
/// [`crate::blast`]): a beam with a width above 0 takes `I · width · length · facing` from a
/// blast's front, half on each end node; 0, the default, catches none. Rejected, and nothing
/// changed, for a beam out of range or dead, or a width not finite or below 0. Result: 1.
pub const CMD_SET_BEAM_BLAST_WIDTH: u32 = 86;
/// Tags tank `a` explosive (ABI 58, plan 022, phase 22.3; see [`crate::explode`]) with `b` = 1:
/// `f[0]` = TNT equivalence (kg of TNT per kg of fuel at full mixing), `f[1]` = rupture speed
/// (m/s), `f[2]`, `f[3]` = the mixing curve's low and high speeds (m/s), `f[4]` = skin (kg/m²),
/// `f[5]` = the share of its own beams that tears it. `b` = 0 clears the tag and any rupture it
/// has waiting. Rejected, and nothing changed, for a tank out of range or already ruptured, `b`
/// above 1, or a tag outside the ranges [`World::set_tank_explosive`] takes. Result: 1.
pub const CMD_SET_TANK_EXPLOSIVE: u32 = 87;
/// Tank `a` fails at the start of the coming step with mixing share `f[0]` in 0..=1 (ABI 58,
/// plan 022, phase 22.3): 0 bursts, above 0 blasts with `fuel · tnt · f[0]` kg of TNT, within the
/// step's cap of ruptures. Rejected for a tank that is not tagged or has ruptured, or a share
/// outside 0..=1. Result: 1.
pub const CMD_EXPLODE: u32 = 88;
/// Crater columns of material row `a`, 1 to 7, with `b` = 0 (ABI 59, plan 022, phase 22.3b; see
/// [`crate::crater`]): `f[0]` = `K` in the crater radius `K · W^0.3` (m per kg^0.3 of TNT; 0 never
/// craters), `f[1]` = depth as a share of the radius, `f[2]` = the deepest a vertex can be cut in
/// all (m), `f[3]` = bulk density (kg/m³). One table for the world's ground, flat or planet. A
/// blast whose front starts while a row craters cuts its crater into the patch that step.
/// Rejected for row 0 or past the table, `b` not 0, a number not finite or below zero, or no
/// ground. Result: 1.
pub const CMD_SET_CRATER: u32 = 89;
/// Set or clear the tangent wind. a = enabled, b = phase seed.
pub const CMD_SET_WEATHER: u32 = 90;
/// Set or clear the thermal. a = enabled, f = base xyz, extent, signed rise.
pub const CMD_SET_THERMAL: u32 = 91;
/// Heat on or off and the surroundings (plan 035, [`crate::heat`]). a = 1 heat moves, 0 everything
/// keeps its temperature and strength. f = air K, sky K under thick air, air exchange W/(m²·K) at
/// 1.225 kg/m³, emissivity 0 to 1, water K.
pub const CMD_SET_HEAT: u32 = 92;
/// Set or add a heat material, with no strength points. a = row, at most one past the last; b =
/// flags ([`crate::heat::MATERIAL_KEEPS_LOSS`]); f = conductivity W/(m·K).
pub const CMD_SET_HEAT_MATERIAL: u32 = 93;
/// Add a strength point to a heat material, hotter than its last and no stronger. a = row; f = K,
/// share of cold strength 0 to 1. At most [`crate::heat::MAX_POINTS`].
pub const CMD_ADD_HEAT_POINT: u32 = 94;
/// a = node; f = heat capacity J/K of its structure (not its fuel; 0 takes no part), outside area m².
pub const CMD_SET_NODE_HEAT: u32 = 95;
/// a = beam; b = heat material row or `u32::MAX` for none; f = metal cross-section m² that carries
/// heat along it.
pub const CMD_SET_BEAM_HEAT: u32 = 96;
/// a = node; f = K.
pub const CMD_SET_TEMPERATURE: u32 = 97;
/// a = node; f = watts put into it (or taken out, below zero) until changed.
pub const CMD_SET_HEAT_POWER: u32 = 98;
/// One moving vortex. a = enabled, b = radius (mm), f = base xyz, peak swirl, east, north (m/s).
pub const CMD_SET_VORTEX: u32 = 99;
/// Lets tank `a` leak and burn (ABI 64, plan 035, phase 35.2b; see [`crate::fire`]): `b` = 1, or 3
/// for a tank that holds its own oxidiser; `f` = leak speed and spark speed (m/s), leak rate
/// (kg/s), heat landing on the craft per kg burned (J), ignition and cook-off wall temperatures
/// (K). `b` = 0 clears it and any leak. The flame starts as [`CMD_SET_TANK_FLAME`] gives it.
/// Rejected for an unknown or burst tank, or a number out of range. Result: 1.
pub const CMD_SET_TANK_FIRE: u32 = 100;
/// The flame of tank `a`, already tagged: `f` = reach and rise (m), the fuel's specific heat
/// (J/(kg·K)), the mixing share of a cook-off (0 bursts, up to 1 blasts). Result: 1.
pub const CMD_SET_TANK_FLAME: u32 = 101;
/// Opens a leak in tagged tank `a` at its node `b` (`u32::MAX`: any), lit where it can burn if
/// `f[0]` is 1 and not if 0. Rejected for a tank that is untagged, burst or empty. Result: 1.
pub const CMD_LEAK_TANK: u32 = 102;
/// Takes the vessel holding node `a` out of the world (ABI 65, plan 038, phase 38.3;
/// [`crate::retire`]): its nodes, beams, bodies and joints go, their slots are free, and only the
/// parked pieces close to it wake. The coming step sends [`crate::event::EVENT_VESSEL_RETIRED`].
/// Rejected, and nothing removed, for a node out of range, dead or packed, a vessel holding a
/// character or a seat one is taking, or a rigid segment lying partly in another. Result: 1.
pub const CMD_RETIRE_VESSEL: u32 = 103;
/// Ties a wind to thruster `a`, or takes it away (ABI 68, plan 034, phase 34.8; see
/// [`crate::stream`]): `b` = 1 sets it, 0 clears it; `f` = disc radius (m, 0.05 to 100), column length
/// (radii, 1 to 40), then the emitting craft's first node and how many nodes it has, which feel
/// nothing (0 nodes: everything feels it). Rejected for an unknown thruster or a number out of
/// range. Result: 1.
pub const CMD_SET_STREAM: u32 = 104;
/// Makes a rigid solid of shapes (ABI 69, plan 031, phase 31.1; see [`crate::solid`]): `a` = 0
/// dynamic, 1 static, `b` = how many records follow for its shapes; `f[0..3]` = velocity, `f[3..6]` =
/// spin of a dynamic one. Each shape is a `CMD_SHAPE`, a `CMD_SHAPE_TURN` and, for a hull, its
/// `CMD_HULL_POINTS`. The whole group is taken or rejected together. Result, on every record of the
/// group: the solid's segment, which is also its body's slot.
pub const CMD_ADD_SOLID: u32 = 105;
/// Adds shapes to never-live segment `a`, which goes rigid with them, or to a static solid; `b` and
/// the records as [`CMD_ADD_SOLID`]. Result: 1.
pub const CMD_ADD_SHAPES: u32 = 106;
/// One shape: `a` = kind (0 sphere, 1 box, 2 capsule along its y, 3 convex hull), `b` = a hull's
/// point count (4 to 64), else 0; `f[0..3]` = its origin in the world, `f[3..6]` = its size (sphere:
/// radius; box: half sizes; capsule: radius, half the length between its ends' centres).
pub const CMD_SHAPE: u32 = 107;
/// The rest of the shape before it: `f[0..4]` = rotation quaternion (w first; normalised here),
/// `f[4]` = density in kg/m³ (`a` = 0) or mass in kg (`a` = 1).
pub const CMD_SHAPE_TURN: u32 = 108;
/// A hull's next two points from its origin, before rotation; the last record of an odd count holds one.
pub const CMD_HULL_POINTS: u32 = 109;
/// Takes every shape off segment `a`; a solid of shapes alone is gone. Rejected when it has none.
/// Result: 1.
pub const CMD_REMOVE_SHAPES: u32 = 110;
/// Adds an analytic ground wave (earthquake or meteor ground shock): `a` = kind
/// (`WAVE_IMPACT = 1`, `WAVE_QUAKE = 2`), `b` = deterministic integer seed, `f[0..3]` = origin
/// `(x, y, z)`, `f[3]` = peak surface speed (m/s, > 0), `f[4]` = cut-off radius (m, > 0),
/// `f[5]` = duration (s, >= 0). Result: wave index, or rejected.
pub const CMD_ADD_GROUND_WAVE: u32 = 111;
/// Adds a transient radial blast afterwind + optional recovery inflow & rising thermal column in
/// Shared Air: `a` = rising thermal peak speed in `0.1 m/s` (0 disables recovery), `b` = recovery
/// duration in `0.1 s`, `f[0..3]` = origin `(x, y, z)`, `f[3]` = cut-off radius (m, > 0),
/// `f[4]` = outward peak wind speed (m/s, >= 0), `f[5]` = outward duration (s, >= 0). Result:
/// event index, or rejected.
pub const CMD_ADD_BLAST_WIND: u32 = 112;
/// Sets how wide a broken hull edge gapes, `f[0]` m, and makes water inside lie level and run
/// ([`crate::pool`]). Zero is off. Result: 1.
pub const CMD_SET_CRACK: u32 = 113;
/// Adds an opening between compartments `a` and `b` ([`crate::hull::NO_COMPARTMENT`]: the sea):
/// `f[0]`, `f[1]` two nodes, `f[2]` how far from the first to the second it is, `f[3]` its area, m².
/// It too makes water run. Result: its index.
pub const CMD_ADD_PASSAGE: u32 = 114;
/// Result slot value for a rejected record.
pub const REJECTED: u32 = u32::MAX;

/// One command record. `repr(C)`; the TypeScript host writes it field by field (`src/commands.ts`).
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Command {
    pub kind: u32,
    pub a: u32,
    pub b: u32,
    pub reserved: u32,
    pub f: [Real; 6],
}

/// Bytes per record (16 for the integers plus six numbers).
pub const COMMAND_BYTES: usize = 16 + 6 * std::mem::size_of::<Real>();
const _: () = assert!(std::mem::size_of::<Command>() == COMMAND_BYTES);

fn finite(v: &[Real]) -> bool {
    v.iter().all(|x| x.is_finite())
}

/// Applies the commands in order. `results[i]` is the new index for an add, 1 for another
/// accepted command and [`REJECTED`] for a rejected one. Returns the number rejected.
pub fn apply_commands(world: &mut World, cmds: &[Command], results: &mut Vec<u32>) -> u32 {
    results.clear();
    let mut rejected = 0;
    let mut rest = cmds;
    let mut kind = 0;
    while let Some(c) = rest.first() {
        if c.kind != kind {
            world.wake_near_changes();
            kind = c.kind;
        }
        // Payload records have no independent meaning. Validate a whole group before publishing
        // anything. A malformed length must never consume an unrelated command.
        let (n, r) = match c.kind {
            CMD_REBASE => {
                let n = c.a as usize;
                let guards = rest[1..].get(..n);
                if guards.is_some_and(|nodes| nodes.iter().all(|g| g.kind == CMD_REBASE_NODE && node_ok(world, g.a)))
                    && shift_ground(world, c) == 1
                {
                    world.rebase_positions(Vec3::new(c.f[0], c.f[1], c.f[2]));
                    (1 + n, 1)
                } else {
                    (1, REJECTED)
                }
            }
            CMD_PLANET_MESH => match crate::planet_mesh::upload(world, rest) {
                Some(n) => (n, 1),
                None => (1, REJECTED),
            },
            CMD_ADD_SOLID | CMD_ADD_SHAPES => match solid_group(world, rest) {
                Some(done) => done,
                None => (1, REJECTED),
            },
            // A run of them shares one pass over the world, each with its own answer.
            CMD_RETIRE_VESSEL => {
                let n = rest.iter().take_while(|c| c.kind == CMD_RETIRE_VESSEL).count();
                let nodes: Vec<u32> = rest[..n].iter().map(|c| c.a).collect();
                for (c, ok) in rest[..n].iter().zip(world.retire_vessels(&nodes)) {
                    results.push(if ok { 1 } else { REJECTED });
                    if !ok {
                        rejected += 1;
                    } else if let Some(tape) = world.tape.as_mut() {
                        tape.last_mut().expect("a tape has a list").push(*c);
                    }
                }
                rest = &rest[n..];
                continue;
            }
            _ => (1, apply_one(world, c)),
        };
        if r == REJECTED {
            rejected += 1;
        } else {
            // A parked island wakes for most commands (phase 20.3). No-op until parking was on.
            world.park_after_command(c);
            if let Some(tape) = world.tape.as_mut() {
                tape.last_mut().expect("a tape has a list").extend_from_slice(&rest[..n]);
            }
        }
        results.resize(results.len() + n, r);
        rest = &rest[n..];
    }
    world.wake_near_changes();
    rejected
}

/// [`CMD_ADD_SOLID`] or [`CMD_ADD_SHAPES`] at the front of `rest`: its record count and result.
fn solid_group(w: &mut World, rest: &[Command]) -> Option<(usize, u32)> {
    let head = &rest[0];
    let n = head.b as usize;
    let mut records = rest[1..].get(..n)?.iter();
    let vec = |f: &[Real]| Vec3::new(f[0], f[1], f[2]);
    let mut specs = Vec::new();
    while let Some(s) = records.next() {
        let t = records.next()?;
        if s.kind != CMD_SHAPE || t.kind != CMD_SHAPE_TURN || t.a > 1 || !finite(&s.f) || !finite(&t.f) {
            return None;
        }
        let count = s.b as usize;
        if (s.a == crate::solid::SHAPE_HULL) != (count > 0) || count > crate::solid::MAX_HULL_POINTS {
            return None;
        }
        let mut points = Vec::with_capacity(count);
        while points.len() < count {
            let p = records.next()?;
            if p.kind != CMD_HULL_POINTS || !finite(&p.f) {
                return None;
            }
            points.push(vec(&p.f[..3]));
            if points.len() < count {
                points.push(vec(&p.f[3..]));
            }
        }
        specs.push(crate::solid::ShapeSpec {
            kind: s.a,
            at: vec(&s.f[..3]),
            size: vec(&s.f[3..]),
            rot: crate::maths::Quat::new(t.f[0], t.f[1], t.f[2], t.f[3]),
            amount: t.f[4],
            by_mass: t.a == 1,
            points,
        });
    }
    let result = if head.kind == CMD_ADD_SHAPES {
        w.add_shapes(head.a, &specs).then_some(1)?
    } else if head.a <= 1 {
        w.add_solid(head.a == 1, vec(&head.f[..3]), vec(&head.f[3..]), &specs)?
    } else {
        return None;
    };
    Some((1 + n, result))
}

fn node_ok(w: &World, i: u32) -> bool {
    i < w.node_count() && w.node_alive(i)
}

fn shift_ground(w: &mut World, c: &Command) -> u32 {
    let [dx, dy, dz, ..] = c.f;
    if (w.planet.is_none() && w.terrain.is_none())
        || (w.planet.is_some() && !crate::planet::planet_shift_ok(dx, dy, dz))
        || (w.terrain.is_some() && !Terrain::ground_shift_ok(dx, dy, dz))
    {
        return REJECTED;
    }
    if let Some(t) = w.terrain.as_mut() {
        t.shift(dx, dy, dz);
        if w.loads.ever {
            t.canonical(false);
        }
    }
    w.shift_planet(dx, dy, dz);
    w.shift_solids(Vec3::new(dx, dy, dz));
    let shift = Vec3::new(dx, dy, dz);
    w.weather.shift(shift);
    for gw in &mut w.ground_waves {
        gw.origin = gw.origin + shift;
    }
    for bw in &mut w.blast_winds {
        bw.origin = bw.origin + shift;
    }
    w.park.crossings = None;
    1
}

/// `CMD_PATCH_COMPACTION` (`removed` false) and `CMD_PATCH_REMOVED`: checks every depth, then
/// writes them all.
fn patch_depths(w: &mut World, c: &Command, removed: bool) -> u32 {
    let (first, count) = (c.a as usize, c.b as usize);
    let n = crate::terrain::GRID_N * crate::terrain::GRID_N;
    if !(1..=DEPTHS_PER_RECORD as usize).contains(&count) || first >= n || count > n - first || !finite(&c.f[0..count]) {
        return REJECTED;
    }
    let material = |w: &World, v: usize| -> Option<Option<u8>> {
        if let Some(t) = w.terrain.as_ref() {
            t.grid.as_ref()?;
            Some(t.grid_material(v))
        } else {
            let g = w.planet_ground.as_ref()?;
            g.patch.as_ref()?;
            Some(g.patch_material(v))
        }
    };
    for k in 0..count {
        let Some(m) = material(w, first + k) else { return REJECTED };
        let limit = match m {
            None => 0.0,
            // A crater cuts past the loose layer, to its row's dig depth (phase 22.3b).
            Some(m) if removed => w.loads.erosion.loose[m as usize].max(w.loads.craters.dig[m as usize]),
            Some(m) => match (w.terrain.as_ref(), w.planet_ground.as_ref()) {
                (Some(t), _) => t.surf_max_depth[m as usize],
                (None, Some(g)) => g.surf_max_depth[m as usize],
                (None, None) => 0.0,
            },
        };
        let d = c.f[k];
        if !(d >= 0.0) || d > limit {
            return REJECTED;
        }
    }
    crate::surface_load::begin(w);
    for k in 0..count {
        if let Some(t) = w.terrain.as_mut() {
            t.set_grid_depth(first + k, removed, c.f[k]);
        } else if let Some(g) = w.planet_ground.as_mut() {
            g.set_patch_depth(first + k, removed, c.f[k]);
        }
    }
    1
}

fn apply_one(w: &mut World, c: &Command) -> u32 {
    match c.kind {
        CMD_ADD_NODE => {
            if !finite(&c.f[0..5]) || c.f[3] < 0.0 || c.f[4] < 0.0 {
                return REJECTED;
            }
            w.add_node(Vec3::new(c.f[0], c.f[1], c.f[2]), c.f[3], c.f[4])
                .index
        }
        CMD_ADD_BEAM => {
            let [rest, compliance, damping, yield_strain, break_strain, _] = c.f;
            if !node_ok(w, c.a)
                || !node_ok(w, c.b)
                || c.a == c.b
                || !finite(&c.f[0..5])
                || rest <= 0.0
                || compliance < 0.0
                || damping < 0.0
                || yield_strain < 0.0
                || break_strain <= 0.0
            {
                return REJECTED;
            }
            w.add_beam(
                c.a,
                c.b,
                BeamSpec {
                    rest,
                    compliance,
                    damping,
                    yield_strain,
                    break_strain,
                },
            )
            .index
        }
        CMD_DELETE_NODE => {
            if !node_ok(w, c.a) {
                return REJECTED;
            }
            w.note_node_going(c.a);
            w.delete_node(c.a);
            1
        }
        CMD_DELETE_BEAM => {
            if c.a >= w.beam_count() || w.beam_flags[c.a as usize] & BEAM_ALIVE == 0 {
                return REJECTED;
            }
            w.delete_beam(c.a);
            1
        }
        CMD_ADD_FORCE => {
            if !node_ok(w, c.a) || !finite(&c.f[0..3]) {
                return REJECTED;
            }
            w.add_force(c.a, Vec3::new(c.f[0], c.f[1], c.f[2]));
            1
        }
        CMD_SET_INV_MASS => {
            if !node_ok(w, c.a) || !c.f[0].is_finite() || c.f[0] < 0.0 {
                return REJECTED;
            }
            w.set_inv_mass(c.a, c.f[0]);
            1
        }
        CMD_SET_TERRAIN => {
            let [x0, z0, cell, friction, _, _] = c.f;
            let sizes_ok = (2..=MAX_GRID).contains(&c.a) && (2..=MAX_GRID).contains(&c.b);
            if !sizes_ok || !finite(&c.f[0..4]) || cell <= 0.0 || friction < 0.0 {
                return REJECTED;
            }
            w.terrain = Some(Terrain::flat(c.a, c.b, x0, z0, cell, friction));
            1
        }
        CMD_TERRAIN_HEIGHTS => {
            let Some(t) = w.terrain.as_ref() else {
                return REJECTED;
            };
            let count = c.b as usize;
            let start = c.a as usize;
            if !(1..=6).contains(&count)
                || start + count > t.height_count()
                || !finite(&c.f[0..count])
            {
                return REJECTED;
            }
            w.note_heights(start, &c.f[0..count]);
            if let Some(t) = w.terrain.as_mut() {
                t.heights[start..start + count].copy_from_slice(&c.f[0..count]);
            }
            1
        }
        CMD_ADD_THRUSTER => {
            if !node_ok(w, c.a)
                || !node_ok(w, c.b)
                || c.a == c.b
                || !c.f[0].is_finite()
                || c.f[0] < 0.0
            {
                return REJECTED;
            }
            w.add_thruster(c.a, c.b, c.f[0])
        }
        CMD_ADD_TANK => {
            if c.b == 0 {
                return w.add_tank(c.f[0], c.f[1]).unwrap_or(REJECTED);
            }
            let n = c.b as usize;
            if n > 3 {
                return REJECTED;
            }
            let mut list = [(0u32, 0.0 as Real); 3];
            for k in 0..n {
                let x = c.f[2 * k];
                if !(x.is_finite() && x >= 0.0 && x.fract() == 0.0 && x < w.pos.len() as Real) {
                    return REJECTED;
                }
                list[k] = (x as u32, c.f[2 * k + 1]);
            }
            if w.add_tank_nodes(c.a, &list[..n]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_PACK_VESSEL => {
            if w.pack_vessel(c.a) {
                1
            } else {
                REJECTED
            }
        }
        CMD_UNPACK_VESSEL => {
            let (v, s) = (Vec3::new(c.f[0], c.f[1], c.f[2]), Vec3::new(c.f[3], c.f[4], c.f[5]));
            if w.unpack_vessel(c.a, v, s) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_MAX_SPEED => {
            let v = c.f[0];
            if v.is_finite() && v > 0.0 {
                w.max_speed = v;
                1
            } else {
                REJECTED
            }
        }
        CMD_FIRE_DECOUPLER => {
            if !finite(&c.f[0..4]) {
                return REJECTED;
            }
            if w.fire_decoupler(c.a, c.f[0], Vec3::new(c.f[1], c.f[2], c.f[3])) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_FUEL => {
            if w.set_fuel(c.a, c.f[0]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_ADD_FEED => {
            let n = c.b as usize;
            if n == 0 || n > 5 {
                return REJECTED;
            }
            let mut tanks = [0u32; 5];
            for k in 0..n {
                let x = c.f[1 + k];
                if !(x.is_finite() && x >= 0.0 && x.fract() == 0.0 && x < u32::MAX as Real) {
                    return REJECTED;
                }
                tanks[k] = x as u32;
            }
            w.add_feed(c.a, c.f[0], &tanks[..n]).unwrap_or(REJECTED)
        }
        CMD_SET_THROTTLE => {
            if c.a >= w.thruster_count() || !(0.0..=1.0).contains(&c.f[0]) {
                return REJECTED;
            }
            // A packed vessel's thrusters stay off (phase 25.4): it would burn fuel with no push.
            let t = c.a as usize;
            if c.f[0] != 0.0 && w.any_packed() && (w.node_packed(w.thr_tail[t]) || w.node_packed(w.thr_head[t])) {
                return REJECTED;
            }
            w.thr_throttle[c.a as usize] = c.f[0];
            1
        }
        CMD_ADD_CHUTE => {
            let whole = |x: Real| x.is_finite() && x >= 1.0 && x.fract() == 0.0 && x <= u32::MAX as Real;
            let [canopy, lines, packed, tie, ..] = c.f;
            if !whole(canopy) || !whole(lines) || !packed.is_finite() {
                return REJECTED;
            }
            let tie = if tie == -1.0 {
                crate::world::NO_GROUP
            } else if tie.is_finite() && tie >= 0.0 && tie.fract() == 0.0 && tie < u32::MAX as Real {
                tie as u32
            } else {
                return REJECTED;
            };
            w.add_chute(c.a, c.b, canopy as u32, lines as u32, packed, tie).unwrap_or(REJECTED)
        }
        CMD_SURFACE_LOAD => {
            if !finite(&c.f) || c.a == 0 || c.a > crate::surface_load::MAX_LOAD_RADIUS_MM || c.b != 0 {
                return REJECTED;
            }
            let centre = Vec3::new(c.f[0], c.f[1], c.f[2]);
            let reach = if let Some(t) = w.terrain.as_ref() {
                t.load_reach(centre, c.a)
            } else if let (Some(g), Some(p)) = (w.planet_ground.as_ref(), w.planet.as_ref()) {
                g.load_reach(p.centre, p.radius, centre, c.a)
            } else {
                return REJECTED;
            };
            crate::surface_load::begin(w);
            w.loads.list.push(crate::surface_load::SurfaceLoad { centre, force: Vec3::new(c.f[3], c.f[4], c.f[5]), radius_mm: c.a });
            reach
        }
        CMD_SET_EROSION => {
            let [loose, density, scour, rate, kappa, _] = c.f;
            let row = c.a as usize;
            if row == 0 || row >= MAX_MATERIALS || c.b != 0 || !finite(&c.f[0..5]) || c.f[0..5].iter().any(|&x| x < 0.0) || kappa > 1.0 {
                return REJECTED;
            }
            if w.terrain.is_none() && w.planet_ground.is_none() {
                return REJECTED;
            }
            crate::surface_load::begin(w);
            let e = &mut w.loads.erosion;
            e.loose[row] = loose;
            e.density[row] = density;
            e.scour[row] = scour;
            e.rate[row] = rate;
            e.kappa[row] = kappa;
            1
        }
        CMD_PATCH_COMPACTION | CMD_PATCH_REMOVED => patch_depths(w, c, c.kind == CMD_PATCH_REMOVED),
        CMD_SET_CRATER => {
            let row = c.a as usize;
            if row == 0 || row >= MAX_MATERIALS || c.b != 0 || !finite(&c.f[0..4]) || c.f[0..4].iter().any(|&x| x < 0.0) {
                return REJECTED;
            }
            if w.terrain.is_none() && w.planet_ground.is_none() {
                return REJECTED;
            }
            let k = &mut w.loads.craters;
            k.radius[row] = c.f[0];
            k.depth[row] = c.f[1];
            k.dig[row] = c.f[2];
            k.density[row] = c.f[3];
            1
        }
        CMD_DEPLOY_CHUTE => {
            if w.deploy_chute(c.a, c.f[0], c.f[1]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_BEAM_ROPE => {
            if c.a >= w.beam_count() || !w.beam_alive(c.a) || c.b > 1 {
                return REJECTED;
            }
            let k = c.a as usize;
            if c.b == 1 {
                w.beam_flags[k] |= crate::world::BEAM_ROPE;
            } else {
                w.beam_flags[k] &= !crate::world::BEAM_ROPE;
            }
            1
        }
        CMD_SET_BEAM_BLAST_WIDTH => {
            if c.a >= w.beam_count() || !w.beam_alive(c.a) || !c.f[0].is_finite() || c.f[0] < 0.0 {
                return REJECTED;
            }
            w.beam_blast_width[c.a as usize] = c.f[0];
            if c.f[0] > 0.0 {
                w.beam_blast_on = true;
            }
            1
        }
        CMD_SET_TANK_EXPLOSIVE => {
            let ok = match c.b {
                1 => w.set_tank_explosive(c.a, c.f[0], c.f[1], c.f[2], c.f[3], c.f[4], c.f[5]),
                0 => w.clear_tank_explosive(c.a),
                _ => false,
            };
            if ok { 1 } else { REJECTED }
        }
        CMD_EXPLODE => {
            if w.explode_tank(c.a, c.f[0]) { 1 } else { REJECTED }
        }
        CMD_SET_GIMBAL => {
            let t = c.a as usize;
            if c.a >= w.thruster_count() || !finite(&c.f[0..3]) {
                return REJECTED;
            }
            match c.b {
                0 => {
                    if w.thr_gim_ref[t] == crate::island::NO_NODE {
                        return REJECTED;
                    }
                    w.thr_gim_target[t] = [c.f[0], c.f[1]];
                }
                1 => {
                    let (lim, rate, r) = (c.f[0], c.f[1], c.f[2]);
                    if !(0.0..=0.5).contains(&lim) || !(rate > 0.0) || !(r >= 0.0 && r.fract() == 0.0 && r < u32::MAX as Real) {
                        return REJECTED;
                    }
                    let r = r as u32;
                    if !node_ok(w, r) || r == w.thr_tail[t] || r == w.thr_head[t] {
                        return REJECTED;
                    }
                    w.thr_gim_ref[t] = r;
                    w.thr_gim_ref_gen[t] = w.node_gen[r as usize];
                    w.thr_gim_limit[t] = lim;
                    w.thr_gim_rate[t] = rate;
                    w.thr_gim_target[t] = [0.0; 2];
                    w.thr_gim_angle[t] = [0.0; 2];
                    w.gimbals_used = true;
                }
                _ => return REJECTED,
            }
            1
        }
        CMD_REMOVE_SHAPES => {
            if w.remove_shapes(c.a) {
                1
            } else {
                REJECTED
            }
        }
        CMD_ADD_SEGMENT => match w.add_segment(c.a, c.b, c.f[0], c.f[1]) {
            Some(index) => index,
            None => REJECTED,
        },
        CMD_SET_NODE_SEGMENT => {
            if w.assign_node_segment(c.a, c.b) {
                1
            } else {
                REJECTED
            }
        }
        CMD_MAKE_RIGID => {
            let made = if c.b == u32::MAX {
                w.make_rigid(&[c.a])
            } else {
                w.make_rigid(&[c.a, c.b])
            };
            made.unwrap_or(REJECTED)
        }
        CMD_RELEASE_RIGID => {
            if w.segment_body(c.a) != crate::body::NO_BODY && w.release(&[c.a]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_ADD_JOINT => {
            let whole = |x: Real| x >= 0.0 && x < 4_294_967_296.0 && x == (x as u32) as Real;
            if !(whole(c.f[0]) && whole(c.f[1]) && whole(c.f[2]) && whole(c.f[3])) {
                return REJECTED;
            }
            let nodes = [
                c.a,
                c.f[0] as u32,
                c.f[2] as u32,
                c.b,
                c.f[1] as u32,
                c.f[3] as u32,
            ];
            w.add_joint(nodes, c.f[4], c.f[5]).unwrap_or(REJECTED)
        }
        CMD_ADD_SLIDER => {
            let whole = |x: Real| x >= 0.0 && x < 4_294_967_296.0 && x == (x as u32) as Real;
            if !(whole(c.f[0]) && whole(c.f[1]) && whole(c.f[2]) && whole(c.f[3])) {
                return REJECTED;
            }
            let nodes = [
                c.a,
                c.f[0] as u32,
                c.f[2] as u32,
                c.b,
                c.f[1] as u32,
                c.f[3] as u32,
            ];
            w.add_slider(nodes, c.f[4], c.f[5]).unwrap_or(REJECTED)
        }
        CMD_ADD_WHEEL => w
            .add_wheel(c.a, c.b, c.f[0], c.f[1], c.f[2], c.f[3], c.f[4])
            .unwrap_or(REJECTED),
        CMD_ADD_WHEEL_UNIT => {
            let whole = |x: Real| x >= 0.0 && x < 4_294_967_296.0 && x == (x as u32) as Real;
            if !(whole(c.f[0]) && whole(c.f[1]) && whole(c.f[2]) && whole(c.f[3])) {
                return REJECTED;
            }
            let nodes = [
                c.a,
                c.f[0] as u32,
                c.f[2] as u32,
                c.b,
                c.f[1] as u32,
                c.f[3] as u32,
            ];
            w.add_wheel_unit(nodes, c.f[4], c.f[5]).unwrap_or(REJECTED)
        }
        CMD_SET_UNIT => {
            if w.set_unit(c.a, c.f[0], c.f[1], c.f[2], c.f[3], c.f[4], c.f[5]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_UNIT_SPIN => {
            if w.set_unit_spin(c.a, c.f[0], c.f[1]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_SLIDER_SPRING => {
            if w.set_slider_spring(c.a, c.f[0], c.f[1], c.f[2]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_JOINT_TARGET => {
            if w.set_joint_target(c.a, c.b, c.f[0], c.f[1], c.f[2]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_JOINT_LOCK => {
            if c.b > 1 {
                return REJECTED;
            }
            if w.set_joint_lock(c.a, c.b == 1, c.f[0]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_SLEEPING => {
            // The loose pieces' settings (phase 38.6): still steps, and the nudge a blast must beat.
            use crate::park::{LOOSE_NUDGE_MAX, LOOSE_SETTLE_MIN, PARK_STEPS};
            // The third: a woken one stays whole until it could be hurt (phase 38.10).
            let (settle, nudge, whole) = (c.f[0], c.f[1], c.f[2]);
            let settle_ok = settle == 0.0
                || settle >= LOOSE_SETTLE_MIN as Real && settle <= PARK_STEPS as Real && settle == settle as u32 as Real;
            let nudge_ok = nudge >= 0.0 && nudge <= LOOSE_NUDGE_MAX;
            let whole_ok = whole == 0.0 || whole == 1.0;
            if c.a > 4 || !settle_ok || !nudge_ok || !whole_ok || c.a < 2 && (settle != 0.0 || nudge != 0.0 || whole != 0.0) {
                return REJECTED;
            }
            w.set_sleeping(c.a >= 1);
            w.set_parking(c.a >= 2);
            w.park.loose_settle = settle as u32;
            w.park.loose_nudge = nudge;
            w.whole.on = whole == 1.0;
            w.sleep.flight_rest = c.a >= 3;
            w.sleep.air_rest = c.a == 4;
            if c.a < 3 {
                w.sleep.wet.clear();
            }
            if c.a != 4 {
                w.sleep.air.clear();
            }
            1
        }
        CMD_BREAK_BEAM => {
            if c.a >= w.beam_count() || !w.beam_alive(c.a) {
                return REJECTED;
            }
            let k = c.a as usize;
            w.beam_flags[k] |= crate::world::BEAM_BROKEN;
            w.last_lambda[k] = 0.0;
            w.vessel_structure_changed();
            w.act_beam_broke(c.a);
            1
        }
        CMD_SET_WEATHER | CMD_SET_THERMAL | CMD_SET_VORTEX => {
            use crate::weather::{Breeze, Thermal, Vortex};
            if c.a > 1 || !finite(&c.f) {
                return REJECTED;
            }
            let mut next = w.weather;
            if c.kind == CMD_SET_WEATHER {
                let [east, north, shear, gust, ..] = c.f;
                next.breeze = if c.a == 0 {
                    None
                } else if east.abs() <= 500. && north.abs() <= 500.
                    && (-1.0..=2.).contains(&shear) && (0.0..=1.).contains(&gust) {
                    let origin = next.breeze.map_or(Vec3::ZERO, |b| b.origin);
                    Some(Breeze { east, north, shear, gust, seed: c.b, origin })
                } else {
                    return REJECTED;
                };
            } else if c.kind == CMD_SET_THERMAL {
                let [x, y, z, extent, rise, _] = c.f;
                next.thermal = if c.a == 0 {
                    None
                } else if (0.1..=100_000.).contains(&extent) && rise.abs() <= 200. {
                    Some(Thermal { base: Vec3::new(x, y, z), extent, rise })
                } else {
                    return REJECTED;
                };
            } else {
                let [x, y, z, speed, east, north] = c.f;
                next.vortex = if c.a == 0 {
                    None
                } else if (100..=100_000_000).contains(&c.b)
                    && (0.0..=500.).contains(&speed) && east.abs() <= 500. && north.abs() <= 500. {
                    Some(Vortex { base: Vec3::new(x, y, z), radius: c.b as Real / 1000.,
                        speed, east, north, start: w.weather_tick() })
                } else {
                    return REJECTED;
                };
            }
            w.change_weather(next);
            1
        }
        CMD_SET_STREAM => {
            let [radius, reach, first, count, ..] = c.f;
            let index = |x: Real| x >= 0.0 && x <= u32::MAX as Real && x == x.floor();
            let ok = match c.b {
                0 => w.clear_stream(c.a),
                1 if finite(&c.f) && index(first) && index(count) => w.set_stream(crate::stream::Stream {
                    thruster: c.a, radius, reach, own_first: first as u32, own_count: count as u32,
                }),
                _ => false,
            };
            if ok { 1 } else { REJECTED }
        }
        CMD_SET_HEAT => {
            let [air, sky, exchange, emissivity, water, _] = c.f;
            let warm = |t: Real| (1.0..=20_000.0).contains(&t);
            if c.a > 1 || !finite(&c.f) || !warm(air) || !warm(sky) || !warm(water)
                || !(0.0..=1e5).contains(&exchange) || !(0.0..=1.0).contains(&emissivity) {
                return REJECTED;
            }
            // Read before the arrays are first sized: new nodes start at the air's temperature.
            let h = &mut w.heat;
            (h.on, h.air, h.sky, h.exchange, h.emissivity, h.water) = (c.a == 1, air, sky, exchange, emissivity, water);
            w.heat_ready();
            1
        }
        CMD_SET_HEAT_MATERIAL => {
            let at = c.a as usize;
            if !finite(&c.f) || at > w.heat.materials.len() || at >= 256 || c.b > 1 || !(0.0..=1e5).contains(&c.f[0]) {
                return REJECTED;
            }
            w.heat_ready();
            let m = crate::heat::HeatMaterial { conductivity: c.f[0], flags: c.b, strength: Vec::new() };
            if at == w.heat.materials.len() {
                w.heat.materials.push(m);
            } else {
                w.heat.materials[at] = m;
            }
            1
        }
        CMD_ADD_HEAT_POINT => {
            let [kelvin, share, ..] = c.f;
            let Some(m) = w.heat.materials.get_mut(c.a as usize) else { return REJECTED };
            let last = m.strength.last().copied().unwrap_or((0.0, 1.0));
            if !finite(&c.f) || kelvin <= last.0 || !(0.0..=last.1).contains(&share) || m.strength.len() >= crate::heat::MAX_POINTS {
                return REJECTED;
            }
            m.strength.push((kelvin, share));
            1
        }
        CMD_SET_NODE_HEAT => {
            let [capacity, area, ..] = c.f;
            if !finite(&c.f) || !node_ok(w, c.a) || capacity < 0.0 || area < 0.0 {
                return REJECTED;
            }
            w.heat_ready();
            w.heat.capacity[c.a as usize] = capacity;
            w.heat.area[c.a as usize] = area;
            1
        }
        CMD_SET_BEAM_HEAT => {
            if !finite(&c.f) || c.a >= w.beam_count() || !w.beam_alive(c.a) || c.f[0] < 0.0
                || (c.b != crate::heat::NO_MATERIAL && c.b as usize >= w.heat.materials.len()) {
                return REJECTED;
            }
            w.heat_ready();
            let k = c.a as usize;
            let carries = w.heat.materials.get(c.b as usize).map_or(0.0, |m| m.conductivity);
            w.heat.material[k] = c.b;
            w.heat.conductance[k] = if w.rest0[k] > 0.0 { carries * c.f[0] / w.rest0[k] } else { 0.0 };
            w.heat_touch_beam(k);
            1
        }
        CMD_SET_TEMPERATURE | CMD_SET_HEAT_POWER => {
            let v = c.f[0];
            let temperature = c.kind == CMD_SET_TEMPERATURE;
            if !finite(&c.f) || !node_ok(w, c.a) || (temperature && !(0.0..=1e6).contains(&v)) {
                return REJECTED;
            }
            w.heat_ready();
            if w.heat.capacity[c.a as usize] <= 0.0 {
                return REJECTED;
            }
            if temperature { w.heat_set_temperature(c.a, v) } else { w.heat_set_power(c.a, v) }
            1
        }
        CMD_SET_TANK_FIRE => {
            let [leak_speed, spark_speed, leak_rate, heat, ignition, cook_off] = c.f;
            let spec = crate::fire::FireSpec {
                leak_speed, spark_speed, leak_rate, heat, ignition, cook_off,
                own_oxidiser: c.b == 3, reach: 1.2, rise: 1.1, specific_heat: 2000.0, cook_mix: 0.0,
            };
            let ok = match c.b {
                0 => w.set_tank_fire(c.a, None),
                1 | 3 => w.set_tank_fire(c.a, Some(spec)),
                _ => false,
            };
            if ok { 1 } else { REJECTED }
        }
        CMD_SET_TANK_FLAME => {
            let [reach, rise, specific_heat, cook_mix, ..] = c.f;
            let Some(old) = w.fire.spec.get(c.a as usize).copied().flatten() else { return REJECTED };
            let spec = crate::fire::FireSpec { reach, rise, specific_heat, cook_mix, ..old };
            if w.set_tank_fire(c.a, Some(spec)) { 1 } else { REJECTED }
        }
        CMD_LEAK_TANK => {
            let spark = c.f[0] == 1.0;
            if (spark || c.f[0] == 0.0) && w.leak_tank(c.a, c.b, spark) { 1 } else { REJECTED }
        }
        CMD_SET_AIR => {
            let [rho0, height, wx, wy, wz, sound] = c.f;
            if !finite(&c.f) || rho0 < 0.0 || height < 0.0 || sound <= 0.0 {
                return REJECTED;
            }
            w.air = crate::aero::Air {
                ever: true,
                rho0,
                scale_height: height,
                wind: Vec3::new(wx, wy, wz),
                sound_speed: sound,
            };
            1
        }
        CMD_ADD_AERO_ELEMENT => {
            if !finite(&c.f) {
                return REJECTED;
            }
            w.add_aero_element(c.a, c.f).unwrap_or(REJECTED)
        }
        CMD_ADD_AERO_NODE => {
            if !finite(&c.f) {
                return REJECTED;
            }
            if w.add_aero_node(c.a, c.b, c.f[0]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_AERO_FRAME => {
            let whole = |x: Real| x >= 0.0 && x < 4_294_967_296.0 && x == (x as u32) as Real;
            if !(whole(c.f[0]) && whole(c.f[1]) && whole(c.f[2])) {
                return REJECTED;
            }
            let frame = [c.b, c.f[0] as u32, c.f[1] as u32, c.f[2] as u32];
            if w.set_aero_frame(c.a, frame) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_AERO_DEFLECTION => {
            if w.set_aero_deflection(c.a, c.f[0]) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_SURFACE => {
            let [k, cp, mu, bearing, depth, _] = c.f;
            let row = c.a as usize;
            if row == 0
                || row >= MAX_MATERIALS
                || !finite(&c.f[0..5])
                || k <= 0.0
                || cp < 0.0
                || mu < 0.0
                || bearing < 0.0
                || depth < 0.0
            {
                return REJECTED;
            }
            if let Some(t) = w.terrain.as_mut() {
                t.set_material(row, k, cp, mu, bearing, depth);
            } else if let Some(g) = w.planet_ground.as_mut() {
                g.set_material(row, k, cp, mu, bearing, depth);
            } else {
                return REJECTED;
            }
            1
        }
        CMD_SURFACE_CELLS => {
            let count = c.b as usize;
            let start = c.a as usize;
            let (cells, ever): (&mut Vec<u8>, &mut bool) = if let Some(t) = w.terrain.as_mut() {
                (&mut t.cell_material, &mut t.surface_ever)
            } else if let Some(g) = w.planet_ground.as_mut() {
                (&mut g.cell_material, &mut g.surface_ever)
            } else {
                return REJECTED;
            };
            if !(1..=CELLS_PER_RECORD).contains(&count) || start + count > cells.len() {
                return REJECTED;
            }
            let numbers = count.div_ceil(IDS_PER_NUMBER);
            let packed = &c.f[0..numbers];
            if !packed.iter().all(|&x| x >= 0.0 && x < PACK_LIMIT && x == (x as u64) as Real) {
                return REJECTED;
            }
            for k in 0..count {
                let digit = (packed[k / IDS_PER_NUMBER] as u64 >> (3 * (k % IDS_PER_NUMBER))) & 7;
                cells[start + k] = digit as u8;
            }
            *ever = true;
            1
        }
        CMD_SET_DEFORM_GRID => {
            let Some(t) = w.terrain.as_mut() else {
                let Some(g) = w.planet_ground.as_mut() else {
                    return REJECTED;
                };
                let [u0, v0, du, ..] = c.f;
                if g.n == 0 || c.b > 1 || !finite(&c.f[0..3]) || !g.patch_ok(c.a, u0, v0, du) {
                    return REJECTED;
                }
                if c.b == 1 {
                    g.reanchor_patch(c.a, u0, v0, du, w.loads.ever);
                } else {
                    g.set_patch(c.a, u0, v0, du);
                }
                return 1;
            };
            let (x0, z0) = (c.f[0], c.f[1]);
            if !finite(&c.f[0..2]) || !t.grid_corner_ok(x0, z0) {
                return REJECTED;
            }
            t.set_grid(x0, z0);
            1
        }
        CMD_MOVE_DEFORM_GRID => {
            let Some(t) = w.terrain.as_mut() else {
                let Some(g) = w.planet_ground.as_mut() else {
                    return REJECTED;
                };
                let (dx, dz) = (c.f[0], c.f[1]);
                let whole = |v: Real| v.is_finite() && v.abs() < 1.0e9 && v == v.floor();
                if !whole(dx) || !whole(dz) || !g.patch_move_ok(dx as i64, dz as i64) {
                    return REJECTED;
                }
                g.move_patch(dx as i64, dz as i64);
                if w.loads.ever {
                    g.canonical(false);
                }
                crate::surface_load::wake_moved_window(w, dx, dz);
                return 1;
            };
            let Some(g) = t.grid.as_ref() else {
                return REJECTED;
            };
            let (dx, dz) = (c.f[0], c.f[1]);
            let whole = |v: Real| v.is_finite() && v.abs() < 1.0e9 && v == v.floor();
            if !whole(dx) || !whole(dz) {
                return REJECTED;
            }
            let (di, dj) = (dx as i64, dz as i64);
            let step = crate::terrain::GRID_CELL;
            if !t.grid_corner_ok(g.x0 + di as Real * step, g.z0 + dj as Real * step) {
                return REJECTED;
            }
            t.move_grid(di, dj);
            if w.loads.ever {
                t.canonical(false);
            }
            crate::surface_load::wake_moved_window(w, dx, dz);
            1
        }
        CMD_SET_WATER => {
            let [level, density, ..] = c.f;
            if !finite(&c.f[0..2]) || density < 0.0 {
                return REJECTED;
            }
            w.water = crate::water::Water {
                ever: true,
                level,
                density,
                ..Default::default()
            };
            1
        }
        CMD_ADD_WAVE => {
            let [dx, dz, length, amp, q, _] = c.f;
            if !finite(&c.f) || !w.water.add_wave(dx, dz, length, amp, q) {
                return REJECTED;
            }
            w.water.count - 1
        }
        CMD_ADD_HULL_TRI => {
            let [third, comp, e0, e1, e2, _] = c.f;
            let whole = |v: Real| v.is_finite() && v.abs() < 4.0e9 && v == v.floor();
            if !whole(third) || !whole(comp) || third < 0.0 || comp < -1.0 {
                return REJECTED;
            }
            if ![e0, e1, e2].iter().all(|&e| whole(e) && e >= 0.0) {
                return REJECTED;
            }
            let comp = if comp < 0.0 { crate::hull::NO_COMPARTMENT } else { comp as u32 };
            let edge = |e: Real| if e == 0.0 { crate::hull::NO_BEAM } else { e as u32 - 1 };
            match w.add_hull_tri_edges(c.a, c.b, third as u32, comp, [edge(e0), edge(e1), edge(e2)]) {
                Some(t) => t,
                None => REJECTED,
            }
        }
        CMD_SET_COLLIDE => {
            if c.a > 1 {
                return REJECTED;
            }
            let mut masks = [0u32; 6];
            for (k, &v) in c.f.iter().enumerate() {
                if !(v.is_finite() && v >= 0.0 && v < 16_777_216.0 && v == v.floor()) {
                    return REJECTED;
                }
                masks[k] = v as u32;
            }
            if w.set_collide(c.a == 1, c.b, &masks) {
                1
            } else {
                REJECTED
            }
        }
        CMD_ADD_COARSE_SHAPE => {
            let [radius, part, ..] = c.f;
            if !(part.is_finite() && part >= 0.0 && part < 4.0e9 && part == part.floor()) {
                return REJECTED;
            }
            w.add_coarse_shape(c.a, c.b, radius, part as u32).unwrap_or(REJECTED)
        }
        CMD_DOCK => {
            let [compliance, damping, yield_strain, break_strain, ..] = c.f;
            if !node_ok(w, c.a)
                || !node_ok(w, c.b)
                || c.a == c.b
                || !finite(&c.f[0..4])
                || compliance < 0.0
                || damping < 0.0
                || yield_strain < 0.0
                || break_strain <= 0.0
            {
                return REJECTED;
            }
            let rest = (w.pos[c.b as usize] - w.pos[c.a as usize]).length();
            if !(rest > 0.0) {
                return REJECTED;
            }
            let k = w
                .add_beam(
                    c.a,
                    c.b,
                    BeamSpec {
                        rest,
                        compliance,
                        damping,
                        yield_strain,
                        break_strain,
                    },
                )
                .index;
            w.vessel_structure_changed();
            k
        }
        CMD_SET_CONTACT => {
            let [mu, recovery, ..] = c.f;
            if !(mu.is_finite() && mu >= 0.0 && recovery.is_finite() && recovery > 0.0) {
                return REJECTED;
            }
            w.collide.contact = Some((mu, recovery));
            1
        }
        CMD_SET_STRUCT_DAMP => {
            let rate = c.f[0];
            let end = c.a as u64 + c.b as u64;
            if c.b == 0 || end > w.node_count() as u64 || !(rate.is_finite() && rate >= 0.0) {
                return REJECTED;
            }
            for i in c.a..c.a + c.b {
                if w.node_alive(i) {
                    w.struct_damp[i as usize] = rate;
                }
            }
            if rate != 0.0 {
                w.struct_damp_on = true;
            }
            1
        }
        CMD_ADD_BREAK_GROUP => {
            let share = c.f[0];
            if !(share.is_finite() && share > 0.0 && share <= 1.0) {
                return REJECTED;
            }
            w.group_share.push(share);
            w.group_beams.push(Vec::new());
            w.group_share.len() as u32 - 1
        }
        CMD_ADD_GROUP_BEAMS => {
            let g = c.a as usize;
            let n = c.b as usize;
            if g >= w.group_share.len() || n == 0 || n > 6 {
                return REJECTED;
            }
            let mut ks = [0u32; 6];
            for i in 0..n {
                let x = c.f[i];
                if !(x.is_finite() && x >= 0.0 && x.fract() == 0.0 && x < w.beam_count() as Real) {
                    return REJECTED;
                }
                let k = x as u32;
                if !w.beam_alive(k) || w.beam_group[k as usize] != crate::world::NO_GROUP || ks[..i].contains(&k) {
                    return REJECTED;
                }
                ks[i] = k;
            }
            for &k in &ks[..n] {
                w.beam_group[k as usize] = c.a;
                w.group_beams[g].push(k);
            }
            w.group_beams[g].sort_unstable();
            1
        }
        CMD_SET_MOVE => {
            let shift = Vec3::new(c.f[0], c.f[1], c.f[2]);
            let rot = Vec3::new(c.f[3], c.f[4], c.f[5]);
            w.set_move(shift, rot) as u32
        }
        CMD_MOVE_VESSEL => w.move_vessel(c.a, Vec3::new(c.f[0], c.f[1], c.f[2]), c.b) as u32,
        CMD_SHIFT_GROUND => shift_ground(w, c),
        CMD_REMOVE_PLANET_MESH => crate::planet_mesh::remove(w, c.a, c.b).map_or(REJECTED, |_| 1),
        CMD_SET_PLANET => match c.a {
            0 => {
                let [x, y, z, radius, g0, sea] = c.f;
                match crate::planet::Planet::new(Vec3::new(x, y, z), radius, g0, sea) {
                    Some(p) => {
                        w.set_planet(Some(p));
                        1
                    }
                    None => REJECTED,
                }
            }
            1 => {
                w.set_planet(None);
                1
            }
            _ => REJECTED,
        },
        CMD_SET_PLANET_GROUND => match c.a {
            0 => {
                let mu = c.f[0];
                let n = c.b;
                if !(mu.is_finite() && mu >= 0.0)
                    || w.planet.is_none()
                    || w.terrain.is_some()
                    || !(n == 0 || crate::planet_ground::grid_size_ok(n))
                {
                    return REJECTED;
                }
                w.planet_ground = Some(if n == 0 {
                    crate::planet_ground::PlanetGround::sphere(mu)
                } else {
                    crate::planet_ground::PlanetGround::with_grid(mu, n)
                });
                w.planet_ground_ever = true;
                1
            }
            1 => {
                w.planet_ground = None;
                w.planet_ground_ever = true;
                1
            }
            _ => REJECTED,
        },
        CMD_ADD_CHARACTER => {
            let whole = |x: Real| x >= 1.0 && x < 4_294_967_296.0 && x == (x as u32) as Real;
            if !whole(c.f[0]) || !finite(&c.f[1..6]) {
                return REJECTED;
            }
            w.add_character(c.a, c.b, c.f[0] as u32, c.f[1], c.f[2], c.f[3], c.f[4], c.f[5])
                .unwrap_or(REJECTED)
        }
        CMD_SET_CHARACTER_MOVE => {
            if !finite(&c.f[0..4]) || !w.set_character_move(c.a, Vec3::new(c.f[0], c.f[1], c.f[2]), c.f[3]) {
                return REJECTED;
            }
            1
        }
        CMD_SET_CHARACTER_ASSIST => {
            if !finite(&c.f[0..1]) || !w.set_character_assist(c.a, c.f[0]) {
                return REJECTED;
            }
            1
        }
        CMD_SET_JOINT_PIN_BREAK => {
            if !w.set_joint_pin_break(c.a, c.f[0]) {
                return REJECTED;
            }
            1
        }
        CMD_SET_JOINT_HURT => {
            if c.f[0].is_nan() || !finite(&c.f[1..3]) || !w.set_joint_hurt(c.a, c.f[0], c.f[1], c.f[2]) {
                return REJECTED;
            }
            1
        }
        CMD_SEAT_CHARACTER => {
            let whole = |x: Real| x >= 0.0 && x < 4.0e9 && x == x.trunc();
            if !whole(c.f[0]) || !whole(c.f[1]) || c.f[2].is_nan() || !w.seat_character(c.a, c.b, c.f[0] as u32, c.f[1] as u32, c.f[2]) {
                return REJECTED;
            }
            1
        }
        CMD_EJECT_CHARACTER => {
            if !w.eject_character(c.a) {
                return REJECTED;
            }
            1
        }
        CMD_BLAST => {
            let centre = Vec3::new(c.f[0], c.f[1], c.f[2]);
            match w.blast(centre, c.f[3], c.f[4], c.a) {
                Some(n) => n,
                None => REJECTED,
            }
        }
        CMD_SET_CHARACTER_DAMAGE => {
            if c.f[1].is_nan() || !finite(&c.f[0..1]) || !w.set_character_damage(c.a, c.f[0], c.f[1]) {
                return REJECTED;
            }
            1
        }
        CMD_SET_CHARACTER_BALANCE => {
            if !finite(&c.f) || (c.f[0] != 0.0 && c.f[0] != 1.0) || !w.set_character_balance(c.a, c.f[0] == 1.0, c.f[1]) {
                return REJECTED;
            }
            1
        }
        CMD_SET_CHARACTER_GAIT => {
            if !finite(&c.f) {
                return REJECTED;
            }
            if c.b == 0 {
                if !w.set_character_gait(c.a, c.f[0], c.f[1], c.f[2], c.f[3], c.f[4]) {
                    return REJECTED;
                }
                return 1;
            }
            let whole = |x: Real| x >= 0.0 && x < 4_294_967_296.0 && x == (x as u32) as Real;
            let have = match w.chars.get(c.a as usize) {
                Some(s) => s.leg_count,
                None => return REJECTED,
            };
            // f[3] is the ankle joint plus one, 0 for none.
            if c.b != have + 1 || !whole(c.f[0]) || !whole(c.f[1]) || !whole(c.f[3]) {
                return REJECTED;
            }
            let ankle = (c.f[3] as u32).checked_sub(1);
            if !w.add_character_leg(c.a, c.f[0] as u32, c.f[1] as u32, ankle, c.f[2]) {
                return REJECTED;
            }
            1
        }
        CMD_PLANET_HEIGHTS => {
            let (Some(g), Some(p)) = (w.planet_ground.as_mut(), w.planet.as_ref()) else {
                return REJECTED;
            };
            let count = c.b as usize;
            let start = c.a as usize;
            let half = 0.5 * p.radius;
            if g.n == 0
                || !(1..=6).contains(&count)
                || start + count > g.height_count()
                || !c.f[0..count].iter().all(|&h| h.is_finite() && h.abs() < half)
            {
                return REJECTED;
            }
            for k in 0..count {
                g.write_height(start + k, c.f[k]);
            }
            1
        }
        CMD_SET_PART => {
            let tag = c.f[0];
            if !(tag.is_finite() && tag >= 0.0 && tag < 4.0e9 && tag == tag.floor()) {
                return REJECTED;
            }
            if w.set_part(c.a, c.b, tag as u32) {
                1
            } else {
                REJECTED
            }
        }
        CMD_SET_SELF_COLLIDE => {
            if c.a != crate::collide::SELF_OFF && c.a != crate::collide::SELF_ON && c.a != crate::collide::SELF_FORCED {
                return REJECTED;
            }
            if c.a == crate::collide::SELF_ON && w.collide.self_mode == Some(c.a) {
                return 1;
            }
            w.collide.self_mode = Some(c.a);
            // 16.2: turning it on marks every tagged node new (its rest overlaps are captured at
            // the next search); turning it off empties the rest-overlap table. Activation state
            // (16.3) starts empty in either on mode.
            w.collide.act_clear();
            if c.a == crate::collide::SELF_OFF {
                w.collide.rest_clear();
            } else {
                w.rest_mark_tagged();
            }
            1
        }
        CMD_ADD_COMPARTMENT => match w.add_compartment(c.f[0]) {
            Some(i) => i,
            None => REJECTED,
        },
        CMD_SET_CRACK => if w.set_crack(c.f[0]) { 1 } else { REJECTED },
        CMD_ADD_PASSAGE => {
            let node = |v: Real| if v >= 0.0 && v < u32::MAX as Real && v.fract() == 0.0 { v as u32 } else { u32::MAX };
            w.add_passage(c.a, c.b, node(c.f[0]), node(c.f[1]), c.f[2], c.f[3]).unwrap_or(REJECTED)
        }
        CMD_ADD_GROUND_WAVE => {
            use crate::ground_wave::{GroundWave, MAX_GROUND_WAVES, WAVE_IMPACT, WAVE_QUAKE};
            if (c.a != WAVE_IMPACT && c.a != WAVE_QUAKE)
                || w.ground_waves.len() >= MAX_GROUND_WAVES
                || !c.f[0..6].iter().all(|v| v.is_finite())
                || !(c.f[3] > 0.0 && c.f[4] > 0.0 && c.f[5] >= 0.0)
            {
                return REJECTED;
            }
            let idx = w.ground_waves.len() as u32;
            w.ground_waves.push(GroundWave {
                kind: c.a,
                seed: c.b,
                origin: Vec3::new(c.f[0], c.f[1], c.f[2]),
                peak_speed: c.f[3],
                radius: c.f[4],
                duration: c.f[5],
                start_step: w.step_count,
            });
            idx
        }
        CMD_ADD_BLAST_WIND => {
            use crate::weather::{
                BlastWind, MAX_BLAST_RECOVERY_DURATION, MAX_BLAST_RISE_SPEED, MAX_BLAST_WINDS,
                MAX_BLAST_WIND_SPEED,
            };
            let rise_speed = (c.a as Real) * 0.1;
            let recovery_duration = (c.b as Real) * 0.1;
            if w.blast_winds.len() >= MAX_BLAST_WINDS
                || !c.f[0..6].iter().all(|v| v.is_finite())
                || !(c.f[3] > 0.0 && c.f[4] >= 0.0 && c.f[4] <= MAX_BLAST_WIND_SPEED && c.f[5] >= 0.0)
                || rise_speed > MAX_BLAST_RISE_SPEED
                || recovery_duration > MAX_BLAST_RECOVERY_DURATION
                || (c.f[4] == 0.0 && (rise_speed == 0.0 || recovery_duration == 0.0))
            {
                return REJECTED;
            }
            let idx = w.blast_winds.len() as u32;
            let radius = c.f[3];
            let has_rec = rise_speed > 0.0 && recovery_duration > 0.0;
            w.blast_winds.push(BlastWind {
                origin: Vec3::new(c.f[0], c.f[1], c.f[2]),
                start_step: w.step_count,
                radius,
                outward_speed: c.f[4],
                outward_duration: c.f[5],
                inward_speed: if has_rec { rise_speed * 0.35 } else { 0.0 },
                rise_speed: if has_rec { rise_speed } else { 0.0 },
                column_radius: if has_rec { radius * 0.35 } else { 0.0 },
                recovery_duration: if has_rec { recovery_duration } else { 0.0 },
            });
            idx
        }
        _ => REJECTED,
    }
}
