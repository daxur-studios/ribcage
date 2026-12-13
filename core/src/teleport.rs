//! Teleport (plan 015, phase 15.7): a rigid move of whole vessels, as frozen in 15.4.
//!
//! **Two commands.** `CMD_SET_MOVE` stages a transform: a shift and a rotation vector (axis times
//! angle, at most π), turned into a quaternion with the core's own sine and cosine.
//! `CMD_MOVE_VESSEL` applies it to the vessel holding a node, about a pivot, with a velocity mode
//! (0 rotate, 1 zero, 2 keep). Several moves under one staged transform in one step move a group.
//! The staged transform is cleared at the end of the step, so a stale one never applies.
//!
//! **The move.** `x' = R (x - pivot) + pivot + shift`; with no rotation `x' = x + shift` exactly
//! (the pivot is not used, so whole-metre shifts stay exact). What moves (ER 015, the 15.3
//! inventory): every live node of the vessel, pinned included, its position and its velocity by
//! the mode; every rigid body a moved node rides, its centre and previous centre as points, its
//! rotation and previous rotation as `q_m q`, its velocity and spin by the mode. Everything stored
//! relative to the parts (body-frame offsets, inertia, rest lengths, joints, locks, sliders, wheel
//! units, groups, segments, sleep state, flooding) is unchanged. Of the per-step caches: craft
//! pairs between a moved and an unmoved vessel are dropped and those inside the moved set are
//! moved with it; the vessel pairs touching across the moved set are forgotten, so a destination
//! that touches something raises `contact_began`; the sleep cache `near` is recomputed at the
//! destination and `pushed` is turned by `R`. Terrain, the deform grid, water, air and other
//! vessels stay.
//!
//! **The vessel check.** Every move first forces the vessel check current (nodes added or cut by
//! commands earlier in the batch), as the contact search does; its split events are kept for the
//! coming step. A body ridden by nodes of the moved vessel and of another (two craft joined while
//! asleep, phase 8.8) is divided first with the vessel check's own formulas, the moved vessel's
//! share kept.
//!
//! **Refusals** (result 0, nothing changed): no staged transform, node `a` dead or out of range,
//! mode above 2, a value not finite, a rotation above π, a vessel already moved under this
//! staged transform, and a live beam or joint between a moved and an unmoved node (it cannot
//! happen after the check; the guard stays).
//!
//! **Hash.** Once a teleport command has run, the staged transform and the vessels it moved go in
//! the state hash; a world that never sent one hashes as before.
//!
//! Deterministic: ascending index order, `+ - * /`, the core's own sine and cosine.

use crate::body::NO_BODY;
use crate::event::Event;
use crate::maths::{sin_cos, Quat};
use crate::real::{Real, Vec3};
use crate::world::{World, NODE_ALIVE};

/// A rotation vector's angle may be at most this, radians (plan 020, phase 20.1: exactly π is
/// taken, so a craft can be turned upside down to the far pole). A few ulps of slack let a vector
/// whose length rounds just above π through.
pub const MAX_MOVE_ANGLE: Real = core::f64::consts::PI as Real;
const MAX_MOVE_ANGLE_SLACK: Real = MAX_MOVE_ANGLE * (1.0 + 4.0 * Real::EPSILON);

/// Velocity mode of a move: velocities and spins turned with the craft.
pub const MOVE_ROTATE: u32 = 0;
/// Velocity mode of a move: the craft stops.
pub const MOVE_ZERO: u32 = 1;
/// Velocity mode of a move: world velocities kept as they were.
pub const MOVE_KEEP: u32 = 2;

/// A staged transform: the shift, the rotation vector and its quaternion.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Staged {
    pub shift: Vec3,
    pub rot: Vec3,
    pub q: Quat,
}

impl Staged {
    /// No rotation at all: the move is a pure shift, applied exactly.
    pub fn turned(&self) -> bool {
        self.rot.x != 0.0 || self.rot.y != 0.0 || self.rot.z != 0.0
    }
}

/// The teleport state. In the state hash once [`Teleport::ever`] is set.
#[derive(Clone, Debug, Default)]
pub struct Teleport {
    /// Set by the first teleport command that was not refused.
    pub ever: bool,
    /// The transform staged for this step, until the step ends.
    pub staged: Option<Staged>,
    /// The vessels moved under the staged transform, in the order moved.
    pub moved: Vec<u32>,
    /// Events the forced vessel check raised at command time, handed to the coming step (which
    /// clears the event list first).
    pub events: Vec<Event>,
}

/// The quaternion of a rotation vector: `(cos θ/2, sin θ/2 · axis)`, normalised; the identity
/// exactly for a zero vector.
pub fn move_quat(rot: Vec3) -> Quat {
    let t2 = rot.dot(rot);
    if t2 == 0.0 {
        return Quat::IDENTITY;
    }
    let t = t2.sqrt();
    let (s, c) = sin_cos(0.5 * t);
    let k = s / t;
    Quat::new(c, rot.x * k, rot.y * k, rot.z * k).normalize()
}

impl World {
    /// A frame translation preserves contacts, shared bodies and velocities. No vessel search,
    /// so even fragments created earlier in this batch move exactly once.
    pub(crate) fn rebase_positions(&mut self, shift: Vec3) {
        for i in 0..self.node_count() {
            if self.node_alive(i) {
                self.pos[i as usize] = self.pos[i as usize] + shift;
            }
        }
        for b in 0..self.body_slot_count() {
            if self.body_alive(b) {
                let i = b as usize;
                self.body_centre[i] = self.body_centre[i] + shift;
                self.body_prev_centre[i] = self.body_prev_centre[i] + shift;
            }
        }
        for pair in &mut self.collide.pairs {
            pair.pa = pair.pa + shift;
            pair.pb = pair.pb + shift;
        }
        for point in &mut self.park.last {
            *point = *point + shift;
        }
        // Surface loads already sent for the coming step were placed in the old frame.
        for load in &mut self.loads.list {
            load.centre = load.centre + shift;
        }
        for record in &mut self.pack.list {
            record[3] += shift.x;
            record[4] += shift.y;
            record[5] += shift.z;
        }
        for ch in &mut self.chars {
            ch.stuck_x = ch.stuck_x + shift;
        }
        for impact in &mut self.hooks.impacts {
            impact.point = impact.point + shift;
        }
        for splash in &mut self.hooks.splashes {
            splash.point = splash.point + shift;
        }
    }

    /// `CMD_SET_MOVE`: stages a shift and a rotation vector for this step's moves. `false` and
    /// nothing changed for a value that is not finite or a rotation above π.
    pub fn set_move(&mut self, shift: Vec3, rot: Vec3) -> bool {
        let ok = |v: Vec3| v.x.is_finite() && v.y.is_finite() && v.z.is_finite();
        if !ok(shift) || !ok(rot) {
            return false;
        }
        let angle = rot.dot(rot).sqrt();
        if !(angle <= MAX_MOVE_ANGLE_SLACK) {
            return false;
        }
        let tp = &mut self.teleport;
        tp.ever = true;
        tp.staged = Some(Staged { shift, rot, q: move_quat(rot) });
        tp.moved.clear();
        true
    }

    /// `CMD_MOVE_VESSEL`: moves the vessel holding `node` by the staged transform about `pivot`,
    /// velocities by `mode` (module docs). `false` and nothing changed when refused.
    pub fn move_vessel(&mut self, node: u32, pivot: Vec3, mode: u32) -> bool {
        let Some(st) = self.teleport.staged else {
            return false;
        };
        if node >= self.node_count()
            || !self.node_alive(node)
            || mode > MOVE_KEEP
            || !(pivot.x.is_finite() && pivot.y.is_finite() && pivot.z.is_finite())
        {
            return false;
        }
        // The vessel check, forced current. Its events go to the coming step.
        let step = self.step_count + 1;
        let before = self.events.len();
        self.vessel_check(step);
        let raised: Vec<Event> = self.events.drain(before..).collect();
        self.teleport.events.extend(raised);
        let v = self.node_vessel(node);
        if self.teleport.moved.contains(&v) {
            return false;
        }
        let n = self.pos.len();
        let moved: Vec<bool> = (0..n as u32)
            .map(|i| self.node_flags[i as usize] & NODE_ALIVE != 0 && self.node_vessel(i) == v)
            .collect();
        // The guard: nothing live joins a moved node to an unmoved one.
        for k in 0..self.beam_a.len() as u32 {
            let (a, b) = (self.beam_a[k as usize] as usize, self.beam_b[k as usize] as usize);
            if self.beam_alive(k) && moved[a] != moved[b] {
                return false;
            }
        }
        for j in 0..self.joint_count() as usize {
            if self.joint_nodes_live(j) && !self.joint_dead[j] {
                let ns = self.joint_nodes[j];
                if ns.iter().any(|&x| moved[x as usize] != moved[ns[0] as usize]) {
                    return false;
                }
            }
        }
        self.teleport.ever = true;
        self.teleport.moved.push(v);
        self.teleport_divide_shared_bodies(v);

        let turned = st.turned();
        let point = |p: Vec3| {
            if turned {
                st.q.rotate(p - pivot) + pivot + st.shift
            } else {
                p + st.shift
            }
        };
        let direction = |d: Vec3| match mode {
            MOVE_ZERO => Vec3::ZERO,
            MOVE_KEEP => d,
            _ if turned => st.q.rotate(d),
            _ => d,
        };
        // Bodies a moved node rides, ascending.
        let mut bodies: Vec<u32> = (0..n).filter(|&i| moved[i] && self.node_body[i] != NO_BODY).map(|i| self.node_body[i]).collect();
        bodies.sort_unstable();
        bodies.dedup();
        for &b in &bodies {
            let b = b as usize;
            self.body_centre[b] = point(self.body_centre[b]);
            self.body_prev_centre[b] = point(self.body_prev_centre[b]);
            if turned && self.planet.is_some() {
                // On a planet the composed rotation is normalised (plan 020, phase 20.1), so
                // repeated turns about the centre never drift off unit length. Flat worlds keep
                // the plain product, so their recorded teleports hash as before.
                self.body_rot[b] = st.q.mul(self.body_rot[b]).normalize();
                self.body_prev_rot[b] = st.q.mul(self.body_prev_rot[b]).normalize();
            } else if turned {
                self.body_rot[b] = st.q.mul(self.body_rot[b]);
                self.body_prev_rot[b] = st.q.mul(self.body_prev_rot[b]);
            }
            self.body_vel[b] = direction(self.body_vel[b]);
            self.body_omega[b] = direction(self.body_omega[b]);
        }
        for i in 0..n {
            if moved[i] {
                self.pos[i] = point(self.pos[i]);
                self.vel[i] = direction(self.vel[i]);
            }
        }
        self.teleport_caches(&moved, &st, &point);
        true
    }

    /// A body ridden by nodes of vessel `v` and of another is divided as the vessel check divides
    /// one (the other vessels' segments released, each share made rigid again).
    fn teleport_divide_shared_bodies(&mut self, v: u32) {
        if !self.vessel.ever {
            return; // one vessel: no body spans two
        }
        let segs = self.seg_body.len();
        for b in 0..self.body_slot_count() {
            if !self.body_alive(b) {
                continue;
            }
            let members: Vec<u32> = (0..segs as u32).filter(|&s| self.seg_body[s as usize] == b).collect();
            let has = members.iter().any(|&s| self.vessel.seg[s as usize] == v);
            let away: Vec<u32> = members.iter().copied().filter(|&s| self.vessel.seg[s as usize] != v).collect();
            if !has || away.is_empty() {
                continue;
            }
            self.release(&away);
            let mut others: Vec<u32> = away.iter().map(|&s| self.vessel.seg[s as usize]).collect();
            others.sort_unstable();
            others.dedup();
            for o in others {
                let share: Vec<u32> = away.iter().copied().filter(|&s| self.vessel.seg[s as usize] == o).collect();
                let _ = self.make_rigid(&share);
            }
            for &s in &members {
                let u = s as usize;
                if u < self.sleep.asleep.len() && self.sleep.asleep[u] != 0 {
                    self.sleep.settle_left[u] = crate::sleep::SETTLE_STEPS;
                }
            }
        }
    }

    /// The per-step caches a move touches (module docs).
    fn teleport_caches(&mut self, moved: &[bool], st: &Staged, point: &dyn Fn(Vec3) -> Vec3) {
        // Craft pairs: inside the moved set moved with it, across it dropped.
        let mut keep = Vec::with_capacity(self.collide.pairs.len());
        for p in 0..self.collide.pairs.len() {
            let mut pair = self.collide.pairs[p];
            let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
            let (ma, mb) = (moved[ns[0] as usize], moved[ns[2] as usize]);
            if ma != mb {
                continue;
            }
            if ma {
                pair.pa = point(pair.pa);
                pair.pb = point(pair.pb);
            }
            keep.push(pair);
        }
        self.collide.pairs = keep;
        // Touching vessel pairs with exactly one side moved are forgotten.
        let mv: Vec<u32> = self.teleport.moved.clone();
        // Each one forgotten ends its contact (plan 024, phase 24.1), sent with the step's start.
        let step = self.step_count + 1;
        for &(a, b) in &self.collide.touching {
            if mv.contains(&a) != mv.contains(&b) {
                let e = Event { kind: crate::event::EVENT_CONTACT_ENDED, index: a, step, value: b as Real };
                self.teleport.events.push(e);
            }
        }
        self.collide.touching.retain(|&(a, b)| mv.contains(&a) == mv.contains(&b));
        // Sleep caches, once sized.
        if self.sleep.near.len() == self.pos.len() {
            let turned = st.turned();
            for i in 0..self.pos.len() {
                if moved[i] && turned {
                    self.sleep.pushed[i] = st.q.rotate(self.sleep.pushed[i]);
                }
            }
            if self.ground().is_some() {
                for i in 0..self.pos.len() {
                    if moved[i] {
                        if let Some(near) = self.sleep_near_now(i) {
                            self.sleep.near[i] = near;
                        }
                    }
                }
            }
        }
    }
}
