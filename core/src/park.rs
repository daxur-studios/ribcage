//! The parked tier (plan 020, phase 20.3; brief D4): a whole island at rest on the ground is frozen
//! in place with zero velocity and skipped by the solve, the estimate and the sleep pass, until
//! something wakes it.
//!
//! **Switched on** by `CMD_SET_SLEEPING` mode 2 (sleeping on, with parking; ABI 37). Modes 0 and 1
//! are what they always were, so a world that never sent mode 2 hashes as before. Parking is
//! offered on flat ground too, but no recorded flat scene sends mode 2.
//!
//! **The park rule**, checked on each island when the islands are built, for an island with no
//! parked node: every movable node has stayed within [`PARK_DRIFT`] of one spot for [`PARK_STEPS`]
//! steps in a row, no host force or thrust acts on it, no wake is pending, and it is grounded: a movable
//! node within [`PARK_GAP`] of the ground (flat terrain or the planet's sphere), a pinned node, or
//! a hull node afloat. With no ground and no water nothing parks. An island whose characters all
//! stand at rest uses [`CHARACTER_PARK_DRIFT`] instead, and one holding a character that is down
//! or rising never parks (plan 028, phase 28.7). The island's movable nodes get
//! [`NODE_PARKED`], their velocities and their bodies' velocities become zero, and the island is
//! skipped from that step on. Joints may park: the whole island freezes together, and no rigid
//! body spans a joint.
//!
//! **The slow rest** (plan 038, phase 38.1). Wreckage leaning on other pieces sinks through the pile
//! at a few millimetres a second for minutes: one contact pass a substep leaves that much. So an
//! island also parks once every node has moved slower than [`PARK_DRIFT`] in [`SLOW_LEAVE`] steps
//! (20 mm/s) for [`SLOW_STEPS`] in a row. That could be meant, so it is not offered to an island
//! with a character, a hull node under water (a ship going down slowly) or a joint being driven
//! somewhere. Something falling over speeds up well past it before the time is up.
//!
//! **Loose pieces** (plan 038, phase 38.6). `CMD_SET_SLEEPING` may carry two settings for loose
//! pieces only: rocks, crates and wreckage, not craft. A loose piece is a vessel of at most
//! [`LOOSE_NODES`] nodes with no thruster, wheel, character, hull or working joint, or a rigid
//! solid of shapes alone. The first setting
//! is how many still steps it needs instead of [`PARK_STEPS`], to go rigid (`crate::sleep`) and to
//! park. The second is how far a blast must be able to slide it, m, before it wakes a parked one,
//! instead of [`PARK_DRIFT`] (`crate::blast`). Both zero, the default, leave the rules as they were.
//!
//! **Solids** (plan 031). A solid of shapes alone has no node, so its shapes carry the flag and the
//! still count, and it is grounded by a contact with the ground or a static solid, or afloat. A
//! parked one is in no island; [`crate::solid_contact`] wakes what something awake reaches.
//!
//! **Wakes.** A parked island wakes whole, with zero velocity, so waking adds no energy, and goes
//! back to what its segments were (rigid sleep or live):
//! - a host force on one of its nodes, or a thruster on one of them with a throttle above zero
//!   (checked at the start of a step, before the sleep pass);
//! - a joint target or lock command on one of its joints, or a mass command on one of its nodes;
//! - an island that holds parked and unparked movable nodes (a live craft touching it, the 8.6
//!   touch rule, or a node joined to it);
//! - soft ground that moved under it (plan 038, phase 38.1): a stamp, a surface load or a crater
//!   lowered a vertex of the deform grid or the planet's fine patch beside one of its nodes. Moving
//!   that grid or patch wakes only what stands at the edges of its old or new window.
//! - a build, wing, wheel, decoupler, parachute or fuel command: only the craft it names;
//! - changing an indexed terrain window wakes only the groups over its old or new footprint.
//!   An atomic frame shift moves the parking anchors with the craft and leaves them parked.
//! - a deleted node wakes the craft it was part of and what may have leaned on it, and a changed
//!   terrain height what stands over the cells around it ([`crate::near`]);
//! - weather edits check the pressure change at parked elements. Strong periodic gusts
//!   block new rests for exposed elements during the air pass (see `crate::weather`).
//! - any other accepted command but the read-only ones, a staged move, a force or a throttle: it
//!   wakes every parked island (the host changed the world);
//! - sleeping switched off or back to mode 1.
//!
//! Each wake is one [`EVENT_UNPARK`] per island, `index` its lowest movable node and `value` the
//! reason (a `sleep::WAKE_*`). Each park is one [`EVENT_PARK`], `value` its movable node count.
//!
//! **Hash.** Once mode 2 has been sent: the switch and each node's still count; the parked flag is
//! a node flag, hashed with them. Each node's anchor is hashed too, and the loose pieces' settings
//! while either is set.

use crate::body::NO_BODY;
use crate::event::{Event, EVENT_PARK, EVENT_UNPARK};
use crate::island::Island;
use crate::real::{Real, Vec3};
use crate::segment::NO_SEGMENT;
use crate::character::{CHAR_STANDING, GAIT_MIN_SPEED, SEAT_SEATED};
use crate::sleep::{CONTACT_WAKE_SPEED, SETTLE_STEPS, WAKE_CRAFT, WAKE_FORCE, WAKE_JOINT, WAKE_OFF, WAKE_THRUST};
use crate::world::{World, NODE_ALIVE};

/// Set on every movable node of a parked island. Part of the state hash with the other flags.
pub const NODE_PARKED: u32 = 8;

/// A node within this of its anchor, m, counts as still; leaving it moves the anchor there and
/// restarts the count. One that took [`PARK_STEPS`] or more to leave is slower than the bound and
/// stays still ([`STILL_SLOW`]): the parts of a pile each creep past their anchors at a different
/// moment, and would otherwise never all be still at once (plan 038, phase 38.1).
///
/// Measured from position, not stored velocity: a resting node's stored velocity keeps the contact
/// solve's per-substep push, and a resting craft's nodes jitter by up to 0.02 mm a step in a cycle
/// of a few steps (more than any per-step speed bound under 1 mm/s allows) while staying in place,
/// and one resting on a slope creeps by well under 1 mm/s.
/// One millimetre over [`PARK_STEPS`] is R5's drift bound before parking.
pub const PARK_DRIFT: Real = 0.001;
/// The same bound for an island with a standing character that was told to stand (plan 028, phase
/// 28.7). A body on a balance assist sways a millimetre or two for seconds after it stops; freezing
/// a creep of a few millimetres a second is not seen. It covers whatever the character's island
/// holds, what it stands on included.
pub const CHARACTER_PARK_DRIFT: Real = 0.004;
/// Still steps in a row before an island may park: one second, the sleep pass's quiet run.
pub const PARK_STEPS: u32 = crate::sleep::QUIET_STEPS;
/// Most live nodes a loose piece has: a crate, a rock or a broken-off part, not a building.
pub const LOOSE_NODES: u32 = 64;
/// Fewest still steps the loose pieces' setting may ask for. Something thrown up hangs within
/// [`PARK_DRIFT`] of its top for a step or two, and a rocking stone turns back as briefly.
pub const LOOSE_SETTLE_MIN: u32 = 10;
/// Farthest nudge the loose pieces' setting may ignore, m.
pub const LOOSE_NUDGE_MAX: Real = 0.1;
/// In [`Park::still`]: the node took at least [`PARK_STEPS`] over its last [`PARK_DRIFT`]. The
/// count beside it runs from the new anchor, so a node that then speeds up loses both.
pub const STILL_SLOW: u32 = 1 << 31;
/// The part of [`Park::still`] that counts the steps since the anchor moved.
pub const STILL_COUNT: u32 = 0xffff;
/// The rest of it, from this bit: the steps in a row at the slow rest's speed before that.
const CREEP_SHIFT: u32 = 16;
const CREEP_MAX: u32 = 0x7fff;
/// A node that takes at least this many steps over [`PARK_DRIFT`] creeps slowly enough to rest.
pub const SLOW_LEAVE: u32 = 3;
/// Steps in a row of creeping before the slow rest: five seconds.
pub const SLOW_STEPS: u32 = 5 * PARK_STEPS;
/// A movable node with its gap to the ground under this, m, grounds its island.
pub const PARK_GAP: Real = crate::contact::CONTACT_SKIN;

/// A wake from a command other than a joint's, a force or a throttle.
pub const WAKE_COMMAND: u32 = 11;
/// A wake from a character command (plan 028): only the character's own island wakes.
pub const WAKE_CHARACTER: u32 = 12;
/// A wake because a surface load moved the ground under the island (plan 030, phase 30.1).
pub const WAKE_GROUND: u32 = crate::surface_load::WAKE_GROUND;

const CHAR_IDLE: u8 = 1;
const CHAR_BUSY: u8 = 2;
const CHAR_GETTING_UP: u8 = 4;

#[derive(Clone, Debug, Default)]
pub struct Park {
    /// Parking is on (sleeping mode 2).
    pub on: bool,
    /// Mode 2 has been sent at least once: the state below is hashed from then.
    pub ever: bool,
    /// Per node: steps in a row within [`PARK_DRIFT`] of its anchor ([`STILL_COUNT`], saturating),
    /// the steps in a row it crept before that, and [`STILL_SLOW`]; zero while parked.
    pub still: Vec<u32>,
    /// Per node: its anchor, where its still run began.
    pub last: Vec<Vec3>,
    /// Per node: [`CHARACTER_PARK_DRIFT`] is its bound. Set from the islands and the characters
    /// before each solve, so it is neither hashed nor saved.
    pub rest: Vec<bool>,
    /// Still steps a loose piece needs, or 0 for the usual [`PARK_STEPS`].
    pub loose_settle: u32,
    /// How far a blast must be able to slide a parked loose piece to wake it, m, or 0 for the usual.
    pub loose_nudge: Real,
    /// Per vessel id at the step's start: it is a loose piece. Empty unless a setting above is on.
    /// Derived at the start of every step, so neither hashed nor saved.
    pub loose: Vec<bool>,
    /// Wakes asked for since the last step: (node, reason). Not hashed: emptied by the next step.
    pub pending: Vec<(u32, u32)>,
    /// A wake of every parked island asked for since the last step (its reason), or 0.
    pub wake_all: u32,
    /// Derived from parked element positions and the moving storm. Latest tick first.
    pub(crate) crossings: Option<Vec<(u64, u32)>>,
    /// Derived only on demand, in world coordinates.
    pub(crate) air_index: Option<crate::park_air::Index>,
    /// Groups parked whole (plan 038, phase 38.2): the movable nodes of each island that was
    /// skipped parked, every one parked, ascending. Remembered between steps
    /// so a group still parked whole is left out of the island build instead of being found
    /// again. Derived from the flags: neither hashed nor saved, and rebuilt by the next steps.
    pub(crate) groups: Vec<Vec<u32>>,
    /// Per remembered group: still parked whole and joined to nothing live this step.
    pub(crate) active: Vec<bool>,
    /// Per node, only while the islands are built: its active group, or `u32::MAX`. Empty
    /// otherwise, and then the build leaves nothing out.
    pub(crate) left_out: Vec<u32>,
}

/// A node's still count lets its island park, when it needs `steps` still ones.
fn still_enough(still: u32, steps: u32) -> bool {
    still & STILL_SLOW != 0 || still & STILL_COUNT >= steps
}

/// A still count ([`Park::still`]) after one more step, in which its anchor `moved` or did not, for
/// something that needs `steps` still ones to park.
pub(crate) fn next_still(still: u32, moved: bool, steps: u32) -> u32 {
    let count = still & STILL_COUNT;
    if moved {
        let crept = (still >> CREEP_SHIFT & CREEP_MAX) + count + 1;
        return if count >= steps { STILL_SLOW } else { 0 }
            | if count + 1 >= SLOW_LEAVE { crept.min(CREEP_MAX) << CREEP_SHIFT } else { 0 };
    }
    if count < STILL_COUNT { still + 1 } else { still }
}

/// The same for the slow rest.
fn slow_enough(still: u32) -> bool {
    (still >> CREEP_SHIFT & CREEP_MAX) + (still & STILL_COUNT) >= SLOW_STEPS
}

impl World {
    /// `CMD_SET_SLEEPING` mode 2 (`park` true) or modes 0 and 1.
    pub(crate) fn set_parking(&mut self, park: bool) {
        if park {
            self.park.ever = true;
        } else if self.park.on {
            self.park.wake_all = WAKE_OFF;
        }
        self.park.on = park;
    }

    /// Finds the loose pieces of this step. No-op unless one of their settings is on.
    pub(crate) fn park_find_loose(&mut self) {
        self.park.loose.clear();
        if !self.park.on || self.park.loose_settle == 0 && self.park.loose_nudge == 0.0 && !self.whole.on {
            return;
        }
        let mut nodes = vec![0u32; self.vessel_ids() as usize];
        for i in 0..self.pos.len() as u32 {
            if let Some(n) = nodes.get_mut(self.node_vessel(i) as usize) {
                *n += self.node_alive(i) as u32;
            }
        }
        let mut loose: Vec<bool> = nodes.iter().map(|&n| n > 0 && n <= LOOSE_NODES).collect();
        let mut craft = |i: u32| {
            if let Some(l) = loose.get_mut(self.node_vessel(i) as usize) {
                *l = false;
            }
        };
        self.thr_tail.iter().for_each(|&i| craft(i));
        self.wheel_nodes.iter().flatten().for_each(|&i| craft(i));
        self.chars.iter().for_each(|c| craft(c.node));
        self.hull.a.iter().for_each(|&i| craft(i));
        for j in 0..self.joint_nodes.len() {
            if !self.joint_dead[j] {
                self.joint_nodes[j].iter().for_each(|&i| craft(i));
            }
        }
        self.park.loose = loose;
    }

    /// Vessel `v` was a loose piece at the step's start.
    pub(crate) fn is_loose(&self, v: u32) -> bool {
        self.park.loose.get(v as usize).copied().unwrap_or(false)
    }

    /// Still steps vessel `v` needs before it rests.
    pub(crate) fn settle_steps(&self, v: u32) -> u32 {
        if self.park.loose_settle > 0 && self.is_loose(v) { self.park.loose_settle } else { PARK_STEPS }
    }

    /// Still steps a solid of shapes alone needs before it rests: it has nothing a craft has, so it
    /// is always a loose piece.
    pub(crate) fn solid_settle(&self) -> u32 {
        if self.park.loose_settle > 0 { self.park.loose_settle } else { PARK_STEPS }
    }

    pub fn node_parked(&self, i: u32) -> bool {
        self.node_flags[i as usize] & NODE_PARKED != 0
    }

    /// Per segment: a node of it is parked or packed (phase 25.4). All false before parking or
    /// packing was ever on.
    pub(crate) fn parked_segments(&self) -> Vec<bool> {
        let mut out = vec![false; self.seg_parent.len()];
        if !self.park.ever && !self.pack.ever {
            return out;
        }
        for i in 0..self.pos.len() {
            let s = self.node_segment[i];
            if s != NO_SEGMENT && self.node_flags[i] & (NODE_PARKED | crate::pack::NODE_PACKED) != 0 {
                out[s as usize] = true;
            }
        }
        out
    }

    /// After an accepted command: the wake it asks for, if any.
    pub(crate) fn park_after_command(&mut self, c: &crate::command::Command) {
        use crate::command::*;
        if !self.park.ever {
            return;
        }
        match c.kind {
            // Spatial wind queues its own pressure-based wakes on edits.
            // A stream wakes what it pushes when it blows.
            CMD_SET_WEATHER | CMD_SET_THERMAL | CMD_SET_VORTEX | CMD_SET_STREAM => {}
            // Heat moves nothing by itself; a tick that leaves a loaded beam weak wakes its craft.
            CMD_SET_HEAT | CMD_SET_HEAT_MATERIAL | CMD_ADD_HEAT_POINT | CMD_SET_NODE_HEAT | CMD_SET_BEAM_HEAT
            | CMD_SET_TEMPERATURE | CMD_SET_HEAT_POWER => {}
            // Terrain streaming has already queued wakes in the affected windows.
            CMD_PLANET_MESH | CMD_REMOVE_PLANET_MESH => {}
            // Read at the start of the step, or nothing that moves a node.
            // Packing moves nothing; an unpacked craft that lands on a parked one wakes it by the
            // touch rule (phase 25.4).
            // A surface load wakes only what stands on ground it moved, after the step
            // ([`crate::surface_load::WAKE_GROUND`]).
            CMD_REBASE | CMD_ADD_FORCE | CMD_SET_THROTTLE | CMD_SET_GIMBAL | CMD_SET_MOVE | CMD_SET_SLEEPING | CMD_PACK_VESSEL | CMD_UNPACK_VESSEL | CMD_SURFACE_LOAD => {}
            // A blast, ground wave, or blast wind queues its own wakes for what it reaches.
            CMD_BLAST | CMD_ADD_GROUND_WAVE | CMD_ADD_BLAST_WIND => {}
            // A blast width moves nothing until a blast comes, and that blast wakes what it
            // reaches (plan 022, phase 22.2c).
            CMD_SET_BEAM_BLAST_WIDTH => {}
            // A tag moves nothing; a tank that bursts or blasts wakes its own nodes when it acts
            // (plan 022, phase 22.3).
            CMD_SET_TANK_EXPLOSIVE | CMD_EXPLODE => {}
            // It queued the wakes of what stood close to the piece ([`crate::retire`]).
            CMD_RETIRE_VESSEL => {
                if !self.shapes.is_empty() {
                    self.park.wake_all = WAKE_COMMAND;
                }
            }
            // They noted what they changed; the end of the run wakes what is close ([`crate::near`]).
            CMD_DELETE_NODE | CMD_TERRAIN_HEIGHTS => {}
            // A leak wakes its craft when it runs (plan 035, phase 35.2b).
            CMD_SET_TANK_FIRE | CMD_SET_TANK_FLAME | CMD_LEAK_TANK => {}
            // The grid's or the patch's move queued the wakes at the edges of its windows.
            CMD_MOVE_DEFORM_GRID => {}
            // New slots, and settings that move nothing at rest. A new piece that touches a parked
            // one wakes it by the touch rule.
            CMD_ADD_SOLID | CMD_ADD_NODE | CMD_ADD_SEGMENT | CMD_ADD_BREAK_GROUP | CMD_ADD_GROUP_BEAMS | CMD_ADD_COMPARTMENT | CMD_ADD_AERO_ELEMENT
            | CMD_ADD_FEED | CMD_SET_PART | CMD_SET_SELF_COLLIDE | CMD_SET_COLLIDE | CMD_SET_STRUCT_DAMP => {}
            // The craft at both ends.
            CMD_ADD_BEAM | CMD_ADD_THRUSTER | CMD_ADD_JOINT | CMD_ADD_SLIDER | CMD_ADD_WHEEL | CMD_ADD_WHEEL_UNIT | CMD_ADD_HULL_TRI
            | CMD_ADD_COARSE_SHAPE | CMD_DOCK => self.park.pending.extend([(c.a, WAKE_COMMAND), (c.b, WAKE_COMMAND)]),
            CMD_SET_NODE_SEGMENT => self.park.pending.push((c.a, WAKE_COMMAND)),
            // A new craft's segment is the newest, so it is looked for from the end.
            // Something may have stood on what is gone.
            CMD_REMOVE_SHAPES => self.park.wake_all = WAKE_COMMAND,
            CMD_MAKE_RIGID | CMD_RELEASE_RIGID | CMD_ADD_SHAPES => {
                for s in [c.a, if c.kind == CMD_MAKE_RIGID { c.b } else { NO_SEGMENT }] {
                    if s != NO_SEGMENT {
                        if let Some(i) = self.node_segment.iter().rposition(|&x| x == s) {
                            self.park.pending.push((i as u32, WAKE_COMMAND));
                        }
                    }
                }
            }
            // Both sides of a beam that is gone, or slack.
            CMD_BREAK_BEAM | CMD_DELETE_BEAM | CMD_SET_BEAM_ROPE => self.park_wake_beam(c.a),
            CMD_FIRE_DECOUPLER => {
                for k in self.group_beams.get(c.a as usize).cloned().unwrap_or_default() {
                    self.park_wake_beam(k);
                }
            }
            CMD_SET_AERO_DEFLECTION | CMD_ADD_AERO_NODE | CMD_SET_AERO_FRAME => self.park_wake_element(c.a),
            CMD_DEPLOY_CHUTE => {
                if let Some(&e) = self.chutes.plate.get(c.a as usize) {
                    self.park_wake_element(e);
                }
            }
            // `CMD_ADD_CHUTE` names the plate, which is on the craft.
            CMD_ADD_CHUTE => self.park_wake_element(c.a),
            // Fuel is weight. `CMD_ADD_TANK` with no nodes names no tank yet.
            CMD_SET_FUEL => self.park_wake_tank(c.a),
            CMD_ADD_TANK => {
                if c.b != 0 {
                    self.park_wake_tank(c.a);
                }
            }
            CMD_SET_JOINT_TARGET | CMD_SET_JOINT_LOCK | CMD_SET_JOINT_PIN_BREAK | CMD_SET_JOINT_HURT | CMD_SET_SLIDER_SPRING | CMD_SET_UNIT
            | CMD_SET_UNIT_SPIN => {
                if let Some(ns) = self.joint_nodes.get(c.a as usize) {
                    self.park.pending.push((ns[0], WAKE_JOINT));
                }
            }
            // One node's mass: its own craft wakes. A node pinned until now wakes a parked craft it
            // touches by the touch rule when the islands are next built.
            CMD_SET_INV_MASS => self.park.pending.push((c.a, WAKE_COMMAND)),
            // A character command wakes the character's own island, and its torso is on it.
            CMD_SET_CHARACTER_MOVE | CMD_SET_CHARACTER_ASSIST | CMD_SET_CHARACTER_GAIT | CMD_SET_CHARACTER_BALANCE | CMD_SET_CHARACTER_DAMAGE | CMD_SEAT_CHARACTER | CMD_EJECT_CHARACTER => {
                if let Some(s) = self.chars.get(c.a as usize) {
                    self.park.pending.push((s.node, WAKE_CHARACTER));
                }
            }
            CMD_ADD_CHARACTER => self.park.pending.push((c.a, WAKE_CHARACTER)),
            _ => {
                if self.park.wake_all == 0 {
                    self.park.wake_all = WAKE_COMMAND;
                }
            }
        }
    }

    fn park_wake_beam(&mut self, k: u32) {
        if let (Some(&a), Some(&b)) = (self.beam_a.get(k as usize), self.beam_b.get(k as usize)) {
            self.park.pending.extend([(a, WAKE_COMMAND), (b, WAKE_COMMAND)]);
        }
    }

    fn park_wake_element(&mut self, e: u32) {
        let el = &self.aero_el;
        let Some((&first, &count)) = el.node_start.get(e as usize).zip(el.node_count.get(e as usize)) else { return };
        for k in first..first + count {
            self.park.pending.push((el.node[k as usize], WAKE_COMMAND));
        }
    }

    fn park_wake_tank(&mut self, t: u32) {
        for &i in self.fuel.nodes.get(t as usize).into_iter().flatten() {
            self.park.pending.push((i, WAKE_COMMAND));
        }
    }

    fn park_size(&mut self) {
        let n = self.pos.len();
        self.park.still.resize(n, 0);
        self.park.rest.resize(n, false);
        let have = self.park.last.len().min(n);
        self.park.last.truncate(have);
        self.park.last.extend_from_slice(&self.pos[have..]);
    }

    fn park_movable(&self, i: usize) -> bool {
        self.node_flags[i] & NODE_ALIVE != 0 && (self.node_body[i] != NO_BODY || self.inv_mass[i] != 0.0)
    }

    // Only air clocks can skip. Keep other ticking sources
    // and outstanding work on the normal step path. The host still supplies
    // the deadline for its own events and any changes to the atmosphere.
    pub(crate) fn air_can_jump(&self) -> bool {
        self.park.on && self.sleep.on && self.park.wake_all == 0 && self.park.pending.is_empty()
            && self.water.count == 0
            && self.blast.fronts.is_empty() && self.explode.pending_tank.is_empty()
            && self.teleport.staged.is_none() && self.loads.list.is_empty()
            && self.chutes.pending.is_empty()
            && self.chutes.plate.iter().zip(&self.chutes.target)
                .all(|(&e, &target)| self.aero_el.deflection[e as usize] >= target)
            && self.thr_throttle.iter().all(|&v| v == 0.)
            // A moving solid can have no nodes. Its shapes park with the body.
            && self.shapes.iter().all(|s| s.parked || self.solid_static(s.segment))
            && (0..self.pos.len()).all(|i| !self.park_movable(i)
                || (self.node_parked(i as u32) && self.force[i] == Vec3::ZERO))
    }

    // Strong gusts already prevent parking across the entire gust cycle.
    // The step at the first possible vortex contact must run normally.
    pub(crate) fn weather_limit(&mut self) -> u64 {
        if !self.air_can_jump() { return 0; }
        self.next_vortex_wake().unwrap_or(u64::MAX).saturating_sub(self.weather_tick())
    }

    /// Clears one movable node's park, with what a wake resets: its still count, and its
    /// segment's estimate settling if the segment sleeps rigid (the estimate skipped it).
    pub(crate) fn unpark_node(&mut self, i: usize) {
        // A partly awake load can move its weighted point. Single-node
        // entries can stay until the next rest: queries recheck the flag.
        if self.park.air_index.as_ref().is_some_and(|index| index.multi) {
            self.park.air_index = None;
        }
        self.node_flags[i] &= !NODE_PARKED;
        self.park.still[i] = 0;
        if !self.shapes.is_empty() && self.node_body[i] != NO_BODY {
            self.wake_solid(self.node_body[i]);
        }
        let s = self.node_segment[i];
        if s != NO_SEGMENT && (s as usize) < self.sleep.asleep.len() {
            // A rigid sleeper settles its estimate again; a live segment starts a new quiet run.
            if self.sleep.asleep[s as usize] != 0 {
                self.sleep.settle_left[s as usize] = SETTLE_STEPS;
            } else {
                self.sleep.quiet_steps[s as usize] = 0;
            }
        }
    }

    /// Wakes the parked nodes of node `i`'s group ([`World::park_groups`]), which something awake
    /// reached.
    pub(crate) fn wake_group(&mut self, groups: &[u32], i: u32, step: u64) {
        let mut first = true;
        for k in 0..self.pos.len() {
            if groups[k] == groups[i as usize] && self.node_flags[k] & NODE_PARKED != 0 {
                self.unpark_node(k);
                if first {
                    first = false;
                    self.events.push(Event { kind: EVENT_UNPARK, index: k as u32, step, value: WAKE_CRAFT as Real });
                }
            }
        }
    }

    /// Wakes the parked craft that something awake hits, before the touch wakes: a craft may be
    /// asleep where it is parked, and the touch wakes leave a parked one alone. The islands' own
    /// touch rule wakes it this step too, but after the bodies are settled, so it would meet its
    /// first hit rigid, however hard (plan 038, phase 38.11). Only a pair closing faster than
    /// [`CONTACT_WAKE_SPEED`] on a sleeping craft counts; gentler touches are the islands'.
    ///
    /// With pieces kept whole (`crate::whole`) any touch wakes a loose piece here, and what it
    /// touches in turn.
    pub(crate) fn park_touched(&mut self, step: u64) {
        if !self.park.ever {
            return;
        }
        let none = crate::island::NO_NODE;
        let mut groups: Option<Vec<u32>> = None;
        loop {
            let mut woke = false;
            for p in 0..self.collide.pairs.len() {
                let pair = self.collide.pairs[p];
                let hit = (pair.margin - crate::contact::CONTACT_SKIN) / crate::STEP_SECONDS > CONTACT_WAKE_SPEED;
                if !hit && !self.whole.on {
                    continue;
                }
                let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
                let wakes = |i: u32| {
                    i != none
                        && self.node_parked(i)
                        && (hit && self.node_asleep(i) || self.whole.on && self.is_loose(self.node_vessel(i)))
                };
                let parked = ns.into_iter().find(|&i| wakes(i));
                let awake = ns.into_iter().any(|i| i != none && !self.node_parked(i) && !self.node_pinned(i) && !self.node_packed(i));
                if let (Some(i), true) = (parked, awake) {
                    let groups = groups.get_or_insert_with(|| self.park_groups());
                    self.wake_group(groups, i, step);
                    woke = true;
                }
            }
            if !woke {
                return;
            }
        }
    }

    /// The connected groups an island is built from (the same joining rule as
    /// [`crate::island::build_islands_on`], without craft contacts): each node's lowest node.
    pub(crate) fn park_groups(&self) -> Vec<u32> {
        let n = self.pos.len();
        let mut root: Vec<u32> = (0..n as u32).collect();
        fn find(root: &mut [u32], mut x: u32) -> u32 {
            while root[x as usize] != x {
                let up = root[root[x as usize] as usize];
                root[x as usize] = up;
                x = up;
            }
            x
        }
        fn join(root: &mut [u32], a: u32, b: u32) {
            let (ra, rb) = (find(root, a), find(root, b));
            if ra != rb {
                root[ra.max(rb) as usize] = ra.min(rb);
            }
        }
        let mut first = vec![u32::MAX; self.body_slot_count() as usize];
        for i in 0..n {
            let b = self.node_body[i];
            if b != NO_BODY && self.park_movable(i) {
                if first[b as usize] == u32::MAX {
                    first[b as usize] = i as u32;
                } else {
                    join(&mut root, first[b as usize], i as u32);
                }
            }
        }
        for k in 0..self.beam_count() {
            if self.beam_alive(k) {
                let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
                if self.park_movable(a as usize) && self.park_movable(b as usize) {
                    join(&mut root, a, b);
                }
            }
        }
        for j in 0..self.joint_nodes.len() {
            if self.joint_nodes_live(j) && !self.joint_dead[j] {
                let ns = self.joint_nodes[j];
                for &x in &ns[1..] {
                    if self.park_movable(ns[0] as usize) && self.park_movable(x as usize) {
                        join(&mut root, ns[0], x);
                    }
                }
            }
        }
        (0..n as u32).map(|i| find(&mut root, i)).collect()
    }

    /// At the start of a step, before the sleep pass: the wakes that need no island. No-op until
    /// parking was ever on.
    pub(crate) fn park_before_solve(&mut self, step: u64) {
        if !self.park.ever {
            return;
        }
        self.park_size();
        self.vortex_wakes();
        let n = self.pos.len();
        let mut all = core::mem::take(&mut self.park.wake_all);
        if !self.park.on || !self.sleep.on {
            all = if all != 0 { all } else { WAKE_OFF };
        }
        if all != 0 {
            for s in &mut self.shapes {
                (s.parked, s.still) = (false, 0);
            }
        }
        let mut why = vec![0u32; n];
        for (i, r) in core::mem::take(&mut self.park.pending) {
            if (i as usize) < n && why[i as usize] == 0 {
                why[i as usize] = r;
            }
        }
        let mut any = false;
        for i in 0..n {
            if self.node_flags[i] & NODE_PARKED == 0 {
                why[i] = 0;
                continue;
            }
            if all != 0 {
                why[i] = all;
            } else if why[i] == 0 && self.force[i] != Vec3::ZERO {
                why[i] = WAKE_FORCE;
            }
            any |= why[i] != 0;
        }
        for t in 0..self.thr_throttle.len() {
            // A lost thruster's old slots may be another piece's nodes by now.
            if self.thr_throttle[t] != 0.0 && self.thruster_nodes_live(t) {
                for x in [self.thr_tail[t], self.thr_head[t]] {
                    let x = x as usize;
                    if self.node_flags[x] & NODE_PARKED != 0 && why[x] == 0 {
                        why[x] = WAKE_THRUST;
                        any = true;
                    }
                }
            }
        }
        if !any {
            return;
        }
        // Whole groups wake, each with the reason of its lowest woken node.
        let group = self.park_groups();
        let mut reason = vec![0u32; n];
        for i in 0..n {
            let g = group[i] as usize;
            if why[i] != 0 && reason[g] == 0 {
                reason[g] = why[i];
            }
        }
        let mut told = vec![false; n];
        for i in 0..n {
            let g = group[i] as usize;
            if reason[g] != 0 && self.node_flags[i] & NODE_PARKED != 0 {
                self.unpark_node(i);
                if !told[g] {
                    told[g] = true;
                    self.events.push(Event { kind: EVENT_UNPARK, index: i as u32, step, value: reason[g] as Real });
                }
            }
        }
    }

    /// After the islands are built: the touch wake, then the park rule, then each island holding
    /// a parked node is marked skipped. No-op until parking was ever on.
    pub(crate) fn park_islands(&mut self, islands: &mut [Island], step: u64) {
        if !self.park.ever {
            return;
        }
        self.park_size();
        let afloat: Vec<u32> = if self.park.on { self.sleep_afloat_nodes() } else { Vec::new() };
        let packing = self.any_packed();
        let chars = self.park_characters();
        self.park.rest.fill(false);
        let by_body = if self.shapes.is_empty() { Vec::new() } else { self.shapes_by_body() };
        for isl in islands.iter_mut() {
            // Its solids of shapes alone count beside its nodes; only awake ones are in an island.
            let mut ridden = vec![false; isl.body_world.len()];
            for &b in isl.node_body.iter().filter(|&&b| b != NO_BODY) {
                ridden[b as usize] = true;
            }
            let shapes: Vec<usize> = isl
                .body_world
                .iter()
                .zip(&ridden)
                .filter(|_| !by_body.is_empty())
                .flat_map(|(&b, &r)| by_body[by_body.partition_point(|e| e.0 < b)..].iter().take_while(move |e| e.0 == b && !r))
                .map(|e| e.1 as usize)
                .collect();
            // A packed vessel's island (phase 25.4) is skipped already and never parks.
            if packing && isl.node_world.iter().any(|&i| self.node_packed(i)) {
                continue;
            }
            let movable = |w: &World, i: u32| w.park_movable(i as usize);
            let mut parked = 0usize;
            let mut live = 0usize;
            for &i in &isl.node_world {
                if movable(self, i) {
                    if self.node_flags[i as usize] & NODE_PARKED != 0 {
                        parked += 1;
                    } else {
                        live += 1;
                    }
                }
            }
            if parked > 0 && live > 0 {
                let mut first = true;
                for &i in &isl.node_world {
                    if self.node_flags[i as usize] & NODE_PARKED != 0 {
                        self.unpark_node(i as usize);
                        if first {
                            first = false;
                            self.events.push(Event { kind: EVENT_UNPARK, index: i, step, value: WAKE_CRAFT as Real });
                        }
                    }
                }
                continue;
            }
            if parked > 0 {
                isl.skipped = true;
                continue;
            }
            // The park rule. Soft ground too (plan 038, phase 38.1): a parked island presses
            // nothing, and ground that moves under it wakes it (`surface_load::ground_pass`).
            if !self.park.on || !self.sleep.on || live + shapes.len() == 0 {
                continue;
            }
            // A character waiting to get up lies still and must not be frozen there; one that
            // stands where it was told to has the wider bound.
            let held = isl.node_world.iter().fold(0, |m, &i| m | chars[i as usize]);
            if held & CHAR_GETTING_UP != 0 {
                continue;
            }
            if held == CHAR_IDLE {
                for &i in &isl.node_world {
                    self.park.rest[i as usize] = true;
                }
            }
            let ground = crate::terrain::ground_of(&self.terrain, &self.planet, &self.planet_ground);
            let mut site = ground.and_then(crate::terrain_mesh::Site::from);
            let mut grounded = false;
            let mut ok = true;
            let mut creeps = false;
            for &i in &isl.node_world {
                let u = i as usize;
                if self.node_flags[u] & NODE_ALIVE == 0 {
                    continue;
                }
                if !movable(self, i) {
                    grounded = true;
                    continue;
                }
                if !still_enough(self.park.still[u], self.settle_steps(self.node_vessel(i))) {
                    creeps = true;
                    ok = slow_enough(self.park.still[u]);
                }
                if !ok || self.force[u] - self.env_force[u] != Vec3::ZERO {
                    ok = false;
                    break;
                }
                if !grounded {
                    if let Some(g) = &ground {
                        let p = self.pos[u];
                        // Only an exposed height field or an actual supporting face counts.
                        // A cave node can be below the height field while still airborne.
                        let r = self.radius[u];
                        let outside = if let Some(site) = &mut site {
                            let up = crate::planet::up_at(&self.planet, p);
                            site.visit(p, p, r, PARK_GAP, false, |plane, _| {
                                grounded |= plane.normal.dot(up) > 0.0 && plane.distance(p) - r < PARK_GAP;
                            }).is_some()
                        } else { true };
                        grounded |= outside && g.plane_at(p).distance(p) - r < PARK_GAP;
                    }
                    grounded |= afloat.binary_search(&i).is_ok();
                }
            }
            for &k in &shapes {
                let still = self.shapes[k].still;
                if !still_enough(still, self.solid_settle()) {
                    creeps = true;
                    ok &= slow_enough(still);
                }
            }
            let floats = |k: &usize| self.shape_afloat(*k);
            if !ok {
                continue;
            }
            grounded = grounded || isl.solid.iter().any(|c| crate::solid_contact::grounds(isl, c)) || shapes.iter().any(floats);
            if !grounded || creeps && (!self.may_rest_slowly(isl, held, &afloat) || shapes.iter().any(floats)) {
                continue;
            }
            for &b in &isl.body_world {
                self.body_vel[b as usize] = Vec3::ZERO;
                self.body_omega[b as usize] = Vec3::ZERO;
            }
            if !by_body.is_empty() {
                for &(b, k) in &by_body {
                    if isl.body_world.binary_search(&b).is_ok() {
                        let s = &mut self.shapes[k as usize];
                        (s.parked, s.still) = (true, 0);
                    }
                }
            }
            let mut first = u32::MAX;
            let mut count = 0u32;
            for &i in &isl.node_world {
                let u = i as usize;
                if !movable(self, i) {
                    continue;
                }
                self.node_flags[u] |= NODE_PARKED;
                self.vel[u] = Vec3::ZERO;
                let b = self.node_body[u];
                if b != NO_BODY {
                    self.body_vel[b as usize] = Vec3::ZERO;
                    self.body_omega[b as usize] = Vec3::ZERO;
                }
                first = first.min(i);
                count += 1;
            }
            self.park.crossings = None;
            self.park.air_index = None;
            // An event names a node, so an island of solids alone sends none.
            if count > 0 {
                self.events.push(Event { kind: EVENT_PARK, index: first, step, value: count as Real });
            }
            isl.skipped = true;
        }
    }

    /// Before the islands are built (phase 38.2): which remembered groups are still parked whole,
    /// with nothing live joined to them by a beam, a joint or a craft pair. Their nodes go into
    /// [`Park::left_out`], and the build makes no island for them: such an island would only be
    /// skipped, and it makes no event, impulse or stamp. A group that fails is built as before,
    /// where the touch rule wakes it. No-op until parking was ever on.
    pub(crate) fn park_mark_groups(&mut self) {
        self.park.left_out.clear();
        self.park.active.clear();
        if !self.park.ever || self.park.groups.is_empty() {
            return;
        }
        let n = self.pos.len();
        let whole = |w: &World, i: u32| {
            let i = i as usize;
            i < n
                && w.node_flags[i] & (NODE_ALIVE | NODE_PARKED) == NODE_ALIVE | NODE_PARKED
                && w.node_flags[i] & (crate::pack::NODE_PACKED | crate::world::NODE_FROZEN) == 0
                && w.park_movable(i)
        };
        let mut active: Vec<bool> = self.park.groups.iter().map(|g| !g.is_empty() && g.iter().all(|&i| whole(self, i))).collect();
        let mut owner = vec![u32::MAX; n];
        for (g, ns) in self.park.groups.iter().enumerate() {
            if !active[g] {
                continue;
            }
            // Groups come from disjoint islands; an overlap would mean the memory is stale.
            if ns.iter().any(|&i| owner[i as usize] != u32::MAX) {
                active[g] = false;
                continue;
            }
            for &i in ns {
                owner[i as usize] = g as u32;
            }
        }
        // Whatever joins a left-out node to a movable node that is not left out would put both in
        // one island: that group is built as before. Repeated until nothing changes.
        let none = crate::island::NO_NODE;
        loop {
            let mut drop: Vec<u32> = Vec::new();
            {
                let mut link = |ns: &[u32]| {
                    let out = ns.iter().any(|&i| i != none && owner[i as usize] != u32::MAX);
                    let live = ns.iter().any(|&i| i != none && owner[i as usize] == u32::MAX && self.park_movable(i as usize));
                    if out && live {
                        drop.extend(ns.iter().filter(|&&i| i != none && owner[i as usize] != u32::MAX).map(|&i| owner[i as usize]));
                    }
                };
                for k in 0..self.beam_count() {
                    // Both ends left out, or neither: this beam links nothing.
                    let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
                    if (owner[a as usize] == u32::MAX) == (owner[b as usize] == u32::MAX) {
                        continue;
                    }
                    if self.beam_alive(k) {
                        link(&[a, b]);
                    }
                }
                // Riders of one body belong together: each is linked to the body's first.
                let mut first = vec![none; self.body_slot_count() as usize];
                for i in 0..n {
                    let b = self.node_body[i];
                    if b != NO_BODY && self.park_movable(i) {
                        let f = &mut first[b as usize];
                        if *f == none {
                            *f = i as u32;
                        } else if (owner[*f as usize] == u32::MAX) != (owner[i] == u32::MAX) {
                            link(&[*f, i as u32]);
                        }
                    }
                }
                for j in 0..self.joint_nodes.len() {
                    if self.joint_nodes_live(j) && !self.joint_dead[j] {
                        link(&self.joint_nodes[j]);
                    }
                }
                for pair in &self.collide.pairs {
                    link(&crate::island::pair_nodes(self, pair.kind, pair.a, pair.b));
                }
            }
            if drop.is_empty() {
                break;
            }
            for g in drop {
                if active[g as usize] {
                    active[g as usize] = false;
                    for &i in &self.park.groups[g as usize] {
                        owner[i as usize] = u32::MAX;
                    }
                }
            }
        }
        if active.iter().any(|&a| a) {
            self.park.left_out = owner;
        }
        self.park.active = active;
    }

    /// After the islands are built and parked (phase 38.2): the groups to leave out next step. The
    /// active ones stay; each island skipped this step whose movable nodes are all parked joins
    /// them. Then the build's mask is cleared.
    pub(crate) fn park_remember(&mut self, islands: &[Island]) {
        self.park.left_out.clear();
        let active = core::mem::take(&mut self.park.active);
        if !self.park.ever {
            self.park.groups.clear();
            return;
        }
        let mut g = 0;
        self.park.groups.retain(|_| {
            g += 1;
            active.get(g - 1).copied().unwrap_or(false)
        });
        for isl in islands {
            if !isl.skipped {
                continue;
            }
            let mut ns = Vec::new();
            let mut whole = true;
            for &i in &isl.node_world {
                let u = i as usize;
                if !self.park_movable(u) {
                    continue;
                }
                if self.node_flags[u] & NODE_PARKED == 0
                    || self.node_flags[u] & (crate::pack::NODE_PACKED | crate::world::NODE_FROZEN) != 0
                {
                    whole = false;
                    break;
                }
                ns.push(i);
            }
            if whole && !ns.is_empty() {
                self.park.groups.push(ns);
            }
        }
    }

    /// Per node: what the unseated character whose torso starts there is doing, as `CHAR_*` bits.
    fn park_characters(&self) -> Vec<u8> {
        let mut out = vec![0; self.pos.len()];
        for ch in &self.chars {
            if ch.seat_state == SEAT_SEATED || ch.node as usize >= out.len() {
                continue;
            }
            out[ch.node as usize] |= if ch.state != CHAR_STANDING && ch.dial > 0.0 {
                CHAR_GETTING_UP
            } else if ch.state == CHAR_STANDING && ch.speed <= GAIT_MIN_SPEED {
                CHAR_IDLE
            } else {
                CHAR_BUSY
            };
        }
        out
    }

    /// Nothing in the island is meant to move slowly (see the slow rest, above).
    fn may_rest_slowly(&self, isl: &Island, held: u8, afloat: &[u32]) -> bool {
        held == 0
            && !isl.node_world.iter().any(|i| afloat.binary_search(i).is_ok())
            && !isl.joint_world.iter().any(|&j| {
                let j = j as usize;
                if self.joint_kind[j] == crate::joint::JOINT_UNIT && self.joint_spin_cap[j] > 0.0 && self.joint_spin_target[j] != 0.0 {
                    return true;
                }
                !self.joint_locked[j]
                    && self.joint_cap[j] > 0.0
                    && match self.joint_mode[j] {
                        crate::joint::JOINT_ROTOR => self.joint_target[j] != 0.0,
                        crate::joint::JOINT_SERVO => (self.joint_target[j] - self.joint_angle[j]).abs() > crate::joint::JOINT_MOVE_EPS,
                        _ => false,
                    }
            })
    }

    /// At the end of a step: each unparked movable node's still count. No-op until parking was
    /// ever on.
    pub(crate) fn park_after_step(&mut self) {
        if !self.park.ever {
            return;
        }
        self.park_size();
        for i in 0..self.pos.len() {
            let d = self.pos[i] - self.park.last[i];
            let bound = if self.park.rest[i] { CHARACTER_PARK_DRIFT } else { PARK_DRIFT };
            let limit = bound * bound;
            if !self.park_movable(i) || self.node_flags[i] & NODE_PARKED != 0 {
                self.park.last[i] = self.pos[i];
                self.park.still[i] = 0;
            } else if d.dot(d) >= limit {
                self.park.last[i] = self.pos[i];
                let steps = self.settle_steps(self.node_vessel(i as u32));
                self.park.still[i] = next_still(self.park.still[i], true, steps);
            } else {
                self.park.still[i] = next_still(self.park.still[i], false, PARK_STEPS);
            }
        }
        self.park_after_shapes();
    }
}
