//! The rest-overlap margin (plan 016, phase 16.2).
//!
//! A craft's parts overlap where they join: the plane's wing and tail roots hold hundreds of
//! cross-part pairs that already overlap at spawn. Pushing on them makes a craft at rest fight
//! itself. So each such pair gets a margin `m0`, the overlap it had when it was first seen plus
//! [`REST_EPS`], and its contact pushes only on the excess: its radius in the solve is
//! `ra + rb − m0`, and it is listed only when `gap + m0 < margin`.
//!
//! - **Captured** at the first self-on search after a node is tagged (`CMD_SET_PART`, the spawn)
//!   or after self-collision is turned on (`CMD_SET_SELF_COLLIDE`, the activation): every
//!   same-vessel candidate of disjoint parts touching such a node whose gap is under
//!   [`REST_EPS`], filter 1 or not (a link that breaks later must not turn a seam into a push).
//!   Activation and spawn are one mechanism: the activation's ignore-until-separated list is the
//!   same entries.
//! - **Sampled joint poses:** for each live hinge or limited slider with a new node, the side `B`
//!   reached from its `B` nodes without the joint is turned (moved) to [`REST_POSES`] poses over
//!   its range, and every moved-against-unmoved feature pair under [`REST_EPS`] gets an entry
//!   tied to the joint. A limited hinge samples `min + k (max − min) / 3`, an unlimited one
//!   `0, π/2, π, −π/2` from its build pose; a limited slider its range the same way. Unlimited
//!   sliders, wheel units and sides that loop back to `A` are not sampled.
//! - **Dropped** (zero on separation) when the pair's gap passes [`REST_EPS`], when it is no longer
//!   a search candidate (its boxes apart: the gap is then over twice the skin), when a feature is
//!   deleted, or when the rules drop the pair. An entry tied to a joint is kept while the joint
//!   lives, whatever the gap, and becomes an ordinary one when the joint dies.
//!
//! The table is one list for the world, sorted by `(kind, a, b)` as the pairs are, one array per
//! field; it is hashed while self-collision is set. An entry also applies across vessels after a
//! split: the overlap a piece left with is ignored until it separates, like a ghost.
//!
//! - **Captured at a tear** (plan 035): the first self-on search after a vessel parts at a hot beam
//!   gives every overlapping pair of the two pieces an entry. A structure crushed before it tore overlaps itself
//!   along the tear, and the ghost pass would take that for two craft spawned in one place and
//!   slide them apart at a set speed, whatever the friction. Cold tears still ghost, so worlds
//!   without heat keep their hashes.

use crate::collide::{canonical, capsule_radius, closest_on_segment, closest_segments, pair_allowed, Collide, NO_PART};
use crate::joint::{measure, slide_position, JOINT_HINGE, JOINT_SLIDER};
use crate::maths::{sin_cos, PI};
use crate::real::{Real, Vec3};
use crate::world::World;

/// The margin added to a pair's rest overlap, and the gap beyond which it has separated, metres:
/// the contact skin. Picked by L3 (plan 016, 16.2): at 5 mm the thin plane's tail, sagging onto
/// its wing at rest, made two new yields; at 1 cm none (ER 016).
pub const REST_EPS: Real = 0.01;

/// Poses sampled over a joint's range.
pub const REST_POSES: u32 = 4;

/// An entry tied to no joint.
pub const REST_NO_JOINT: u32 = u32::MAX;

/// One entry before it is merged: `(kind, a, b, m0, joint)`.
pub(crate) type RestEntry = (u32, u32, u32, Real, u32);

fn get(words: &[u64], i: u32) -> bool {
    words.get((i / 64) as usize).map_or(false, |w| w >> (i % 64) & 1 != 0)
}

impl Collide {
    /// Where `(kind, a, b)` is in the table, or where it would go.
    pub fn rest_find(&self, kind: u32, a: u32, b: u32) -> Result<usize, usize> {
        let (mut lo, mut hi) = (0usize, self.rest_kind.len());
        while lo < hi {
            let mid = (lo + hi) / 2;
            match (self.rest_kind[mid], self.rest_a[mid], self.rest_b[mid]).cmp(&(kind, a, b)) {
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
                std::cmp::Ordering::Equal => return Ok(mid),
            }
        }
        Err(lo)
    }

    /// The pair's margin, 0 without an entry.
    pub fn rest_margin(&self, kind: u32, a: u32, b: u32) -> Real {
        match self.rest_find(kind, a, b) {
            Ok(i) => self.rest_m0[i],
            Err(_) => 0.0,
        }
    }

    /// Entries in the table.
    pub fn rest_count(&self) -> u32 {
        self.rest_kind.len() as u32
    }

    /// Marks node `i` as new: the next self-on search captures its rest overlaps.
    pub(crate) fn rest_mark(&mut self, i: u32) {
        let w = (i / 64) as usize;
        if w >= self.rest_new.len() {
            self.rest_new.resize(w + 1, 0);
        }
        self.rest_new[w] |= 1 << (i % 64);
    }

    pub(crate) fn rest_is_new(&self, i: u32) -> bool {
        get(&self.rest_new, i)
    }

    /// Empties the table and the new marks (self-collision turned off).
    pub(crate) fn rest_clear(&mut self) {
        self.rest_kind.clear();
        self.rest_a.clear();
        self.rest_b.clear();
        self.rest_m0.clear();
        self.rest_joint.clear();
        self.rest_new.clear();
    }

    /// Keeps the entries `keep` says, in order.
    fn rest_retain(&mut self, keep: &[bool]) {
        let mut n = 0;
        for i in 0..keep.len() {
            if keep[i] {
                self.rest_kind[n] = self.rest_kind[i];
                self.rest_a[n] = self.rest_a[i];
                self.rest_b[n] = self.rest_b[i];
                self.rest_m0[n] = self.rest_m0[i];
                self.rest_joint[n] = self.rest_joint[i];
                n += 1;
            }
        }
        self.rest_kind.truncate(n);
        self.rest_a.truncate(n);
        self.rest_b.truncate(n);
        self.rest_m0.truncate(n);
        self.rest_joint.truncate(n);
    }

    /// Drops the entries naming node slot `i` as a sphere or beam slot `k` as a capsule (a
    /// deleted slot, so a reused one starts clean).
    pub(crate) fn rest_purge(&mut self, slot: u32, beam: bool) {
        use crate::collide::{PAIR_CAPSULE_CAPSULE, PAIR_SPHERE_CAPSULE, PAIR_SPHERE_SPHERE};
        if self.rest_kind.is_empty() {
            return;
        }
        let keep: Vec<bool> = (0..self.rest_kind.len())
            .map(|i| {
                let (k, a, b) = (self.rest_kind[i], self.rest_a[i], self.rest_b[i]);
                let hit = match (k, beam) {
                    (PAIR_SPHERE_SPHERE, false) => a == slot || b == slot,
                    (PAIR_SPHERE_CAPSULE, false) => a == slot,
                    (PAIR_SPHERE_CAPSULE, true) => b == slot,
                    (PAIR_CAPSULE_CAPSULE, true) => a == slot || b == slot,
                    _ => false,
                };
                !hit
            })
            .collect();
        self.rest_retain(&keep);
    }

    /// [`Collide::rest_purge`] for every marked node and beam in one pass.
    pub(crate) fn rest_purge_all(&mut self, nodes: &[bool], beams: &[bool]) {
        use crate::collide::{PAIR_CAPSULE_CAPSULE, PAIR_SPHERE_CAPSULE, PAIR_SPHERE_SPHERE};
        if self.rest_kind.is_empty() {
            return;
        }
        let on = |v: &[bool], i: u32| v.get(i as usize) == Some(&true);
        let keep: Vec<bool> = (0..self.rest_kind.len())
            .map(|i| {
                let (a, b) = (self.rest_a[i], self.rest_b[i]);
                !match self.rest_kind[i] {
                    PAIR_SPHERE_SPHERE => on(nodes, a) || on(nodes, b),
                    PAIR_SPHERE_CAPSULE => on(nodes, a) || on(beams, b),
                    PAIR_CAPSULE_CAPSULE => on(beams, a) || on(beams, b),
                    _ => false,
                }
            })
            .collect();
        self.rest_retain(&keep);
    }

    /// Merges `add` into the table: one entry per key, the larger margin, the lower joint.
    fn rest_merge(&mut self, mut add: Vec<RestEntry>) {
        if add.is_empty() {
            return;
        }
        self.rest_cross_known = false;
        for i in 0..self.rest_kind.len() {
            add.push((self.rest_kind[i], self.rest_a[i], self.rest_b[i], self.rest_m0[i], self.rest_joint[i]));
        }
        add.sort_unstable_by(|p, q| (p.0, p.1, p.2).cmp(&(q.0, q.1, q.2)));
        self.rest_kind.clear();
        self.rest_a.clear();
        self.rest_b.clear();
        self.rest_m0.clear();
        self.rest_joint.clear();
        for e in add {
            let n = self.rest_kind.len();
            if n > 0 && (self.rest_kind[n - 1], self.rest_a[n - 1], self.rest_b[n - 1]) == (e.0, e.1, e.2) {
                if e.3 > self.rest_m0[n - 1] {
                    self.rest_m0[n - 1] = e.3;
                }
                if e.4 < self.rest_joint[n - 1] {
                    self.rest_joint[n - 1] = e.4;
                }
                continue;
            }
            self.rest_kind.push(e.0);
            self.rest_a.push(e.1);
            self.rest_b.push(e.2);
            self.rest_m0.push(e.3);
            self.rest_joint.push(e.4);
        }
    }
}

/// `max(0, −gap) + REST_EPS`: the margin of a pair at `gap`.
fn margin_of(gap: Real) -> Real {
    (if gap < 0.0 { -gap } else { 0.0 }) + REST_EPS
}

impl World {
    /// Marks every live tagged node new (self-collision turned on: the activation).
    pub(crate) fn rest_mark_tagged(&mut self) {
        for i in 0..self.node_count() {
            if self.node_alive(i) && self.collide.part_of(i) != NO_PART {
                self.collide.rest_mark(i);
            }
        }
    }

    /// With activation on, whether the search could list this entry's pair this step: features
    /// of two vessels, or of one with a side active (or new) and not both asleep. An entry not
    /// judged is kept as it is.
    fn rest_judged(&self, kind: u32, a: u32, b: u32) -> bool {
        let ns = crate::island::pair_nodes(self, kind, a, b);
        let live = |i: u32| i != crate::island::NO_NODE;
        if !ns.iter().all(|&i| !live(i) || self.node_alive(i)) {
            return true;
        }
        if self.node_vessel(ns[0]) != self.node_vessel(ns[2]) {
            return true;
        }
        let c = &self.collide;
        let act = ns.iter().any(|&i| live(i) && (c.node_act(i) || c.rest_is_new(i)));
        act && !ns.iter().all(|&i| !live(i) || self.node_asleep(i))
    }

    /// Whether some entry's two sides are in different vessels (cached until the vessel ids or
    /// the table change).
    fn rest_cross_any(&mut self) -> bool {
        if !self.collide.rest_cross_known {
            let mut any = false;
            for i in 0..self.collide.rest_kind.len() {
                let ns = crate::island::pair_nodes(self, self.collide.rest_kind[i], self.collide.rest_a[i], self.collide.rest_b[i]);
                if self.node_vessel(ns[0]) != self.node_vessel(ns[2]) {
                    any = true;
                    break;
                }
            }
            self.collide.rest_cross_known = true;
            self.collide.rest_cross_any = any;
        }
        self.collide.rest_cross_any
    }

    fn rest_joint_alive(&self, j: u32) -> bool {
        let j = j as usize;
        j < self.joint_count() as usize && self.joint_nodes_live(j) && !self.joint_dead[j] && !self.joint_broken[j]
    }

    /// The table's update at a self-on search, from its candidates as `(kind, a, b, same vessel)`
    /// in canonical form (module docs). Clears the new marks. A vessel `at_rest` was not searched
    /// against itself, because nothing in it changed: its own entries stay.
    pub(crate) fn rest_update(&mut self, cand: &[(u32, u32, u32, bool)], torn: &[(u32, u32)], at_rest: &[bool]) {
        let any_new = self.collide.rest_new.iter().any(|&w| w != 0);
        if self.collide.rest_kind.is_empty() && !any_new && torn.is_empty() {
            return;
        }
        // With activation (16.3), a same-vessel entry is only judged when the search could list
        // its pair this step: an intact craft's table rests untouched, and only its cross-vessel
        // entries (left by a split) need a look.
        let lazy = self.collide.activation_on();
        if lazy && !any_new && torn.is_empty() && !self.collide.any_act() && !self.rest_cross_any() {
            return;
        }
        let touches_new = |w: &World, kind: u32, a: u32, b: u32| {
            crate::island::pair_nodes(w, kind, a, b)
                .iter()
                .any(|&i| i != crate::island::NO_NODE && w.collide.rest_is_new(i))
        };
        let mut seen = vec![false; self.collide.rest_kind.len()];
        let mut add: Vec<RestEntry> = Vec::new();
        for &(kind, a, b, same) in cand {
            let at = self.collide.rest_find(kind, a, b).ok();
            let new = any_new && same && touches_new(self, kind, a, b);
            let tore = !torn.is_empty() && !same && {
                let ns = crate::island::pair_nodes(self, kind, a, b);
                let (va, vb) = (self.node_vessel(ns[0]), self.node_vessel(ns[2]));
                torn.contains(&(va.min(vb), va.max(vb)))
            };
            if at.is_none() && !new && !tore {
                continue;
            }
            if !pair_allowed(self, kind, a, b) {
                continue;
            }
            let gap = crate::collide::measure_pair(self, kind, a, b).0;
            if let Some(i) = at {
                if !(gap > REST_EPS) {
                    seen[i] = true;
                }
            }
            if (new && gap < REST_EPS) || (tore && gap < 0.0) {
                add.push((kind, a, b, margin_of(gap), REST_NO_JOINT));
            }
        }
        let unsearched = |w: &World, i: usize| {
            let ns = crate::island::pair_nodes(w, w.collide.rest_kind[i], w.collide.rest_a[i], w.collide.rest_b[i]);
            let v = w.node_vessel(ns[0]);
            v == w.node_vessel(ns[2]) && at_rest.get(v as usize) == Some(&true)
        };
        let keep: Vec<bool> = (0..seen.len())
            .map(|i| {
                let j = self.collide.rest_joint[i];
                seen[i]
                    || unsearched(self, i)
                    || (j != REST_NO_JOINT && self.rest_joint_alive(j))
                    || (lazy && !self.rest_judged(self.collide.rest_kind[i], self.collide.rest_a[i], self.collide.rest_b[i]))
            })
            .collect();
        self.collide.rest_retain(&keep);
        // A joint that died leaves its entries as ordinary ones.
        for i in 0..self.collide.rest_joint.len() {
            let j = self.collide.rest_joint[i];
            if j != REST_NO_JOINT && !self.rest_joint_alive(j) {
                self.collide.rest_joint[i] = REST_NO_JOINT;
            }
        }
        if any_new {
            add.extend(self.rest_joint_poses());
        }
        self.collide.rest_merge(add);
        self.collide.rest_new.clear();
    }

    /// Entries from the sampled poses of every live hinge and limited slider with a new node
    /// (module docs), in joint order.
    fn rest_joint_poses(&self) -> Vec<RestEntry> {
        let mut out = Vec::new();
        let joints = self.joint_count();
        if joints == 0 {
            return out;
        }
        let n = self.node_count() as usize;
        // Every live link with the joint it belongs to (`u32::MAX` for a beam or a wheel), as an
        // adjacency list in node order.
        let mut edges: Vec<(u32, u32, u32)> = Vec::new();
        for k in 0..self.beam_count() {
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            if self.beam_alive(k) && self.node_alive(a) && self.node_alive(b) && a != b {
                edges.push((a, b, u32::MAX));
                edges.push((b, a, u32::MAX));
            }
        }
        for j in 0..joints {
            if self.rest_joint_alive(j) {
                let ns = self.joint_nodes[j as usize];
                for x in 0..6 {
                    for y in 0..6 {
                        if x != y {
                            edges.push((ns[x], ns[y], j));
                        }
                    }
                }
            }
        }
        for u in 0..self.wheel_nodes.len() {
            if self.wheel_live(u) {
                let [a, b] = self.wheel_nodes[u];
                edges.push((a, b, u32::MAX));
                edges.push((b, a, u32::MAX));
            }
        }
        edges.sort_unstable();
        let mut start = vec![0usize; n + 1];
        for e in &edges {
            start[e.0 as usize + 1] += 1;
        }
        for i in 0..n {
            start[i + 1] += start[i];
        }
        for j in 0..joints {
            let kind = self.joint_kind[j as usize];
            if !(kind == JOINT_HINGE || kind == JOINT_SLIDER) || !self.rest_joint_alive(j) {
                continue;
            }
            let ns = self.joint_nodes[j as usize];
            if !ns.iter().any(|&i| self.collide.rest_is_new(i)) {
                continue;
            }
            // Side B without this joint.
            let mut moved = vec![false; n];
            let mut stack: Vec<u32> = vec![ns[3], ns[4], ns[5]];
            for &i in &stack {
                moved[i as usize] = true;
            }
            while let Some(i) = stack.pop() {
                for e in &edges[start[i as usize]..start[i as usize + 1]] {
                    if e.2 != j && !moved[e.1 as usize] {
                        moved[e.1 as usize] = true;
                        stack.push(e.1);
                    }
                }
            }
            if moved[ns[0] as usize] || moved[ns[1] as usize] || moved[ns[2] as usize] {
                continue; // a loop: B reaches A without the joint
            }
            let p6 = ns.map(|i| self.pos[i as usize]);
            let (lo, hi) = (self.joint_min[j as usize], self.joint_max[j as usize]);
            let targets: Vec<Real> = if kind == JOINT_HINGE {
                if lo > -PI || hi < PI {
                    (0..REST_POSES).map(|k| lo + (hi - lo) * k as Real / (REST_POSES - 1) as Real).collect()
                } else {
                    vec![0.0, 0.5 * PI, PI, -0.5 * PI]
                }
            } else if lo.is_finite() && hi.is_finite() {
                (0..REST_POSES).map(|k| lo + (hi - lo) * k as Real / (REST_POSES - 1) as Real).collect()
            } else {
                continue;
            };
            let now = if kind == JOINT_HINGE {
                match measure(p6, self.joint_zero[j as usize]) {
                    Some(g) => g.angle,
                    None => continue,
                }
            } else {
                match slide_position(p6, self.joint_slide_zero[j as usize]) {
                    Some(x) => x,
                    None => continue,
                }
            };
            let axis = p6[1] - p6[0];
            let al = axis.length();
            if !(al > 0.0) {
                continue;
            }
            let u = axis / al;
            let vessel = self.node_vessel(ns[3]);
            let (mv, still) = self.rest_sides(&moved, vessel);
            if mv.is_empty() || still.is_empty() {
                continue;
            }
            let mut pos = self.pos.clone();
            for &t in &targets {
                let d = t - now;
                let (s, c) = sin_cos(d);
                for i in 0..n {
                    if !moved[i] {
                        continue;
                    }
                    pos[i] = if kind == JOINT_HINGE {
                        let v = self.pos[i] - p6[0];
                        p6[0] + v * c + u.cross(v) * s + u * (u.dot(v) * (1.0 - c))
                    } else {
                        self.pos[i] + u * d
                    };
                }
                for &f in &mv {
                    for &g in &still {
                        if !parts_disjoint(self, f, g) {
                            continue;
                        }
                        let (kind, a, b) = canonical(f.0, f.1, g.0, g.1);
                        if !pair_allowed(self, kind, a, b) {
                            continue;
                        }
                        let gap = gap_at(self, &pos, kind, a, b);
                        if gap < REST_EPS {
                            out.push((kind, a, b, margin_of(gap), j));
                        }
                    }
                }
            }
        }
        out
    }

    /// The surface features of `vessel`, as `(capsule, index)`, split into those on the moved side
    /// and the rest; untagged ones left out.
    fn rest_sides(&self, moved: &[bool], vessel: u32) -> (Vec<(bool, u32)>, Vec<(bool, u32)>) {
        let (mut mv, mut still) = (Vec::new(), Vec::new());
        for i in 0..self.node_count() {
            if self.node_alive(i)
                && self.collide.node_flag(i)
                && self.node_vessel(i) == vessel
                && self.collide.part_of(i) != NO_PART
            {
                if moved[i as usize] { mv.push((false, i)) } else { still.push((false, i)) }
            }
        }
        for k in 0..self.beam_count() {
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            if self.beam_alive(k)
                && self.collide.beam_flag(k)
                && self.node_alive(a)
                && self.node_alive(b)
                && self.node_vessel(a) == vessel
                && self.collide.part_of(a) != NO_PART
                && self.collide.part_of(b) != NO_PART
            {
                match (moved[a as usize], moved[b as usize]) {
                    (true, true) => mv.push((true, k)),
                    (false, false) => still.push((true, k)),
                    _ => {}
                }
            }
        }
        (mv, still)
    }
}

/// The part tags of a feature's nodes.
fn parts(w: &World, f: (bool, u32)) -> [u32; 2] {
    if f.0 {
        [w.collide.part_of(w.beam_a[f.1 as usize]), w.collide.part_of(w.beam_b[f.1 as usize])]
    } else {
        let t = w.collide.part_of(f.1);
        [t, t]
    }
}

/// The search's rule for a same-vessel pair: no part tag in common.
fn parts_disjoint(w: &World, f: (bool, u32), g: (bool, u32)) -> bool {
    let (pf, pg) = (parts(w, f), parts(w, g));
    pf.iter().all(|x| pg.iter().all(|y| x != y))
}

/// The gap of a pair in canonical form with its nodes at `pos`.
fn gap_at(w: &World, pos: &[Vec3], kind: u32, a: u32, b: u32) -> Real {
    use crate::collide::{PAIR_SPHERE_CAPSULE, PAIR_SPHERE_SPHERE};
    let lerp = |p: Vec3, q: Vec3, t: Real| p + (q - p) * t;
    let ends = |k: u32| (pos[w.beam_a[k as usize] as usize], pos[w.beam_b[k as usize] as usize]);
    match kind {
        PAIR_SPHERE_SPHERE => (pos[a as usize] - pos[b as usize]).length() - w.radius[a as usize] - w.radius[b as usize],
        PAIR_SPHERE_CAPSULE => {
            let p = pos[a as usize];
            let (c0, c1) = ends(b);
            let t = closest_on_segment(p, c0, c1);
            (p - lerp(c0, c1, t)).length() - w.radius[a as usize] - capsule_radius(w, b)
        }
        _ => {
            let (a0, a1) = ends(a);
            let (b0, b1) = ends(b);
            let (s, t) = closest_segments(a0, a1, b0, b1);
            (lerp(a0, a1, s) - lerp(b0, b1, t)).length() - capsule_radius(w, a) - capsule_radius(w, b)
        }
    }
}
