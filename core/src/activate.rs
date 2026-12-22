//! Activation (plan 016, phase 16.3): which parts of a craft collide with the rest of it.
//!
//! With self-collision on ([`SELF_ON`]), a part of a vessel is **active** once it is damaged, and
//! only an active part's features are searched against the other parts of its own vessel. An
//! intact craft lists no self pair and pays one word check per step.
//!
//! - **Breaks.** A beam that breaks (in the solve, by a break group, or by `CMD_BREAK_BEAM`)
//!   activates the parts of both its ends: a break inside a part or on its boundary. A joint
//!   whose lock breaks activates the parts of its two axis nodes. The nodes wait in
//!   `act_pending` until the next step's activation pass, before its search.
//! - **Fold.** At capture (the first self-on step after a node is tagged), every boundary between
//!   two parts of one vessel joined by a live beam (a seam) or a locked joint gets a fold entry:
//!   a frame on each side, from the boundary's nodes and their one-hop neighbours in their own
//!   part, and the two frames' relative rotation then. Each step the rotation is measured again;
//!   past [`FOLD_ANGLE`] both parts activate and the entry is dropped. The frames are local to the
//!   boundary, so a wing bending elastically along its span folds little at its root, while a
//!   wing hanging on a broken root spar turns as a whole.
//! - **Driven joints.** A live, unlocked hinge or slider whose drive is moving it (a servo more
//!   than [`DRIVE_ANGLE_EPS`] or [`DRIVE_SLIDE_EPS`] off its target; a rotor, which spins about its own
//!   axis, never counts) makes the
//!   parts of its two axis nodes active for that step only (`driven`, not stored: it is a pure
//!   function of the hashed state). A parked servo activates nothing.
//! - **Cap.** At most [`ACTIVE_CAP`] stored active parts per vessel: those already active keep
//!   their place (they were activated earlier), and new ones of one step go in part-tag order.
//!   Driven parts are not counted.
//! - **Sleep** pauses the tests (a same-vessel pair whose features are all asleep is not
//!   searched) and keeps the flag.
//! - **Split.** A vessel holding a single part has no self pairs; its nodes' flags are cleared,
//!   which ends the activation of a part a split freed. A freed piece of several parts keeps its
//!   flags.
//! - **Capture.** Activating a part marks its nodes new, so the search that step captures the
//!   overlaps it has now as rest entries (the ignore-until-separated list, [`crate::rest`]).
//!
//! State (`active`, `act_pending`, the fold table) is hashed while the mode is [`SELF_ON`]. The
//! forced mode ([`crate::collide::SELF_FORCED`], test-only) treats every tagged node as active and
//! runs none of this. Deterministic maths only, every loop in ascending order.

use crate::collide::{Collide, NO_PART, SELF_FORCED, SELF_ON};
use crate::event::{EVENT_BREAK, EVENT_JOINT_BROKEN};
use crate::joint::{wrap, JOINT_FREE, JOINT_ROTOR, JOINT_SERVO, JOINT_SLIDER, JOINT_UNIT};
use crate::maths::{sin_cos, PI};
use crate::real::{Real, Vec3};
use crate::segment::NO_SEGMENT;
use crate::vessel::NO_VESSEL;
use crate::world::World;

/// The fold across a seam or locked joint that activates both its parts, radians: 10°
/// **[assumption]**, checked against the reference plane's 4 g turn in 16.3 (ER 016).
pub const FOLD_ANGLE: Real = 10.0 * PI / 180.0;
/// Stored active parts per vessel **[assumption]** (plan 016).
pub const ACTIVE_CAP: u32 = 8;
/// A hinge servo this far off its target, radians, is still driving (half a degree).
pub const DRIVE_ANGLE_EPS: Real = 0.01;
/// A slider servo this far off its target, metres, is still driving.
pub const DRIVE_SLIDE_EPS: Real = 0.005;
/// A fold entry not tied to a joint (its boundary has a live beam).
pub const FOLD_NO_JOINT: u32 = u32::MAX;
/// A frame's first two edges must be at least this long, metres; a side too small or too thin
/// for a frame gets no fold entry.
const FRAME_MIN: Real = 1.0e-3;

fn bit(words: &[u64], i: u32) -> bool {
    words.get((i / 64) as usize).map_or(false, |w| w >> (i % 64) & 1 != 0)
}

fn set_bit(words: &mut Vec<u64>, i: u32, on: bool) {
    let w = (i / 64) as usize;
    if w >= words.len() {
        if !on {
            return;
        }
        words.resize(w + 1, 0);
    }
    if on {
        words[w] |= 1 << (i % 64);
    } else {
        words[w] &= !(1 << (i % 64));
    }
}

impl Collide {
    /// Whether activation runs (self-collision on, not forced).
    pub fn activation_on(&self) -> bool {
        self.self_mode == Some(SELF_ON)
    }

    /// Node `i` is part of an active part: stored, driven this step, or (forced) tagged.
    pub fn node_act(&self, i: u32) -> bool {
        if self.self_mode == Some(SELF_FORCED) {
            return self.part_of(i) != NO_PART;
        }
        bit(&self.active, i) || bit(&self.driven, i)
    }

    /// Any node active (stored or driven) or, forced, every tagged one.
    pub fn any_act(&self) -> bool {
        self.self_mode == Some(SELF_FORCED) || self.active.iter().any(|&w| w != 0) || self.driven.iter().any(|&w| w != 0)
    }

    /// Live nodes with a stored active flag (a debugging count).
    pub fn active_count(&self) -> u32 {
        self.active.iter().map(|w| w.count_ones()).sum()
    }

    /// Empties the activation state (self-collision turned off).
    pub(crate) fn act_clear(&mut self) {
        self.active.clear();
        self.driven.clear();
        self.act_pending.clear();
        self.fold_nodes.clear();
        self.fold_rest.clear();
        self.fold_joint.clear();
    }

    /// A deleted node slot: no flag, no pending entry, no fold entry naming it.
    pub(crate) fn act_forget(&mut self, i: u32) {
        set_bit(&mut self.active, i, false);
        set_bit(&mut self.driven, i, false);
        self.act_pending.retain(|&n| n != i);
        if self.fold_nodes.is_empty() {
            return;
        }
        let keep: Vec<bool> = self.fold_nodes.iter().map(|ns| !ns.contains(&i)).collect();
        self.fold_retain(&keep);
    }

    fn fold_retain(&mut self, keep: &[bool]) {
        let mut n = 0;
        for i in 0..keep.len() {
            if keep[i] {
                self.fold_nodes[n] = self.fold_nodes[i];
                self.fold_rest[n] = self.fold_rest[i];
                self.fold_joint[n] = self.fold_joint[i];
                n += 1;
            }
        }
        self.fold_nodes.truncate(n);
        self.fold_rest.truncate(n);
        self.fold_joint.truncate(n);
    }
}

/// An orthonormal frame from three points: `e1` along `p1 − p0`, `e2` the part of `p2 − p0`
/// across it, `e3 = e1 × e2`. `None` when an edge is under [`FRAME_MIN`].
fn frame(p0: Vec3, p1: Vec3, p2: Vec3) -> Option<[Vec3; 3]> {
    let a = p1 - p0;
    let la = a.length();
    if !(la >= FRAME_MIN) {
        return None;
    }
    let e1 = a * (1.0 / la);
    let b = p2 - p0;
    let c = b - e1 * b.dot(e1);
    let lc = c.length();
    if !(lc >= FRAME_MIN) {
        return None;
    }
    let e2 = c * (1.0 / lc);
    Some([e1, e2, e1.cross(e2)])
}

/// `Fpᵀ Fq`, row-major: the rotation of frame `q` seen from frame `p`.
fn relative(p: &[Vec3; 3], q: &[Vec3; 3]) -> [Real; 9] {
    let mut r = [0.0; 9];
    for i in 0..3 {
        for j in 0..3 {
            r[i * 3 + j] = p[i].dot(q[j]);
        }
    }
    r
}

impl World {
    /// Whether node `i`'s segment is asleep.
    pub fn node_asleep(&self, i: u32) -> bool {
        let s = self.node_segment.get(i as usize).copied().unwrap_or(NO_SEGMENT);
        s != NO_SEGMENT && self.sleep.asleep.get(s as usize).map_or(false, |&a| a != 0)
    }

    /// `CMD_BREAK_BEAM` (and any break): both ends' parts activate at the next pass.
    pub(crate) fn act_beam_broke(&mut self, k: u32) {
        if self.collide.activation_on() && k < self.beam_count() {
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            self.collide.act_pending.push(a);
            self.collide.act_pending.push(b);
        }
    }

    /// After the step's breaks and split (in `finish_step`): the step's beam breaks and broken
    /// locks, in event order, go on the pending list.
    pub(crate) fn act_after_step(&mut self) {
        if !self.collide.activation_on() {
            return;
        }
        let mut add: Vec<u32> = Vec::new();
        for e in &self.events {
            if e.kind == EVENT_BREAK && e.index < self.beam_count() {
                add.push(self.beam_a[e.index as usize]);
                add.push(self.beam_b[e.index as usize]);
            } else if e.kind == EVENT_JOINT_BROKEN && e.index < self.joint_count() {
                let ns = self.joint_nodes[e.index as usize];
                add.push(ns[0]);
                add.push(ns[3]);
            }
        }
        self.collide.act_pending.extend(add);
    }

    /// The activation pass, before the search (vessel ids current): fold entries built for new
    /// boundaries and measured, the driven parts of this step, then the split end, the pending
    /// activations under the cap, and their nodes marked new for capture.
    pub(crate) fn activation_pass(&mut self) {
        self.collide.fold_min_cos = 1.0;
        if !self.collide.activation_on() {
            return;
        }
        if self.collide.rest_new.iter().any(|&w| w != 0) {
            self.fold_build();
        }
        if !self.collide.fold_nodes.is_empty() {
            self.fold_measure();
        }
        self.drive_pass();
        let stored = self.collide.active.iter().any(|&w| w != 0);
        if !stored && self.collide.act_pending.is_empty() {
            return;
        }
        let ids = self.vessel_ids() as usize;
        let n = self.node_count();
        // Per vessel: its first part tag and whether it holds more than one.
        let mut first = vec![NO_PART; ids];
        let mut multi = vec![false; ids];
        for i in 0..n {
            let t = self.collide.part_of(i);
            if t == NO_PART || !self.node_alive(i) {
                continue;
            }
            let v = self.node_vessel(i) as usize;
            if v >= ids {
                continue;
            }
            if first[v] == NO_PART {
                first[v] = t;
            } else if first[v] != t {
                multi[v] = true;
            }
        }
        // The split end, and the parts already active per vessel.
        let mut have: Vec<(u32, u32)> = Vec::new();
        for i in 0..n {
            if !bit(&self.collide.active, i) {
                continue;
            }
            let v = if self.node_alive(i) { self.node_vessel(i) } else { NO_VESSEL };
            let t = self.collide.part_of(i);
            if v == NO_VESSEL || (v as usize) >= ids || !multi[v as usize] || t == NO_PART {
                set_bit(&mut self.collide.active, i, false);
            } else {
                have.push((v, t));
            }
        }
        have.sort_unstable();
        have.dedup();
        let pending = std::mem::take(&mut self.collide.act_pending);
        if pending.is_empty() {
            return;
        }
        let mut want: Vec<(u32, u32)> = pending
            .iter()
            .filter(|&&i| i < n && self.node_alive(i))
            .map(|&i| (self.node_vessel(i), self.collide.part_of(i)))
            .filter(|&(v, t)| v != NO_VESSEL && (v as usize) < ids && t != NO_PART && multi[v as usize])
            .collect();
        want.sort_unstable();
        want.dedup();
        let mut count = vec![0u32; ids];
        for &(v, _) in &have {
            count[v as usize] += 1;
        }
        let mut take: Vec<(u32, u32)> = Vec::new();
        for &(v, t) in &want {
            if have.binary_search(&(v, t)).is_ok() || count[v as usize] >= ACTIVE_CAP {
                continue;
            }
            count[v as usize] += 1;
            take.push((v, t));
        }
        if take.is_empty() {
            return;
        }
        for i in 0..n {
            let t = self.collide.part_of(i);
            if t == NO_PART || !self.node_alive(i) {
                continue;
            }
            if take.binary_search(&(self.node_vessel(i), t)).is_ok() {
                set_bit(&mut self.collide.active, i, true);
                self.collide.rest_mark(i);
            }
        }
    }

    /// This step's driven parts (module docs), recomputed from the joints.
    fn drive_pass(&mut self) {
        let was = self.collide.driven.iter().any(|&w| w != 0);
        if was {
            self.collide.driven.clear();
        }
        let joints = self.joint_count() as usize;
        let mut parts: Vec<(u32, u32)> = Vec::new();
        for j in 0..joints {
            if self.joint_kind[j] == JOINT_UNIT
                || self.joint_locked[j]
                || self.joint_dead[j]
                || self.joint_mode[j] == JOINT_FREE
                || !(self.joint_cap[j] > 0.0)
                || !self.joint_nodes_live(j)
            {
                continue;
            }
            let target = self.joint_target[j];
            let angle = self.joint_angle[j];
            let moving = match self.joint_mode[j] {
                // A rotor spins about its own axis, so the volume it sweeps does not change: a
                // spinning wheel is not a part moving into its craft (16.6: it kept every driving
                // rover's whole vessel in the intra-vessel stage, +60% on B3).
                JOINT_ROTOR => false,
                JOINT_SERVO if self.joint_kind[j] == JOINT_SLIDER => {
                    let d = target - angle;
                    d > DRIVE_SLIDE_EPS || d < -DRIVE_SLIDE_EPS
                }
                JOINT_SERVO => {
                    let d = wrap(target - angle);
                    d > DRIVE_ANGLE_EPS || d < -DRIVE_ANGLE_EPS
                }
                _ => false,
            };
            if !moving {
                continue;
            }
            for k in [0, 3] {
                let i = self.joint_nodes[j][k];
                let t = self.collide.part_of(i);
                if t != NO_PART {
                    parts.push((self.node_vessel(i), t));
                }
            }
        }
        if parts.is_empty() {
            return;
        }
        parts.sort_unstable();
        parts.dedup();
        for i in 0..self.node_count() {
            let t = self.collide.part_of(i);
            if t != NO_PART && self.node_alive(i) && parts.binary_search(&(self.node_vessel(i), t)).is_ok() {
                set_bit(&mut self.collide.driven, i, true);
            }
        }
    }

    /// Fold entries for every boundary with a new node whose two parts are not active (module
    /// docs), in `(vessel, lower tag, higher tag)` order, skipping a boundary already in the table.
    fn fold_build(&mut self) {
        let c = &self.collide;
        let tagged = |w: &World, i: u32| w.node_alive(i) && c.part_of(i) != NO_PART;
        // Boundary links `(vessel, lower tag, higher tag, node on the lower side, node on the
        // higher side, joint)`, and the same-part edges for the one-hop neighbours.
        let mut links: Vec<(u32, u32, u32, u32, u32, u32)> = Vec::new();
        let mut edges: Vec<(u32, u32)> = Vec::new();
        for k in 0..self.beam_count() {
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            if !self.beam_alive(k) || a == b || !tagged(self, a) || !tagged(self, b) {
                continue;
            }
            let (ta, tb) = (c.part_of(a), c.part_of(b));
            let v = self.node_vessel(a);
            if v != self.node_vessel(b) {
                continue;
            }
            if ta == tb {
                edges.push((a, b));
                edges.push((b, a));
            } else if c.rest_is_new(a) || c.rest_is_new(b) {
                let (lo, hi) = if ta < tb { ((ta, a), (tb, b)) } else { ((tb, b), (ta, a)) };
                links.push((v, lo.0, hi.0, lo.1, hi.1, FOLD_NO_JOINT));
            }
        }
        for j in 0..self.joint_count() as usize {
            if !self.joint_locked[j] || self.joint_dead[j] || self.joint_kind[j] == JOINT_UNIT || !self.joint_nodes_live(j) {
                continue;
            }
            let ns = self.joint_nodes[j];
            let (a, b) = (ns[0], ns[3]);
            if !tagged(self, a) || !tagged(self, b) {
                continue;
            }
            let (ta, tb) = (c.part_of(a), c.part_of(b));
            let v = self.node_vessel(a);
            if ta == tb || v != self.node_vessel(b) || !ns.iter().any(|&i| c.rest_is_new(i)) {
                continue;
            }
            for x in 0..3 {
                let (p, q) = (ns[x], ns[x + 3]);
                if c.part_of(p) != ta || c.part_of(q) != tb {
                    continue;
                }
                let (lo, hi) = if ta < tb { ((ta, p), (tb, q)) } else { ((tb, q), (ta, p)) };
                links.push((v, lo.0, hi.0, lo.1, hi.1, j as u32));
            }
        }
        if links.is_empty() {
            return;
        }
        links.sort_unstable();
        edges.sort_unstable();
        edges.dedup();
        // One side's frame: its boundary nodes and their one-hop same-part neighbours.
        let side_frame = |w: &World, nodes: &mut Vec<u32>| -> Option<([u32; 3], [Vec3; 3])> {
            let base = nodes.clone();
            for &i in &base {
                let at = edges.partition_point(|e| e.0 < i);
                for e in &edges[at..] {
                    if e.0 != i {
                        break;
                    }
                    nodes.push(e.1);
                }
            }
            nodes.sort_unstable();
            nodes.dedup();
            let n0 = nodes[0];
            let p0 = w.pos[n0 as usize];
            let mut n1 = n0;
            let mut d1 = 0.0 as Real;
            for &i in nodes.iter() {
                let d = (w.pos[i as usize] - p0).length_squared();
                if d > d1 {
                    d1 = d;
                    n1 = i;
                }
            }
            let axis = w.pos[n1 as usize] - p0;
            let la = axis.length_squared();
            if !(la > 0.0) {
                return None;
            }
            let mut n2 = n0;
            let mut d2 = 0.0 as Real;
            for &i in nodes.iter() {
                let r = w.pos[i as usize] - p0;
                let t = r.dot(axis) / la;
                let d = (r - axis * t).length_squared();
                if d > d2 {
                    d2 = d;
                    n2 = i;
                }
            }
            let f = frame(p0, w.pos[n1 as usize], w.pos[n2 as usize])?;
            Some(([n0, n1, n2], f))
        };
        let mut add_nodes: Vec<[u32; 6]> = Vec::new();
        let mut add_rest: Vec<[Real; 9]> = Vec::new();
        let mut add_joint: Vec<u32> = Vec::new();
        let mut g = 0;
        while g < links.len() {
            let key = (links[g].0, links[g].1, links[g].2);
            let mut h = g;
            let (mut lo, mut hi) = (Vec::new(), Vec::new());
            let mut joint = FOLD_NO_JOINT;
            let mut beam = false;
            while h < links.len() && (links[h].0, links[h].1, links[h].2) == key {
                lo.push(links[h].3);
                hi.push(links[h].4);
                if links[h].5 == FOLD_NO_JOINT {
                    beam = true;
                } else if links[h].5 < joint {
                    joint = links[h].5;
                }
                h += 1;
            }
            g = h;
            lo.sort_unstable();
            lo.dedup();
            hi.sort_unstable();
            hi.dedup();
            // Neither part active (a boundary of an active part has nothing left to report).
            if bit(&self.collide.active, lo[0]) || bit(&self.collide.active, hi[0]) {
                continue;
            }
            let (Some((na, fa)), Some((nb, fb))) = (side_frame(self, &mut lo), side_frame(self, &mut hi)) else {
                continue;
            };
            let ns = [na[0], na[1], na[2], nb[0], nb[1], nb[2]];
            if self.collide.fold_nodes.contains(&ns) || add_nodes.contains(&ns) {
                continue;
            }
            add_nodes.push(ns);
            add_rest.push(relative(&fa, &fb));
            add_joint.push(if beam { FOLD_NO_JOINT } else { joint });
        }
        self.collide.fold_nodes.extend(add_nodes);
        self.collide.fold_rest.extend(add_rest);
        self.collide.fold_joint.extend(add_joint);
    }

    /// Measures every fold entry (module docs): a fold past [`FOLD_ANGLE`] activates both parts.
    /// Entries with a dead node, their sides in two vessels, an active side, or (joint-only) an
    /// unlocked joint are dropped; one whose six nodes all sleep is skipped.
    fn fold_measure(&mut self) {
        let limit = sin_cos(FOLD_ANGLE).1;
        let count = self.collide.fold_nodes.len();
        let mut keep = vec![true; count];
        let mut fire: Vec<u32> = Vec::new();
        let mut min_cos = 1.0 as Real;
        for e in 0..count {
            let ns = self.collide.fold_nodes[e];
            let j = self.collide.fold_joint[e];
            if !ns.iter().all(|&i| self.node_alive(i))
                || self.node_vessel(ns[0]) != self.node_vessel(ns[3])
                || bit(&self.collide.active, ns[0])
                || bit(&self.collide.active, ns[3])
                || (j != FOLD_NO_JOINT
                    && (!self.joint_locked[j as usize] || self.joint_dead[j as usize] || !self.joint_nodes_live(j as usize)))
            {
                keep[e] = false;
                continue;
            }
            if ns.iter().all(|&i| self.node_asleep(i)) {
                continue;
            }
            let p = |k: usize| self.pos[ns[k] as usize];
            let (Some(fa), Some(fb)) = (frame(p(0), p(1), p(2)), frame(p(3), p(4), p(5))) else {
                continue;
            };
            let r = relative(&fa, &fb);
            let r0 = &self.collide.fold_rest[e];
            let mut tr = 0.0 as Real;
            for k in 0..9 {
                tr += r[k] * r0[k];
            }
            let cos = 0.5 * (tr - 1.0);
            if cos < min_cos {
                min_cos = cos;
            }
            if cos < limit {
                fire.push(ns[0]);
                fire.push(ns[3]);
                keep[e] = false;
            }
        }
        self.collide.fold_min_cos = min_cos;
        self.collide.fold_retain(&keep);
        self.collide.act_pending.extend(fire);
    }
}
