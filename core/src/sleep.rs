//! Sleep and wake (plan 005, phase 5.8). A segment that has carried little and steady load for a
//! while goes to sleep: it becomes rigid, and touching rigid segments are one body. A sleeping
//! segment wakes on a trigger or when the stress estimate (phase 5.7) reads it near its wake
//! level. Off in the core; `CMD_SET_SLEEPING` turns it on, and the flight scenarios send it by
//! default from phase 5.9. With it off nothing here runs and no hash changes.
//!
//! **Readings.** Each step, after the estimate, every segment gets one load reading as a fraction
//! of yield: a live segment's is *measured*, the worst `|last_lambda| / F_yield` over the solved
//! beams touching it (its own and its seams'). A sleeping segment's is the measured reading it
//! fell asleep with plus [`ESTIMATE_MARGIN`] times how far the estimate has moved since: the
//! estimate reads low at single-step peaks and is blind to locked-in stress (ER 005, 5.7), so it
//! is used only for the change, calibrated against the solver at the switch. For
//! [`SETTLE_STEPS`] after any pass that re-formed the bodies, a sleeping segment reads its
//! measured value and the calibration follows the estimate: a rigid stance carries its feet
//! unevenly, so the estimate jumps once at the switch and settles (ER 005, 5.8). A never-live rigid
//! segment's is the estimate times the margin.
//!
//! **Sleep.** A live segment that is allowed to sleep ([`World::sleep_eligible`]), has been live
//! at least [`MIN_LIVE_STEPS`], and has read under [`SLEEP_LEVEL`] and changed by no more than
//! [`QUIET_CHANGE`] per step for [`QUIET_STEPS`] steps in a row goes to sleep at the end of the
//! step. There is no exception for damage: a wreck's yielded beams lock in stress (the hopper's
//! legs read 0.39 to 0.46 of yield after a hard landing), so it stays live. Letting it sleep under
//! a higher ceiling made it chatter (ER 005, 5.9).
//!
//! **Wake.** Before the solve (brief trap 2: the estimate lags a step): a node of a segment that
//! comes within contact range of the ground, a node already in range that closes on it faster
//! than [`CONTACT_WAKE_SPEED`], a thruster on it whose throttle changed, or an applied force on
//! one of its nodes that changed by more than the node's weight. After the step: a joint on it that
//! moved, or a reading at or over [`WAKE_LEVEL`]. Each trigger wakes the segment it is on and that
//! segment's neighbours in the assembly tree (both sides of each seam), whether the triggering
//! segment is live, asleep or never-live; only sleeping segments change. Wider, from phase 5.9: a
//! contact or force trigger wakes every segment of its body; a contact closing faster than
//! [`CRASH_WAKE_SPEED`] or a throttle step over [`THROTTLE_CRAFT_WAKE`] wakes the whole craft.
//!
//! **Flight (plan 006, phase 6.7).** Air never wakes a segment through a trigger: the force-jump
//! test reads host forces only (`force - env_force`), so air loads reach a sleeping segment only
//! through its estimate reading. A vessel *in flight* (no node of it in contact range or pinned,
//! and the largest dynamic pressure on one of its elements over [`FLIGHT_Q`]) wakes once with
//! [`WAKE_FLIGHT`] and none of its segments sleeps until it is grounded again; see
//! `sleep_flight`. The thresholds above are unchanged by it. With a planet set (plan 020, phase
//! 20.2, brief D4) a vessel not grounded is in flight whatever the dynamic pressure, so an
//! airless coast cannot fall asleep in mid-air; with none the old rule stands, bit for bit.
//!
//! **Rest in flight (plan 040, phases 40.1 to 40.3).** In `CMD_SET_SLEEPING` mode 3 the flight
//! rule holds only in air ([`AIR_DENSITY`], or a dynamic pressure over [`FLIGHT_Q`]), so a coast
//! in vacuum may sleep under the usual rule, around a planet too. In mode 4 ([`Sleep::air_rest`],
//! ABI 73) a vessel in steady air flight may also rest whole (all eligible segments at once, or
//! none) while keeping its awake substep count so air integration keeps the same step size. Two
//! sleeping craft that begin to touch wake each other at any speed, and a sleeping craft that
//! enters water wakes before the water acts on it. In both modes a craft with joints may rest while it
//! coasts out of air, each side of a joint its own body and the joint still solved between them; one
//! joint moving more than [`crate::joint::JOINT_MOVE_EPS`] in a step wakes the whole craft.
//!
//! **Afloat (plan 007, phase 7.7).** A vessel with a hull node under the local water surface at
//! the step's start is *afloat*, and afloat counts as grounded: entering water clears the flight
//! latch, and a craft afloat and not in flight may sleep under the usual rule. Buoyancy and water
//! drag come through the environment channel, so neither trips the force-jump trigger, and water
//! is not terrain, so it trips no contact trigger: a splashdown wakes a sleeping craft through its
//! estimate reading only. A body asleep in waves rides them as one rigid body under its riders'
//! summed buoyancy. No threshold changed.
//!
//! **Craft contact (plan 008, phase 8.6).** After the contact search and before the islands are
//! built, a listed craft pair with one side on a sleeping segment and the other on a live movable
//! node wakes the sleeping side's segments with [`WAKE_CRAFT`] when the two vessels did not touch
//! at the last search or the pair's relative speed is over [`CONTACT_WAKE_SPEED`], the ground's
//! two triggers. Over [`CRASH_WAKE_SPEED`] the whole craft wakes, otherwise the segment's body
//! and neighbours. Two sleeping sides wake nothing, so resting stacks can sleep.
//!
//! **Bodies.** On any pass that switched something, the bodies are recomputed by a union-find
//! over segments: two rigid segments are joined when an unbroken beam has one end in each, and
//! each group is one body (named by its lowest segment, as before). From phase 8.8, two rigid
//! segments of craft pairs listed at the last contact search are joined too, so a sleeping stack
//! is one body: the solver skips craft contacts with both sides on one body, since one contact
//! pass between two bodies plus the ground's speed-free recovery slid a stack apart. A body cut by a wake into
//! pieces is released whole and each piece made rigid again; a group that is not exactly one body
//! is made rigid with [`World::make_rigid`], which sums the bodies and loose nodes in it. Both are
//! the brief's switch formulas, so momentum and spin are unchanged and kinetic energy can only
//! fall on a sleep. Each pass records the totals before and after ([`SwitchCheck`]) for the tests.
//!
//! **Wake damping.** A just-woken segment's beams solve with their damping scaled by
//! `1 + WAKE_DAMP_BOOST · left / WAKE_DAMP_STEPS`, `left` counting down from [`WAKE_DAMP_STEPS`].
//! The boost is zero from phase 5.9, so this is kept for later tuning only.
//!
//! Every value here started as an **[assumption]** from the brief. Phase 5.9 tuned them against
//! the equivalence test (`test/equivalence.test.ts`) and nothing else (ER 005). Deterministic maths
//! only (`+ - * /`, `sqrt`), every loop in ascending index order.

use crate::body::NO_BODY;
use crate::event::{Event, EVENT_SLEEP, EVENT_WAKE};
use crate::real::{Real, Vec3};
use crate::segment::{NO_SEGMENT, SEG_NEVER_LIVE, SEG_NEVER_SLEEP};
use crate::planet::gravity_at;
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN, NODE_ALIVE, NODE_FROZEN};
use crate::STEP_SECONDS;

/// Wake when a reading reaches this fraction of yield (brief: 25%; 5.8 used 25%). 30% from phase
/// 5.9: after a side knock the legs read about 21% and never slept at 20/25 (ER 005).
pub const WAKE_LEVEL: Real = 0.30;
/// Sleep only while the reading stays under this fraction of yield. The brief said 8%; the hopper's
/// legs carry 19.4% of yield standing, so at 8% a craft at rest never sleeps (ER 005, 5.8). 25% from
/// 5.9 (was 20%) lets a knocked craft sleep; the wake level stays one fifth above it.
pub const SLEEP_LEVEL: Real = 0.25;
/// "Nearly unchanging": the reading moves by no more than this fraction of yield per step.
pub const QUIET_CHANGE: Real = 0.005;
/// Quiet steps in a row before a sleep (brief: 60).
pub const QUIET_STEPS: u32 = 60;
/// A woken segment stays live at least this many steps (brief: 30).
pub const MIN_LIVE_STEPS: u32 = 30;
/// Steps of extra damping after a wake (brief: about 10).
pub const WAKE_DAMP_STEPS: u32 = 10;
/// Extra damping on the first step after a wake, as a multiple of the beam's own. The brief's 4
/// damped the impact that caused the wake: the hopper's legs woke two steps before touchdown and
/// crushed differently than all-live (ER 005, 5.9). Zero: a wake changes nothing in the solve.
pub const WAKE_DAMP_BOOST: Real = 0.0;

/// The estimate reads a rigid segment up to 20% low at peaks (ER 005, 5.7): scaled by this.
pub const ESTIMATE_MARGIN: Real = 1.25;
/// Steps after a body change in which a sleeping segment's estimate only recalibrates. The hopper's
/// whole-craft body settles its foot loads in about 8 steps.
pub const SETTLE_STEPS: u32 = 10;
/// A node in contact range closing on the ground faster than this, m/s, wakes its segment before
/// the solve (a contact force jump the estimate would see a step late). A resting node's speed at
/// the start of a step is near zero; one step of gravity is 0.16 m/s.
pub const CONTACT_WAKE_SPEED: Real = 0.25;
/// A contact trigger closing faster than this, m/s, is a crash: it wakes every segment of the
/// craft, not only its own body and neighbours (ER 005, 5.9). The hopper's legs crush from about
/// 2 m/s; a node settling at rest closes at well under one step of gravity (0.16 m/s).
pub const CRASH_WAKE_SPEED: Real = 1.0;
/// A throttle step bigger than this changes the inertial load on every segment of the craft at
/// once, so it wakes all of them: the hopper's legs slept under thrust, kept that loaded shape
/// through the engine cut and released it at touchdown (ER 005, 5.9).
pub const THROTTLE_CRAFT_WAKE: Real = 0.1;

/// Wake reasons, the `value` of a wake event.
pub const WAKE_CONTACT: u32 = 1;
pub const WAKE_IMPACT: u32 = 2;
pub const WAKE_THRUST: u32 = 3;
pub const WAKE_JOINT: u32 = 4;
pub const WAKE_ESTIMATE: u32 = 5;
pub const WAKE_NEIGHBOUR: u32 = 6;
/// Sleeping was switched off.
pub const WAKE_OFF: u32 = 7;
/// An applied force on one of its nodes changed by more than the node's weight.
pub const WAKE_FORCE: u32 = 8;
/// Its vessel entered flight (plan 006, phase 6.7).
pub const WAKE_FLIGHT: u32 = 9;
/// A live craft began to touch it, or closes on it faster than [`CONTACT_WAKE_SPEED`] (plan 008,
/// phase 8.6).
pub const WAKE_CRAFT: u32 = 10;
/// Its vessel entered water while at rest in flight ([`Sleep::flight_rest`], plan 040).
pub const WAKE_WATER: u32 = 18;

/// Air density, kg/m³, above which a vessel counts as in air under rest in flight (plan 040, phase
/// 40.1). Thinner air cannot reach [`FLIGHT_Q`] below 10 km/s: `½ · 1e-6 · 10,000² = 50 Pa`. An
/// exponential atmosphere never ends, so "no air" needs a level.
pub const AIR_DENSITY: Real = 1e-6;
/// The level a vessel already in flight must fall below to leave the air: half, so a craft
/// tumbling at the edge does not switch back and forth.
pub const AIR_DENSITY_LEAVE: Real = 0.5e-6;

/// Dynamic pressure, Pa, above which a vessel with no node in contact range enters flight (plan
/// 006, "Settled": 50 Pa, about 9 m/s at sea level) **[assumption]**.
pub const FLIGHT_Q: Real = 50.0;

/// Totals of the world's movable mass before and after one switch pass: momentum, angular
/// momentum about the origin and kinetic energy. `kind` is 1 for a wake pass, 2 for a sleep pass.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SwitchCheck {
    pub kind: Real,
    pub momentum_before: Vec3,
    pub spin_before: Vec3,
    pub energy_before: Real,
    pub momentum_after: Vec3,
    pub spin_after: Vec3,
    pub energy_after: Real,
}

const _: () = assert!(std::mem::size_of::<SwitchCheck>() == 15 * 8);

/// The sleep switch and its per-segment state. In the state hash once `CMD_SET_SLEEPING` has run.
#[derive(Clone, Debug, Default)]
pub struct Sleep {
    /// Sleeping is on.
    pub on: bool,
    /// `CMD_SET_SLEEPING` has run at least once: the state below is hashed from then.
    pub ever: bool,
    /// The contact record below holds a check from the previous step.
    pub primed: bool,
    /// Per segment: 1 when this module put it to sleep and it is still rigid.
    pub asleep: Vec<u32>,
    /// Per segment: steps live since its last wake (saturating).
    pub live_steps: Vec<u32>,
    /// Per segment: quiet steps in a row.
    pub quiet_steps: Vec<u32>,
    /// Per segment: wake-damping steps left.
    pub damp_left: Vec<u32>,
    /// Per segment: the last step's reading.
    pub ratio: Vec<Real>,
    /// Per segment: the measured reading and the estimate on the step it fell asleep.
    pub ref_measured: Vec<Real>,
    pub ref_estimate: Vec<Real>,
    /// Per segment: settle steps left (see [`SETTLE_STEPS`]).
    pub settle_left: Vec<u32>,
    /// Per thruster: the throttle at the last check.
    pub throttle: Vec<Real>,
    /// Per node: within contact range of the ground at the last check.
    pub near: Vec<bool>,
    /// Per node: the applied (command) force at the last check.
    pub pushed: Vec<Vec3>,
    /// Per segment: 1 while its vessel is in flight (phase 6.7), latched from entry until a node
    /// of the vessel is in contact range or pinned. Hashed once [`Sleep::flight_ever`].
    pub flying: Vec<u32>,
    /// Some vessel has been in flight: from then the flight latch is in the state hash, so a
    /// world that never flew hashes as before.
    pub flight_ever: bool,
    /// Rest in flight (`CMD_SET_SLEEPING` modes 3 and 4, plan 040): the flight rule holds only in
    /// air ([`AIR_DENSITY`]), so a coast in vacuum may sleep. Hashed while on.
    pub flight_rest: bool,
    /// Rest in air (`CMD_SET_SLEEPING` mode 4, plan 040, phase 40.2, ABI 73): mode 3 plus resting
    /// whole in steady air flight while preserving the awake substep count. Hashed while on.
    pub air_rest: bool,
    /// Per segment, with [`Sleep::flight_rest`] only: 1 when water acted on its vessel at the start
    /// of the last step. Going from 0 to 1 wakes the vessel. Empty until the mode's first step.
    /// Hashed with the mode.
    pub wet: Vec<u32>,
    /// Per segment, with [`Sleep::flight_rest`] only (plan 040, phase 40.3): its vessel is off the
    /// ground and out of water and air, so it may rest with its joints still. Worked out before every
    /// solve from hashed state and read in that step only, so neither hashed nor saved.
    pub coasting: Vec<bool>,
    /// Per segment, with [`Sleep::air_rest`] only (plan 040, phase 40.2): 1 while its vessel is in
    /// flight in air, where it rests whole or not at all and keeps its awake substep count. Worked
    /// out before every solve from hashed state, so neither hashed nor saved.
    pub air: Vec<u32>,
    /// Per segment: 1 when its vessel had a hull node under the local water surface at the start
    /// of the last step (phase 7.7). Derived each step from hashed state, so not hashed itself.
    pub afloat: Vec<u32>,
    /// The switch passes of the last step, in order. Not hashed.
    pub checks: Vec<SwitchCheck>,
    /// The ground planes the contact range check last looked up. Derived, neither hashed nor saved.
    pub planes: PlaneMemo,
}

/// Per node, the flat ground's plane the contact range check in [`World::sleep_before_solve`] last
/// looked up, and the `x` and `z` it was looked up at (phase 38.2). A plane is a function of `x`,
/// `z` and the terrain alone, so a node that has not moved since takes the same plane, the same
/// bits. The terrain is copied bit for bit and compared every step: any change to it, through
/// whatever path, drops every plane. Not used when the terrain has many more words than the world
/// has nodes (the comparison would cost more than it saves). Derived, neither hashed nor saved.
#[derive(Clone, Debug, Default)]
pub struct PlaneMemo {
    /// The terrain as words: its sizes, corner, cell and heights, then the deform grid's.
    ground: Vec<u64>,
    x: Vec<u64>,
    z: Vec<u64>,
    plane: Vec<crate::terrain::Plane>,
    valid: Vec<bool>,
    /// Per node: its last ground test had zero velocity (and flat gravity), at height `y` with
    /// radius `r`, and found `near`. The same inputs give the same answer, so a node still there,
    /// still at rest, whose `near` nobody changed, is not tested again (phase 38.2).
    rest: Vec<bool>,
    y: Vec<u64>,
    r: Vec<u64>,
    near: Vec<bool>,
}

/// The words of `t` that its planes read, in a fixed order.
fn ground_words(t: &crate::terrain::Terrain) -> impl Iterator<Item = u64> + '_ {
    let head = [t.nx as u64, t.nz as u64, t.x0.to_bits(), t.z0.to_bits(), t.cell.to_bits()];
    let grid = t.grid.as_ref();
    let grid_head = match grid {
        Some(g) => [1, g.x0.to_bits(), g.z0.to_bits()],
        None => [0, 0, 0],
    };
    head.into_iter()
        .chain(t.heights.iter().map(|h| h.to_bits()))
        .chain(grid_head)
        .chain(grid.into_iter().flat_map(|g| g.heights.iter().map(|h| h.to_bits())))
}

impl PlaneMemo {
    /// Readies the memo for `nodes` nodes on terrain `t`: false (and empty) when it is not worth
    /// keeping, otherwise true, with every plane dropped if the terrain changed.
    fn refresh(&mut self, t: &crate::terrain::Terrain, nodes: usize) -> bool {
        let words = 8 + t.heights.len() + t.grid.as_ref().map_or(0, |g| g.heights.len());
        if words > 8 * nodes + 64 {
            *self = PlaneMemo::default();
            return false;
        }
        if self.ground.len() != words || !self.ground.iter().copied().eq(ground_words(t)) {
            self.ground.clear();
            self.ground.extend(ground_words(t));
            self.valid.clear();
            self.rest.clear();
        }
        self.valid.resize(nodes, false);
        self.rest.resize(nodes, false);
        self.y.resize(nodes, 0);
        self.r.resize(nodes, 0);
        self.near.resize(nodes, false);
        self.x.resize(nodes, 0);
        self.z.resize(nodes, 0);
        self.plane.resize(nodes, crate::terrain::Plane { normal: Vec3::ZERO, offset: 0.0 });
        true
    }

    /// The plane under `p`: the remembered one if node `i` is where it was, else `look(p)`, kept.
    #[inline]
    fn plane(&mut self, i: usize, p: Vec3, look: impl FnOnce(Vec3) -> crate::terrain::Plane) -> crate::terrain::Plane {
        let (x, z) = (p.x.to_bits(), p.z.to_bits());
        if self.valid[i] && self.x[i] == x && self.z[i] == z {
            return self.plane[i];
        }
        let plane = look(p);
        self.valid[i] = true;
        self.rest[i] = false;
        self.x[i] = x;
        self.z[i] = z;
        self.plane[i] = plane;
        plane
    }

    /// Node `i`'s last ground test was at rest with these inputs and found `near`.
    #[inline]
    fn still(&self, i: usize, p: Vec3, r: Real, near: bool) -> bool {
        self.valid[i]
            && self.rest[i]
            && self.near[i] == near
            && self.x[i] == p.x.to_bits()
            && self.y[i] == p.y.to_bits()
            && self.z[i] == p.z.to_bits()
            && self.r[i] == r.to_bits()
    }

    /// Remembers node `i`'s ground test (after [`PlaneMemo::plane`] took its `x` and `z`).
    #[inline]
    fn keep(&mut self, i: usize, p: Vec3, r: Real, rest: bool, near: bool) {
        self.rest[i] = rest;
        self.y[i] = p.y.to_bits();
        self.r[i] = r.to_bits();
        self.near[i] = near;
    }
}

impl Sleep {
    /// Whether any segment is still in its wake damping.
    pub fn boosting(&self) -> bool {
        self.damp_left.iter().any(|&d| d > 0)
    }

    /// The damping scale of a beam whose ends are in segments `sa` and `sb`.
    pub fn damp_scale(&self, sa: u32, sb: u32) -> Real {
        let mut left = 0;
        for s in [sa, sb] {
            if s != NO_SEGMENT && (s as usize) < self.damp_left.len() && self.damp_left[s as usize] > left {
                left = self.damp_left[s as usize];
            }
        }
        1.0 + WAKE_DAMP_BOOST * left as Real / WAKE_DAMP_STEPS as Real
    }
}

impl World {
    /// `CMD_SET_SLEEPING`. Turning it off wakes every sleeping segment at the start of the next step.
    pub fn set_sleeping(&mut self, on: bool) {
        self.sleep.on = on;
        self.sleep.ever = true;
        if on {
            self.est.on = true;
        }
    }

    fn sleep_size(&mut self) {
        let segs = self.seg_parent.len();
        let sl = &mut self.sleep;
        sl.asleep.resize(segs, 0);
        sl.live_steps.resize(segs, 0);
        sl.quiet_steps.resize(segs, 0);
        sl.damp_left.resize(segs, 0);
        sl.ratio.resize(segs, 0.0);
        sl.ref_measured.resize(segs, 0.0);
        sl.ref_estimate.resize(segs, 0.0);
        sl.settle_left.resize(segs, 0);
        sl.flying.resize(segs, 0);
        sl.afloat.resize(segs, 0);
        sl.coasting.resize(segs, false);
        if sl.air_rest {
            sl.air.resize(segs, 0);
        }
        sl.throttle.resize(self.thr_throttle.len(), 0.0);
        sl.near.resize(self.pos.len(), false);
        sl.pushed.resize(self.pos.len(), Vec3::ZERO);
        self.whole_begin(segs);
    }

    /// Per segment: may this module put it to sleep? Not never-live or never-sleep, not rigid already, with
    /// mass, no frozen or pinned node, no joint node (a joint's two sides must stay on two
    /// bodies, and a moving joint wakes it anyway), and not cut inside into two vessels (phase 5.10).
    pub fn sleep_eligible(&self) -> Vec<bool> {
        let segs = self.seg_parent.len();
        let mut ok: Vec<bool> = (0..segs)
            .map(|s| {
                self.seg_flags[s] & (SEG_NEVER_LIVE | SEG_NEVER_SLEEP) == 0
                    && (self.seg_body[s] == NO_BODY || self.whole.is_kept(s as u32))
                    && !self.segment_torn(s as u32)
            })
            .collect();
        let mut mass = vec![false; segs];
        for i in 0..self.pos.len() {
            let s = self.node_segment[i];
            if s == NO_SEGMENT || self.node_flags[i] & NODE_ALIVE == 0 {
                continue;
            }
            if self.inv_mass[i] == 0.0 || self.node_flags[i] & NODE_FROZEN != 0 {
                ok[s as usize] = false;
            } else {
                mass[s as usize] = true;
            }
        }
        // Plan 040, phase 40.3: a coasting craft may rest with its joints still, each side its own
        // body. A joint that moves wakes the whole craft (`sleep_after_step`).
        let coasting = |s: u32| self.sleep.flight_rest && self.sleep.coasting.get(s as usize).is_some_and(|&c| c);
        // A dead joint holds nothing, so it keeps nothing awake (plan 028, phase 28.4).
        for j in 0..self.joint_nodes.len() {
            if self.joint_dead[j] {
                continue;
            }
            for &n in &self.joint_nodes[j] {
                let s = self.node_segment[n as usize];
                if s != NO_SEGMENT && !coasting(s) {
                    ok[s as usize] = false;
                }
            }
        }
        // With parking on (mode 2), no segment of a jointed group sleeps: it rests live until the
        // whole group parks (`crate::park`, brief D4: "asleep or idle"). Its live leg segments
        // wake a rigid root every 61 steps, and each switch drops the hopper's hull 5 mm on its
        // legs, so it never came to rest. Modes 0 and 1 keep the old rule, bit for bit.
        if self.park.on && !self.joint_nodes.is_empty() {
            let group = self.park_groups();
            let mut jointed = vec![false; self.pos.len()];
            for j in 0..self.joint_nodes.len() {
                if self.joint_nodes_live(j) && !self.joint_dead[j] {
                    for &n in &self.joint_nodes[j] {
                        jointed[group[n as usize] as usize] = true;
                    }
                }
            }
            for i in 0..self.pos.len() {
                let s = self.node_segment[i];
                if s != NO_SEGMENT && jointed[group[i] as usize] && !coasting(s) {
                    ok[s as usize] = false;
                }
            }
        }
        for s in 0..segs {
            ok[s] = ok[s] && mass[s];
        }
        ok
    }

    /// A movable node's velocity: a rider's from its body.
    pub(crate) fn sleep_node_vel(&self, i: usize) -> Vec3 {
        let b = self.node_body[i];
        if b == NO_BODY {
            self.vel[i]
        } else {
            let b = b as usize;
            self.body_vel[b] + self.body_omega[b].cross(self.pos[i] - self.body_centre[b])
        }
    }

    /// Momentum, angular momentum about the origin and kinetic energy of every live node with mass.
    pub(crate) fn sleep_totals(&self) -> (Vec3, Vec3, Real) {
        let (mut p, mut l, mut e) = (Vec3::ZERO, Vec3::ZERO, 0.0 as Real);
        for i in 0..self.pos.len() {
            if self.node_flags[i] & NODE_ALIVE == 0 || self.inv_mass[i] == 0.0 {
                continue;
            }
            let m = 1.0 / self.inv_mass[i];
            let v = self.sleep_node_vel(i);
            p = p + v * m;
            l = l + self.pos[i].cross(v * m);
            e += 0.5 * m * v.length_squared();
        }
        for (k, s) in self.shapes.iter().enumerate() {
            let ((c, q), (v, w)) = (self.shape_pose(k), self.shape_motion(k));
            let spin = s.inertia_in(q).mul_vec(w);
            p = p + v * s.mass;
            l = l + c.cross(v * s.mass) + spin;
            e += 0.5 * s.mass * v.length_squared() + 0.5 * w.dot(spin);
        }
        (p, l, e)
    }

    /// Marks `s` and its tree neighbours with `reason` where nothing is marked yet.
    fn sleep_spread(&self, s: usize, reason: u32, out: &mut [u32]) {
        if out[s] == 0 {
            out[s] = reason;
        }
        for k in 0..self.seam_a.len() {
            if !self.seam_in_one_vessel(k) {
                continue;
            }
            let (a, b) = (self.seam_a[k] as usize, self.seam_b[k] as usize);
            let other = if a == s {
                b
            } else if b == s {
                a
            } else {
                continue;
            };
            if out[other] == 0 {
                out[other] = WAKE_NEIGHBOUR;
            }
        }
    }

    /// Like [`World::sleep_spread`] for every segment of `s`'s rigid body: a body carries a contact
    /// or force jump to all of itself in the same step, so all of it wakes (ER 005, 5.9).
    fn sleep_spread_body(&self, s: usize, reason: u32, out: &mut [u32]) {
        let body = self.seg_body[s];
        for t in 0..out.len() {
            if t == s || (body != NO_BODY && self.seg_body[t] == body) {
                self.sleep_spread(t, reason, out);
            }
        }
    }

    /// Every segment joined to `s` through seams, broken or not, gets `reason`: a crash loads the
    /// whole craft within the step (a stress wave crosses a few metres of structure in about a
    /// millisecond), so all of it wakes before the solve (ER 005, 5.9). "The craft" is `s`'s vessel:
    /// a seam between two vessels is not crossed (phase 5.10).
    fn sleep_spread_craft(&self, s: usize, reason: u32, out: &mut [u32]) {
        let mut seen = vec![false; out.len()];
        seen[s] = true;
        let mut grew = true;
        while grew {
            grew = false;
            for k in 0..self.seam_a.len() {
                let (a, b) = (self.seam_a[k] as usize, self.seam_b[k] as usize);
                if seen[a] != seen[b] && self.seam_in_one_vessel(k) {
                    seen[a] = true;
                    seen[b] = true;
                    grew = true;
                }
            }
        }
        for t in 0..out.len() {
            if seen[t] && out[t] == 0 {
                out[t] = if t == s { reason } else { WAKE_NEIGHBOUR };
            }
        }
    }

    /// The craft contact wake (phase 8.6; see the module notes): `fresh[p]` says pair `p` of the
    /// search's list is between vessels that did not touch at the last search. The pair's
    /// relative speed is the one its margin was made from, `(margin - skin) / dt`. Runs one
    /// [`World::sleep_wake_pass`]; if it woke anything, the estimate's start velocities are taken
    /// again (thrust and air set forces only, so no velocity moved since they were taken).
    ///
    /// Only an awake side wakes a sleeping one, except with [`Sleep::flight_rest`] (plan 040): two
    /// craft can then meet while both rest, so a new touch, or one over [`CONTACT_WAKE_SPEED`],
    /// wakes both. Left asleep they would be joined into one body by the next switch pass. Two
    /// sides already on one body, or in one vessel, do not move against each other and stay asleep.
    pub(crate) fn sleep_wake_crafts(&mut self, fresh: &[bool], step: u64) {
        if !self.sleep.on || !self.sleep.asleep.iter().any(|&a| a != 0) {
            return;
        }
        use crate::island::{pair_nodes, NO_NODE};
        let asleep = |w: &World, i: u32| {
            let s = w.node_segment[i as usize];
            s != NO_SEGMENT && w.sleep.asleep[s as usize] != 0
        };
        let live = |w: &World, i: u32| {
            let u = i as usize;
            w.node_flags[u] & NODE_ALIVE != 0
                && (w.node_body[u] != NO_BODY || w.inv_mass[u] != 0.0)
                && !asleep(w, i)
        };
        let mut trig: Vec<(usize, bool)> = Vec::new();
        let mut touched: Vec<usize> = Vec::new();
        for (p, pair) in self.collide.pairs.iter().enumerate() {
            let speed = (pair.margin - crate::contact::CONTACT_SKIN) / STEP_SECONDS;
            if !fresh[p] && speed <= CONTACT_WAKE_SPEED {
                continue;
            }
            let ns = pair_nodes(self, pair.kind, pair.a, pair.b);
            let rest_hit = self.sleep.flight_rest
                && self.node_body[ns[0] as usize] != self.node_body[ns[2] as usize]
                && self.node_vessel(ns[0]) != self.node_vessel(ns[2]);
            if rest_hit {
                touched.extend([self.node_vessel(ns[0]) as usize, self.node_vessel(ns[2]) as usize]);
            }
            for (mine, other) in [(&ns[0..2], &ns[2..4]), (&ns[2..4], &ns[0..2])] {
                if other.iter().any(|&i| i != NO_NODE && (live(self, i) || (rest_hit && asleep(self, i)))) {
                    for &i in mine {
                        if i != NO_NODE && asleep(self, i) {
                            trig.push((self.node_segment[i as usize] as usize, speed > CRASH_WAKE_SPEED));
                        }
                    }
                }
            }
        }
        // Phase 40.3: a coasting craft with joints wakes whole, whichever part was touched. The seams
        // end at a joint, and a leg that never sleeps would leave the hull rigid for the hit.
        if !touched.is_empty() {
            let jointed = self.jointed_vessels();
            for s in 0..self.sleep.asleep.len() {
                let v = self.segment_vessel(s as u32) as usize;
                if self.sleep.asleep[s] != 0 && self.sleep.coasting[s] && jointed.get(v) == Some(&true) && touched.contains(&v) {
                    trig.push((s, false));
                }
            }
        }
        self.sleep_wake_hits(&trig, step);
    }

    /// Wakes the sleeping craft these segments are on, whole where the hit was a crash.
    pub(crate) fn sleep_wake_hits(&mut self, hits: &[(usize, bool)], step: u64) {
        if hits.is_empty() || !self.sleep.on || !self.sleep.asleep.iter().any(|&a| a != 0) {
            return;
        }
        let segments = self.sleep.asleep.len();
        let mut wake = vec![0u32; segments];
        for &(s, crash) in hits.iter().filter(|h| h.0 < segments) {
            if crash {
                self.sleep_spread_craft(s, WAKE_CRAFT, &mut wake);
            } else {
                self.sleep_spread_body(s, WAKE_CRAFT, &mut wake);
            }
        }
        let checks = self.sleep.checks.len();
        self.sleep_wake_pass(&wake, step);
        if self.sleep.checks.len() != checks {
            self.sleep_estimate_again();
        }
    }

    /// Takes the estimate's start velocities again, after a wake later in the step than they were.
    pub(crate) fn sleep_estimate_again(&mut self) {
        if self.est.on {
            let mut prev = core::mem::take(&mut self.est.prev_vel);
            prev.clear();
            prev.extend_from_slice(&self.vel);
            self.est.prev_vel = prev;
        }
    }

    /// Wakes every sleeping segment with a reason in `wake`, then re-forms the bodies. One pass,
    /// one check record, one event per woken segment in segment order.
    fn sleep_wake_pass(&mut self, wake: &[u32], step: u64) {
        // A parked segment is woken by the park (`crate::park`) first, never here.
        let parked = self.parked_segments();
        let list: Vec<u32> = (0..wake.len())
            .filter(|&s| wake[s] != 0 && self.sleep.asleep[s] != 0 && !parked[s])
            .map(|s| s as u32)
            .collect();
        if list.is_empty() {
            return;
        }
        let (p0, l0, e0) = self.sleep_totals();
        // The loose pieces that stay one body, awake (phase 38.10, `crate::whole`).
        let keep = self.whole_keep(wake, &list);
        self.release(&list);
        for &s in &list {
            let u = s as usize;
            self.sleep.asleep[u] = 0;
            self.sleep.live_steps[u] = 0;
            self.sleep.quiet_steps[u] = 0;
            if keep.get(u) == Some(&true) {
                self.whole.kept[u] = 1;
            } else {
                self.sleep.damp_left[u] = WAKE_DAMP_STEPS;
            }
            self.events.push(Event { kind: EVENT_WAKE, index: s, step, value: wake[u] as Real });
        }
        self.sleep_form_bodies(&if keep.is_empty() { vec![false; wake.len()] } else { keep });
        self.sleep_settle_all();
        let (p1, l1, e1) = self.sleep_totals();
        self.sleep.checks.push(SwitchCheck {
            kind: 1.0,
            momentum_before: p0,
            spin_before: l0,
            energy_before: e0,
            momentum_after: p1,
            spin_after: l1,
            energy_after: e1,
        });
    }

    /// Every sleeping segment starts a settle window: its bodies were just re-formed.
    fn sleep_settle_all(&mut self) {
        let sl = &mut self.sleep;
        for s in 0..sl.asleep.len() {
            if sl.asleep[s] != 0 {
                sl.settle_left[s] = SETTLE_STEPS;
            }
        }
    }

    /// The union-find: the rigid segments (and `extra`), joined by unbroken beams, become one body
    /// per connected group. Returns nothing; read `seg_body` for the outcome.
    fn sleep_form_bodies(&mut self, extra: &[bool]) {
        let segs = self.seg_parent.len();
        let rigid: Vec<bool> = (0..segs).map(|s| self.seg_body[s] != NO_BODY || extra[s]).collect();
        let mut root: Vec<u32> = (0..segs as u32).collect();
        fn find(root: &mut [u32], mut s: u32) -> u32 {
            while root[s as usize] != s {
                let up = root[root[s as usize] as usize];
                root[s as usize] = up;
                s = up;
            }
            s
        }
        for k in 0..self.beam_a.len() {
            if self.beam_flags[k] & BEAM_ALIVE == 0 || self.beam_flags[k] & BEAM_BROKEN != 0 {
                continue;
            }
            let (sa, sb) = (
                self.node_segment[self.beam_a[k] as usize],
                self.node_segment[self.beam_b[k] as usize],
            );
            if sa == NO_SEGMENT || sb == NO_SEGMENT || sa == sb || !rigid[sa as usize] || !rigid[sb as usize] {
                continue;
            }
            let (ra, rb) = (find(&mut root, sa), find(&mut root, sb));
            if ra != rb {
                // The lower index is the root, so a group's root is its lowest segment.
                let (lo, hi) = if ra < rb { (ra, rb) } else { (rb, ra) };
                root[hi as usize] = lo;
            }
        }
        // Phase 8.8: rigid segments of two craft touching at the last search are joined too, so a
        // sleeping stack is one body. Two bodies held apart by one contact pass per substep leave a
        // residual the ground's recovery took back without its speed, and that false speed slid a
        // sleeping stack apart (ER 008, 8.8). One body has no contact inside it to leave one.
        for p in 0..self.collide.pairs.len() {
            let pair = self.collide.pairs[p];
            let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
            let (sa, sb) = (self.node_segment[ns[0] as usize], self.node_segment[ns[2] as usize]);
            if sa == NO_SEGMENT || sb == NO_SEGMENT || sa == sb || !rigid[sa as usize] || !rigid[sb as usize] {
                continue;
            }
            // An awake piece kept whole moves on its own.
            if self.whole.is_kept(sa) || self.whole.is_kept(sb) {
                continue;
            }
            let (ra, rb) = (find(&mut root, sa), find(&mut root, sb));
            if ra != rb {
                let (lo, hi) = if ra < rb { (ra, rb) } else { (rb, ra) };
                root[hi as usize] = lo;
            }
        }
        let group: Vec<u32> = (0..segs as u32).map(|s| find(&mut root, s)).collect();
        // A body whose segments fall in more than one group goes loose whole.
        let mut split = vec![false; segs];
        let mut first_group = vec![u32::MAX; segs];
        for s in 0..segs {
            let b = self.seg_body[s];
            if b == NO_BODY {
                continue;
            }
            let b = b as usize;
            if first_group[b] == u32::MAX {
                first_group[b] = group[s];
            } else if first_group[b] != group[s] {
                split[b] = true;
            }
        }
        let had: Vec<u32> = self.seg_body.clone();
        let release: Vec<u32> = (0..segs as u32)
            .filter(|&s| had[s as usize] != NO_BODY && split[had[s as usize] as usize])
            .collect();
        if !release.is_empty() {
            self.release(&release);
        }
        // Each group that is not already exactly one body is made one, lowest group first.
        for g in 0..segs {
            if !rigid[g] || group[g] != g as u32 {
                continue;
            }
            let members: Vec<u32> = (0..segs as u32).filter(|&s| group[s as usize] == g as u32).collect();
            let b0 = self.seg_body[members[0] as usize];
            let one_body = b0 != NO_BODY
                && members.iter().all(|&s| self.seg_body[s as usize] == b0)
                && (0..segs).all(|s| self.seg_body[s] != b0 || group[s] == g as u32);
            if one_body {
                continue;
            }
            if self.make_rigid(&members).is_none() {
                // A degenerate group: what was rigid before goes back to being rigid on its own,
                // and the segments that were to sleep stay live.
                for &s in &members {
                    if had[s as usize] != NO_BODY && self.seg_body[s as usize] == NO_BODY {
                        let _ = self.make_rigid(&[s]);
                    }
                }
            }
        }
    }

    /// Plan 006, phase 6.7: the in-flight rule, after the contact check of the step's start. A
    /// vessel is grounded when a node of one of its segments is in contact range (the record the
    /// contact wakes just wrote), pinned (a launch clamp holds it) or afloat (phase 7.7: a hull
    /// node under the local water surface, [`World::sleep_afloat_nodes`]). A vessel not grounded enters
    /// flight when the largest dynamic pressure on any of its elements is over [`FLIGHT_Q`], and
    /// stays in flight (latched per segment) until it is grounded again, so the slow top of an arc
    /// cannot sleep. Every sleeping segment of a vessel in flight is marked [`WAKE_FLIGHT`] (one
    /// wake on entry: nothing can fall asleep after it), and `sleep_after_step` puts none to sleep.
    /// Never-live segments are not asleep, so they stay rigid. An element belongs to the vessel of
    /// its first node. Integer work and `+ - * /` in ascending index order.
    ///
    /// Plan 040, phase 40.1: with [`Sleep::flight_rest`] all of this holds only while the vessel is
    /// in air: an element of it where the density is over [`AIR_DENSITY`], or thinner air met so
    /// fast that the dynamic pressure is over [`FLIGHT_Q`] all the same. Out of air it is not in
    /// flight, its latch clears, and the ordinary load rule decides. A vessel with no air elements
    /// feels no air, so it is never in it. A sleeping vessel that water begins to act on, through a
    /// hull node or a wetted element, wakes whole here, before the water's first force.
    fn sleep_flight(&mut self, wake: &mut [u32], wind: &impl crate::aero::AirField) {
        if self.aero_el.kind.is_empty() && !self.sleep.flight_ever && !self.water.ever && self.planet.is_none() {
            self.sleep.coasting.fill(false);
            return;
        }
        let segs = self.seg_parent.len();
        let nv = self.vessel_ids() as usize;
        let mut grounded = vec![false; nv];
        let mut latched = vec![false; nv];
        let mut q = vec![0.0 as Real; nv];
        let mut rho = vec![0.0 as Real; nv];
        for i in 0..self.pos.len() {
            if self.node_segment[i] == NO_SEGMENT || self.node_flags[i] & NODE_ALIVE == 0 {
                continue;
            }
            let v = self.node_vessel(i as u32) as usize;
            if v < nv && (self.inv_mass[i] == 0.0 || self.sleep.near[i]) {
                grounded[v] = true;
            }
        }
        // Plan 007, phase 7.7: a vessel with a hull node under the local surface is afloat, and
        // afloat counts as grounded, so entering water clears the flight latch.
        let mut afloat = vec![false; nv];
        for i in self.sleep_afloat_nodes() {
            let v = self.node_vessel(i) as usize;
            if v < nv {
                afloat[v] = true;
                grounded[v] = true;
            }
        }
        // Phase 20.3: with a planet, a vessel resting on a grounded one is grounded too, through
        // any chain of touching vessels (the last search's pairs), so the catch tower's booster,
        // held on the tower's arms with no node near the ground, is not in flight and may sleep.
        // Without a planet the flight test reads the dynamic pressure instead, as before.
        if self.planet.is_some() {
            let mut changed = true;
            while changed {
                changed = false;
                for &(a, b) in &self.collide.touching {
                    let (a, b) = (a as usize, b as usize);
                    if a < nv && b < nv && grounded[a] != grounded[b] {
                        grounded[a] = true;
                        grounded[b] = true;
                        changed = true;
                    }
                }
            }
        }
        self.sleep.afloat.clear();
        self.sleep.afloat.resize(segs, 0);
        for s in 0..segs {
            let v = self.segment_vessel(s as u32) as usize;
            if v < nv && afloat[v] {
                self.sleep.afloat[s] = 1;
            }
        }
        if self.sleep.flight_rest {
            self.sleep_water_entry(&afloat, wake);
        }
        for e in 0..self.aero_el.kind.len() {
            if let Some((n, qe, density)) = self.aero_dynamic_pressure(e, wind) {
                let v = self.node_vessel(n) as usize;
                if v < nv && qe > q[v] {
                    q[v] = qe;
                }
                if v < nv && density > rho[v] {
                    rho[v] = density;
                }
            }
        }
        for s in 0..segs {
            let v = self.segment_vessel(s as u32) as usize;
            if v < nv && self.sleep.flying[s] != 0 {
                latched[v] = true;
            }
        }
        let jointed = if self.sleep.flight_rest { self.jointed_vessels() } else { Vec::new() };
        for s in 0..segs {
            let v = self.segment_vessel(s as u32) as usize;
            // Phase 20.2 (D4): with a planet, a vessel not grounded is in flight whatever the
            // dynamic pressure, so an airless coast cannot fall asleep in mid-air.
            let mut fly = v < nv && !grounded[v] && (self.planet.is_some() || latched[v] || q[v] > FLIGHT_Q);
            // Plan 040: with rest in flight (mode 3), only in air (with leaving hysteresis).
            // With rest in air (mode 4), a vessel in air may also rest whole (while keeping its
            // awake substep count).
            if self.sleep.air_rest {
                let in_air = fly && (q[v] > FLIGHT_Q || rho[v] > AIR_DENSITY);
                self.sleep.air[s] = in_air as u32;
                fly = false;
            } else if fly && self.sleep.flight_rest {
                fly = q[v] > FLIGHT_Q || rho[v] > if latched[v] { AIR_DENSITY_LEAVE } else { AIR_DENSITY };
            }
            // Quiet time in flight does not count, or a part the landing shock has not reached yet
            // falls asleep on the touchdown step and meets the shock rigid (ER 006).
            if self.sleep.flying[s] != 0 && !fly {
                self.sleep.quiet_steps[s] = 0;
            }
            self.sleep.flying[s] = fly as u32;
            if self.sleep.flight_rest {
                // Phase 40.3: a jointed craft rests only while it coasts out of air, in mode 4 too. On
                // the ground, in water or in air no segment of it sleeps, so one still asleep wakes.
                let coasting = v < nv && !grounded[v] && !fly && q[v] <= FLIGHT_Q && rho[v] <= AIR_DENSITY;
                if !coasting && jointed[v.min(nv)] && self.sleep.asleep[s] != 0 && wake[s] == 0 {
                    wake[s] = WAKE_JOINT;
                }
                self.sleep.coasting[s] = coasting;
            }
            if fly {
                self.sleep.flight_ever = true;
                if self.sleep.asleep[s] != 0 && wake[s] == 0 {
                    wake[s] = WAKE_FLIGHT;
                }
            }
        }
    }

    /// Per vessel (one entry more, always false): it has a working joint (plan 040, phase 40.3).
    fn jointed_vessels(&self) -> Vec<bool> {
        let nv = self.vessel_ids() as usize;
        let mut out = vec![false; nv + 1];
        for j in 0..self.joint_nodes.len() {
            if self.joint_nodes_live(j) && !self.joint_dead[j] {
                let v = self.node_vessel(self.joint_nodes[j][0]) as usize;
                if v < nv {
                    out[v] = true;
                }
            }
        }
        out
    }

    /// Phase 40.3: what wakes one segment of a coasting craft with joints (thrust, a force, a blast)
    /// wakes all of it before the solve. The spread follows seams, which end at a joint.
    fn sleep_jointed_whole(&self, wake: &mut [u32]) {
        let resting = |s: usize| self.sleep.asleep[s] != 0 && self.sleep.coasting[s];
        if !self.sleep.flight_rest || !wake.iter().any(|&w| w != 0) || !(0..wake.len()).any(resting) {
            return;
        }
        let jointed = self.jointed_vessels();
        let mut stir = vec![false; jointed.len()];
        let vessel = |s: usize| (self.segment_vessel(s as u32) as usize).min(jointed.len() - 1);
        for s in 0..wake.len() {
            stir[vessel(s)] |= wake[s] != 0;
        }
        for s in 0..wake.len() {
            let v = vessel(s);
            if jointed[v] && stir[v] && resting(s) && wake[s] == 0 {
                wake[s] = WAKE_NEIGHBOUR;
            }
        }
    }

    /// Plan 040, phase 40.2: with [`Sleep::air_rest`], in air a vessel rests whole or not at all.
    /// One that is only partly asleep, or has a segment waking now, wakes whole here, before the
    /// solve. Resting some parts of it saves next to nothing (the substep count is the stiffest
    /// live part's), and the resting ones were woken over and over by a loaded neighbour.
    fn sleep_air_whole(&mut self, wake: &mut [u32]) {
        if !self.sleep.air_rest || !self.sleep.air.iter().any(|&a| a != 0) {
            return;
        }
        let nv = self.vessel_ids() as usize;
        let mut stir = vec![false; nv];
        for s in 0..wake.len() {
            let v = self.segment_vessel(s as u32) as usize;
            if v < nv && self.seg_flags[s] & SEG_NEVER_LIVE == 0 && (self.sleep.asleep[s] == 0 || wake[s] != 0) {
                stir[v] = true;
            }
        }
        for s in 0..wake.len() {
            let v = self.segment_vessel(s as u32) as usize;
            if v < nv && stir[v] && self.sleep.air[s] != 0 && self.sleep.asleep[s] != 0 && wake[s] == 0 {
                wake[s] = WAKE_FLIGHT;
            }
        }
    }

    /// Plan 040: marks the sleeping segments of each vessel water acts on now and did not at the last
    /// step, and keeps the new record in [`Sleep::wet`]. `afloat` is per vessel: a hull node is under.
    fn sleep_water_entry(&mut self, afloat: &[bool], wake: &mut [u32]) {
        let mut wet = afloat.to_vec();
        if self.water_present() {
            for e in 0..self.aero_el.kind.len() {
                if self.aero_el.node_count[e] > 0 && self.wetted_fraction(e) > 0.0 {
                    let v = self.node_vessel(self.aero_el.node[self.aero_el.node_start[e] as usize]) as usize;
                    if v < wet.len() {
                        wet[v] = true;
                    }
                }
            }
        }
        let known = !self.sleep.wet.is_empty();
        self.sleep.wet.resize(wake.len(), 0);
        let mut was = vec![false; wet.len()];
        for s in 0..wake.len() {
            let v = self.segment_vessel(s as u32) as usize;
            if v < was.len() && self.sleep.wet[s] != 0 {
                was[v] = true;
            }
        }
        for s in 0..wake.len() {
            let v = self.segment_vessel(s as u32) as usize;
            let now = v < wet.len() && wet[v];
            if known && now && !was[v] && self.sleep.asleep[s] != 0 && wake[s] == 0 {
                wake[s] = WAKE_WATER;
            }
            self.sleep.wet[s] = now as u32;
        }
    }

    /// Plan 007, phase 7.7: the live hull nodes (corners of a live hull triangle, open shells
    /// included) whose position at the step's start is below the local water surface, ascending
    /// and each once. Empty without water.
    pub fn sleep_afloat_nodes(&self) -> Vec<u32> {
        if !self.water.ever || !(self.water.density > 0.0) || self.hull.a.is_empty() {
            return Vec::new();
        }
        let mut hull = vec![false; self.pos.len()];
        for t in 0..self.hull.a.len() {
            if self.hull_tri_live(t) {
                for n in [self.hull.a[t], self.hull.b[t], self.hull.c[t]] {
                    hull[n as usize] = true;
                }
            }
        }
        let step = self.step_count;
        (0..self.pos.len() as u32)
            .filter(|&i| {
                let p = self.pos[i as usize];
                hull[i as usize]
                    && match self.curved_depth(p) {
                        // Phase 20.5: on a planet, under the round sea.
                        Some(d) => d > 0.0,
                        None => crate::planet::altitude(&self.planet, p) < self.water.sample(p.x, p.z, 0.0, step).height,
                    }
            })
            .collect()
    }

    /// Phase 5.8, at the start of a step: the before-the-solve wakes. No-op unless sleeping was
    /// ever switched on.
    pub(crate) fn sleep_before_solve(&mut self, step: u64, wind: &impl crate::aero::AirField) {
        // Segments a blast reached since the last step (plan 022, phase 22.1): taken every step.
        let blasted = core::mem::take(&mut self.blast.wake);
        // Segments heat left close to failing, or melted through (plan 035).
        let heated = core::mem::take(&mut self.heat.wake);
        // Segments a ground wave reached this step (earthquakes and meteor ground shocks).
        let waved = core::mem::take(&mut self.ground_wave_wake);
        if !self.sleep.ever {
            return;
        }
        self.sleep.checks.clear();
        self.sleep_size();
        let segs = self.seg_parent.len();
        // A segment a command released is not asleep any more.
        for s in 0..segs {
            if self.sleep.asleep[s] != 0 && self.seg_body[s] == NO_BODY {
                self.sleep.asleep[s] = 0;
                self.sleep.live_steps[s] = 0;
                self.sleep.quiet_steps[s] = 0;
            }
        }
        let mut wake = vec![0u32; segs];
        if !self.sleep.on {
            for s in 0..segs {
                if self.sleep.asleep[s] != 0 {
                    wake[s] = WAKE_OFF;
                }
            }
            self.sleep.primed = false;
            self.sleep_wake_pass(&wake, step);
            self.whole_before_solve(&[], &[], step);
            return;
        }
        self.est.on = true;
        // Contacts: the same range test as `contact::find_contacts`, from the step's start.
        // Flat ground's planes come from the memo (phase 38.2).
        let memo = match &self.terrain {
            Some(t) => self.sleep.planes.refresh(t, self.pos.len()),
            None => false,
        };
        if let Some(ground) = crate::terrain::ground_of(&self.terrain, &self.planet, &self.planet_ground) {
            let dt = STEP_SECONDS;
            let mut trig: Vec<(usize, u32, bool)> = Vec::new();
            // With no planet gravity is one constant: its length once, the same bits (phase 38.2).
            let flat_g = if self.planet.is_none() { Some(gravity_at(&None, Vec3::ZERO).length()) } else { None };
            for i in 0..self.pos.len() {
                let s = self.node_segment[i];
                if s == NO_SEGMENT || self.node_flags[i] & NODE_ALIVE == 0 || self.inv_mass[i] == 0.0 {
                    continue;
                }
                let p = self.pos[i];
                let v = self.sleep_node_vel(i);
                // At rest where its last test was: the same answer, and no wake from it (`near`
                // unchanged, closing speed zero). Flat gravity only, so `g` is the same too.
                let rest = memo && flat_g.is_some() && v == Vec3::ZERO;
                if rest && self.sleep.planes.still(i, p, self.radius[i], self.sleep.near[i]) {
                    continue;
                }
                let plane = if memo { self.sleep.planes.plane(i, p, |p| ground.plane_at(p)) } else { ground.plane_at(p) };
                let gap = plane.distance(p) - self.radius[i];
                let g = match flat_g {
                    Some(g) => g,
                    None => gravity_at(&self.planet, p).length(),
                };
                let margin = v.length() * dt + 0.5 * g * dt * dt + crate::contact::CONTACT_SKIN;
                let near = gap < margin;
                if self.sleep.primed && near {
                    let closing = -v.dot(plane.normal);
                    if let Some(c) = self.whole.closing.get_mut(s as usize) {
                        *c = if closing > *c { closing } else { *c };
                    }
                    let reason = if !self.sleep.near[i] {
                        WAKE_CONTACT
                    } else if closing > CONTACT_WAKE_SPEED {
                        WAKE_IMPACT
                    } else {
                        0
                    };
                    if reason != 0 {
                        trig.push((s as usize, reason, closing > CRASH_WAKE_SPEED));
                    }
                }
                self.sleep.near[i] = near;
                if memo && flat_g.is_some() {
                    self.sleep.planes.keep(i, p, self.radius[i], rest, near);
                }
            }
            for (s, r, crash) in trig {
                if crash {
                    self.sleep_spread_craft(s, r, &mut wake);
                } else {
                    self.sleep_spread_body(s, r, &mut wake);
                }
            }
        }
        self.sleep.primed = true;
        self.sleep_flight(&mut wake, wind);
        // Thrust changes.
        for t in 0..self.thr_throttle.len() {
            let now = self.thr_throttle[t];
            if now != self.sleep.throttle[t] {
                let d = now - self.sleep.throttle[t];
                let big = d > THROTTLE_CRAFT_WAKE || d < -THROTTLE_CRAFT_WAKE;
                for n in [self.thr_tail[t], self.thr_head[t]] {
                    let s = self.node_segment[n as usize];
                    if s != NO_SEGMENT && big {
                        self.sleep_spread_craft(s as usize, WAKE_THRUST, &mut wake);
                    } else if s != NO_SEGMENT {
                        self.sleep_spread(s as usize, WAKE_THRUST, &mut wake);
                    }
                }
            }
            self.sleep.throttle[t] = now;
        }
        // Applied forces (before thrust goes in, so only commands): a change bigger than the
        // node's weight is news the estimate would see a step late, like a contact jump. Host
        // forces only: what came through `add_env_force` (air) is taken out, so the environment
        // never trips this trigger (plan 006); the estimate reads it instead.
        for i in 0..self.pos.len() {
            let now = self.force[i] - self.env_force[i];
            let s = self.node_segment[i];
            if s != NO_SEGMENT && self.inv_mass[i] > 0.0 && self.node_flags[i] & NODE_ALIVE != 0 {
                let d = now - self.sleep.pushed[i];
                // No change never trips it (`0 > w²` is false for any weight), so the weight is
                // only worked out for a node whose force changed: most nodes of a resting field.
                if d == Vec3::ZERO {
                    self.sleep.pushed[i] = now;
                    continue;
                }
                let w = gravity_at(&self.planet, self.pos[i]).length() / self.inv_mass[i];
                if d.dot(d) > w * w {
                    self.sleep_spread_body(s as usize, WAKE_FORCE, &mut wake);
                }
            }
            self.sleep.pushed[i] = now;
        }
        // A blast loads the whole craft within the step, like a crash: every segment of a craft it
        // reached wakes (plan 022, phase 22.1): the segments it reached with `WAKE_BLAST`, the
        // rest with `WAKE_NEIGHBOUR`. Its force is an environment force, so the force-jump rule
        // above never sees it.
        for &s in &blasted {
            if (s as usize) < segs && wake[s as usize] == 0 {
                wake[s as usize] = crate::blast::WAKE_BLAST;
            }
        }
        for &s in &blasted {
            if (s as usize) < segs {
                self.sleep_spread_craft(s as usize, crate::blast::WAKE_BLAST, &mut wake);
            }
        }
        for &s in &heated {
            if (s as usize) < segs {
                self.sleep_spread(s as usize, crate::heat::WAKE_HEAT, &mut wake);
            }
        }
        for &s in &waved {
            if (s as usize) < segs && wake[s as usize] == 0 {
                wake[s as usize] = crate::ground_wave::WAKE_GROUND_WAVE;
            }
        }
        for &s in &waved {
            if (s as usize) < segs {
                self.sleep_spread_craft(s as usize, crate::ground_wave::WAKE_GROUND_WAVE, &mut wake);
            }
        }
        self.sleep_air_whole(&mut wake);
        self.sleep_jointed_whole(&mut wake);
        self.sleep_wake_pass(&wake, step);
        self.whole_before_solve(&blasted, &heated, step);
    }

    /// The sleep cache `near` for node `i` as [`World::sleep_before_solve`] computes it, now: within
    /// contact range of the ground. `None` for a node the cache does not cover (no segment, dead,
    /// no mass) or with no terrain. The same arithmetic as that pass (plan 015, phase 15.7: a move
    /// recomputes it at the destination).
    pub(crate) fn sleep_near_now(&self, i: usize) -> Option<bool> {
        let ground = self.ground()?;
        if self.node_segment[i] == NO_SEGMENT || self.node_flags[i] & NODE_ALIVE == 0 || self.inv_mass[i] == 0.0 {
            return None;
        }
        let dt = STEP_SECONDS;
        let p = self.pos[i];
        let v = self.sleep_node_vel(i);
        let plane = ground.plane_at(p);
        let gap = plane.distance(p) - self.radius[i];
        let margin = v.length() * dt + 0.5 * gravity_at(&self.planet, p).length() * dt * dt + crate::contact::CONTACT_SKIN;
        Some(gap < margin)
    }

    /// Phase 5.8, after the estimate: readings, the after-the-step wakes, then sleeps.
    pub(crate) fn sleep_after_step(&mut self, step: u64) {
        if !self.sleep.on {
            return;
        }
        self.sleep_size();
        let segs = self.seg_parent.len();
        // Readings: measured on live segments, calibrated estimate on sleeping ones, the estimate
        // with margin on never-live rigid ones.
        let mut measured = vec![0.0 as Real; segs];
        for k in 0..self.beam_a.len() {
            if self.beam_flags[k] & BEAM_ALIVE == 0 || self.beam_flags[k] & BEAM_BROKEN != 0 {
                continue;
            }
            let (a, b) = (self.beam_a[k] as usize, self.beam_b[k] as usize);
            if self.node_body[a] != NO_BODY && self.node_body[a] == self.node_body[b] {
                continue;
            }
            let strain = if self.yield_strain[k] > 0.0 { self.hot_yield(k) } else { self.hot_break(k) };
            let c = self.compliance[k];
            if !(strain > 0.0) || !(c > 0.0) {
                continue;
            }
            let r = self.last_lambda[k].abs() * c / (strain * self.rest0[k]);
            for s in [self.node_segment[a], self.node_segment[b]] {
                if s != NO_SEGMENT && r > measured[s as usize] {
                    measured[s as usize] = r;
                }
            }
        }
        let mut reading = vec![0.0 as Real; segs];
        for s in 0..segs {
            let e = if s < self.est.seg_ratio.len() { self.est.seg_ratio[s] } else { 0.0 };
            reading[s] = if self.seg_body[s] != NO_BODY && self.sleep.asleep[s] != 0 && self.sleep.settle_left[s] > 0 {
                self.sleep.settle_left[s] -= 1;
                self.sleep.ref_estimate[s] = e;
                self.sleep.ref_measured[s]
            } else if self.seg_body[s] != NO_BODY && self.sleep.asleep[s] != 0 {
                let r = self.sleep.ref_measured[s] + ESTIMATE_MARGIN * (e - self.sleep.ref_estimate[s]);
                if r > 0.0 { r } else { 0.0 }
            } else if self.seg_body[s] != NO_BODY {
                e * ESTIMATE_MARGIN
            } else {
                measured[s]
            };
        }
        // A parked segment keeps its counters as they were when it parked (`crate::park`).
        let parked = self.parked_segments();
        let mut wake = vec![0u32; segs];
        for s in 0..segs {
            if s < self.seg_triggered.len() && self.seg_triggered[s] {
                self.sleep_spread(s, WAKE_JOINT, &mut wake);
            }
        }
        // Plan 040, phase 40.3: while a joint of a coasting craft moves, none of the craft rests.
        if self.sleep.flight_rest && (0..segs).any(|s| self.sleep.coasting[s] && self.seg_triggered.get(s).is_some_and(|&t| t)) {
            let nv = self.vessel_ids() as usize;
            let mut moving = vec![false; nv];
            for s in 0..segs {
                let v = self.segment_vessel(s as u32) as usize;
                if v < nv && self.seg_triggered.get(s).is_some_and(|&t| t) {
                    moving[v] = true;
                }
            }
            for s in 0..segs {
                let v = self.segment_vessel(s as u32) as usize;
                if v < nv && moving[v] && self.sleep.coasting[s] {
                    self.sleep.quiet_steps[s] = 0;
                    wake[s] = WAKE_JOINT;
                }
            }
        }
        for s in 0..segs {
            if reading[s] >= WAKE_LEVEL {
                self.sleep_spread(s, WAKE_ESTIMATE, &mut wake);
            }
        }
        // A kept piece loaded past its safe load goes live (phase 38.10).
        if self.whole.any() {
            let hurt: Vec<u32> = (0..segs)
                .map(|s| if self.whole.kept[s] != 0 && reading[s] > self.whole.load[s] { WAKE_ESTIMATE } else { 0 })
                .collect();
            self.whole_release(&hurt, step);
        }
        let moving = self.whole_moving();
        // Counters for the step just taken.
        for s in 0..segs {
            if parked[s] {
                continue;
            }
            let sl = &mut self.sleep;
            if sl.damp_left[s] > 0 {
                sl.damp_left[s] -= 1;
            }
            if self.seg_body[s] == NO_BODY || self.whole.is_kept(s as u32) {
                sl.live_steps[s] = sl.live_steps[s].saturating_add(1);
                let change = reading[s] - sl.ratio[s];
                let quiet = moving.get(s) != Some(&true)
                    && reading[s] < SLEEP_LEVEL && change <= QUIET_CHANGE && change >= -QUIET_CHANGE;
                sl.quiet_steps[s] = if quiet { sl.quiet_steps[s].saturating_add(1) } else { 0 };
            }
            sl.ratio[s] = reading[s];
        }
        self.sleep_wake_pass(&wake, step);
        // Sleeps.
        let could = |s: usize| {
            // A loose piece may have been given a shorter wait (phase 38.6, `crate::park`).
            let steps = self.settle_steps(self.segment_vessel(s as u32));
            !parked[s]
                && wake[s] == 0
                && self.sleep.flying[s] == 0
                && self.sleep.live_steps[s] >= MIN_LIVE_STEPS.min(steps)
                && self.sleep.quiet_steps[s] >= steps
        };
        // The eligibility pass reads every node; with no segment that could sleep it decides
        // nothing, so it is skipped (phase 38.2: a resting field has none).
        let rests = self.whole_rests();
        if !(0..segs).any(could) && !rests.contains(&true) {
            return;
        }
        let ok = self.sleep_eligible();
        let mut sleepers: Vec<bool> = (0..segs).map(|s| ok[s] && (could(s) || rests.get(s) == Some(&true))).collect();
        // A parked segment's reading is the last it had awake.
        for s in 0..segs {
            if rests.get(s) == Some(&true) {
                reading[s] = self.sleep.ratio[s];
            }
        }
        // Plan 040, phase 40.2: with `air_rest` (mode 4), in air all of the vessel rests at once
        // or none of it.
        if self.sleep.air_rest && self.sleep.air.iter().any(|&a| a != 0) {
            let nv = self.vessel_ids() as usize;
            let mut held = vec![false; nv];
            for s in 0..segs {
                let v = self.segment_vessel(s as u32) as usize;
                if v < nv && self.seg_flags[s] & SEG_NEVER_LIVE == 0 && self.sleep.asleep[s] == 0 && !sleepers[s] {
                    held[v] = true;
                }
            }
            for s in 0..segs {
                let v = self.segment_vessel(s as u32) as usize;
                if self.sleep.air[s] != 0 && v < nv && held[v] {
                    sleepers[s] = false;
                }
            }
        }
        if !sleepers.iter().any(|&x| x) {
            return;
        }
        let (p0, l0, e0) = self.sleep_totals();
        // Kept pieces fall asleep like live ones, and may join a stack again. The estimate cannot
        // see locked-in stress, so what was measured before the piece was kept still counts.
        let mut was_kept = vec![false; segs];
        for s in 0..segs {
            if sleepers[s] && self.whole.is_kept(s as u32) {
                was_kept[s] = true;
                self.whole.kept[s] = 0;
            }
        }
        self.sleep_form_bodies(&sleepers);
        for s in 0..segs {
            if !sleepers[s] {
                continue;
            }
            if self.seg_body[s] != NO_BODY {
                self.sleep.asleep[s] = 1;
                if !was_kept[s] || reading[s] > self.sleep.ref_measured[s] {
                    self.sleep.ref_measured[s] = reading[s];
                }
                self.events.push(Event { kind: EVENT_SLEEP, index: s as u32, step, value: reading[s] });
            } else {
                // A degenerate group: try again after another full quiet run.
                self.sleep.quiet_steps[s] = 0;
            }
        }
        self.sleep_settle_all();
        let (p1, l1, e1) = self.sleep_totals();
        self.sleep.checks.push(SwitchCheck {
            kind: 2.0,
            momentum_before: p0,
            spin_before: l0,
            energy_before: e0,
            momentum_after: p1,
            spin_after: l1,
            energy_after: e1,
        });
    }
}
