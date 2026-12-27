//! Waking only what is close to a change the host made.
//!
//! A command that takes something away, or moves the ground, wakes the parked pieces that may have
//! leaned on it and leaves the rest of a resting field asleep ([`crate::park`]).
//!
//! - **A thing that goes** ([`crate::retire`], `CMD_DELETE_NODE`): parked nodes, and the ends of
//!   parked beams, whose box comes within [`WAKE_REACH`] (and their radii) of its box. A deleted node
//!   also wakes the craft it was part of, on both sides of every beam and joint that went with it.
//! - **Terrain heights** (`CMD_TERRAIN_HEIGHTS`): parked nodes and beams over a cell with a corner
//!   whose height changed. Writing the height a corner has already wakes nothing.
//!
//! A run of such records is one pass over the world: what changed is noted record by record and
//! looked up before the next command of another kind, or at the end of the batch
//! ([`World::wake_near_changes`]). So nothing noted outlives a batch and none of it is saved. All of
//! it is read from the state, so a loaded save wakes the same pieces.
//!
//! Solids of shapes alone have no nodes to look for. With any shape in the world, all wake.

use crate::body::NO_BODY;
use crate::park::WAKE_COMMAND;
use crate::real::{Real, Vec3};
use crate::surface_load::WAKE_GROUND;
use crate::world::{World, BEAM_ALIVE};

/// How far past touching a parked piece still wakes when its neighbour goes, metres.
pub const WAKE_REACH: Real = 0.1;

/// A box around points with a radius.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Reach {
    lo: Vec3,
    hi: Vec3,
}

impl Reach {
    pub(crate) const EMPTY: Reach = Reach {
        lo: Vec3 { x: Real::INFINITY, y: Real::INFINITY, z: Real::INFINITY },
        hi: Vec3 { x: Real::NEG_INFINITY, y: Real::NEG_INFINITY, z: Real::NEG_INFINITY },
    };

    pub(crate) fn add(self, p: Vec3, r: Real) -> Reach {
        // Plain comparisons: `Real::min` and `max` are calls in WebAssembly. A NaN is passed over by both.
        let min = |a: Real, b: Real| if b < a { b } else { a };
        let max = |a: Real, b: Real| if b > a { b } else { a };
        Reach {
            lo: Vec3::new(min(self.lo.x, p.x - r), min(self.lo.y, p.y - r), min(self.lo.z, p.z - r)),
            hi: Vec3::new(max(self.hi.x, p.x + r), max(self.hi.y, p.y + r), max(self.hi.z, p.z + r)),
        }
    }

    /// One bit for each side of the box a ball lies wholly past. Things with a bit in common lie past
    /// one side together, and so does the box round them: it cannot meet this one.
    fn past(&self, p: Vec3, r: Real) -> u8 {
        (p.x + r < self.lo.x) as u8
            | ((p.x - r > self.hi.x) as u8) << 1
            | ((p.y + r < self.lo.y) as u8) << 2
            | ((p.y - r > self.hi.y) as u8) << 3
            | ((p.z + r < self.lo.z) as u8) << 4
            | ((p.z - r > self.hi.z) as u8) << 5
    }

    fn join(self, o: &Reach) -> Reach {
        self.add(o.lo, 0.0).add(o.hi, 0.0)
    }

    fn meets(&self, o: &Reach) -> bool {
        self.lo.x <= o.hi.x
            && o.lo.x <= self.hi.x
            && self.lo.y <= o.hi.y
            && o.lo.y <= self.hi.y
            && self.lo.z <= o.hi.z
            && o.lo.z <= self.hi.z
    }
}

/// What the records of the current run changed. Empty between batches.
#[derive(Clone, Debug, Default)]
pub struct Changes {
    /// One box for each deleted node, with the beams that went with it.
    gone: Vec<Reach>,
    /// The terrain points whose height changed.
    heights: Vec<u32>,
}

impl World {
    /// Before `CMD_DELETE_NODE` takes node `i`: notes what its going may move.
    pub(crate) fn note_node_going(&mut self, i: u32) {
        if !self.park.ever {
            return;
        }
        let u = i as usize;
        let mut near = Reach::EMPTY.add(self.pos[u], self.radius[u] + WAKE_REACH);
        for k in 0..self.beam_count() as usize {
            let (a, b) = (self.beam_a[k], self.beam_b[k]);
            if self.beam_flags[k] & BEAM_ALIVE == 0 || a != i && b != i {
                continue;
            }
            let o = if a == i { b } else { a };
            near = near.add(self.pos[o as usize], self.radius[o as usize] + WAKE_REACH);
            self.park.pending.push((o, WAKE_COMMAND));
        }
        for j in 0..self.joint_nodes.len() {
            if self.joint_nodes_live(j) && self.joint_nodes[j].contains(&i) {
                self.park.pending.extend(self.joint_nodes[j].iter().filter(|&&o| o != i).map(|&o| (o, WAKE_COMMAND)));
            }
        }
        let body = self.node_body[u];
        if body != NO_BODY {
            for o in 0..self.node_body.len() {
                if o != u && self.node_body[o] == body {
                    self.park.pending.push((o as u32, WAKE_COMMAND));
                }
            }
        }
        self.changes.gone.push(near);
    }

    /// Before `CMD_TERRAIN_HEIGHTS` writes `new` from point `start`: notes the points that change.
    pub(crate) fn note_heights(&mut self, start: usize, new: &[Real]) {
        if let (true, Some(t)) = (self.park.ever, &self.terrain) {
            let was = &t.heights[start..start + new.len()];
            self.changes.heights.extend((0..new.len()).filter(|&k| was[k] != new[k]).map(|k| (start + k) as u32));
        }
    }

    /// Queues the wakes of everything noted since the last call (module docs).
    pub(crate) fn wake_near_changes(&mut self) {
        if self.changes.gone.is_empty() && self.changes.heights.is_empty() {
            return;
        }
        let Changes { gone, heights } = std::mem::take(&mut self.changes);
        if !self.shapes.is_empty() {
            self.park.wake_all = WAKE_COMMAND;
            return;
        }
        if !gone.is_empty() {
            self.wake_near_boxes(&gone, &[]);
        }
        if !heights.is_empty() {
            self.wake_over_heights(&heights);
        }
    }

    /// Calls `found` with each parked node, and each live beam with a parked end, and its box, but
    /// for those wholly past one side of `within`. Those with a node marked in `skip` are passed over.
    ///
    /// Most of a large world is past a side, so each node's sides are found once and a beam compares
    /// its ends'. Nothing is remembered between calls, so nothing can be out of date.
    fn each_parked(&self, within: &Reach, skip: &[bool], mut found: impl FnMut(u32, &Reach)) {
        let skipped = |i: u32| skip.get(i as usize) == Some(&true);
        let past: Vec<u8> = self.pos.iter().zip(&self.radius).map(|(&p, &r)| within.past(p, r)).collect();
        for i in 0..self.pos.len() as u32 {
            if past[i as usize] == 0 && self.node_parked(i) && !skipped(i) {
                found(i, &Reach::EMPTY.add(self.pos[i as usize], self.radius[i as usize]));
            }
        }
        // A long beam can rest on something with both ends far away.
        for k in 0..self.beam_count() {
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            if !self.beam_alive(k) || past[a as usize] & past[b as usize] != 0 || skipped(a) || skipped(b) || !(self.node_parked(a) || self.node_parked(b)) {
                continue;
            }
            let r = Reach::EMPTY.add(self.pos[a as usize], self.radius[a as usize]).add(self.pos[b as usize], self.radius[b as usize]);
            found(if self.node_parked(a) { a } else { b }, &r);
        }
    }

    fn wake_nodes(&mut self, mut near: Vec<u32>, why: u32) {
        near.sort_unstable();
        near.dedup();
        self.park.pending.extend(near.into_iter().map(|i| (i, why)));
    }

    /// Wakes the parked pieces that may have leaned on something in `boxes`, which already hold
    /// [`WAKE_REACH`]. Nodes marked in `skip` are the things that go.
    pub(crate) fn wake_near_boxes(&mut self, boxes: &[Reach], skip: &[bool]) {
        // Worked out from the parked positions, so it is found again.
        self.park.crossings = None;
        let all = boxes.iter().fold(Reach::EMPTY, |r, b| r.join(b));
        let mut near = Vec::new();
        self.each_parked(&all, skip, |i, r| {
            if all.meets(r) && boxes.iter().any(|b| b.meets(r)) {
                near.push(i);
            }
        });
        self.wake_nodes(near, WAKE_COMMAND);
    }

    /// Wakes the parked pieces over a cell with a corner in `points`.
    fn wake_over_heights(&mut self, points: &[u32]) {
        let Some(t) = &self.terrain else { return };
        let (nx, nz) = (t.nx as usize, t.nz as usize);
        let mut changed = vec![false; nx * nz];
        let (mut lo, mut hi) = ([usize::MAX; 2], [0; 2]);
        for &p in points {
            changed[p as usize] = true;
            for (k, v) in [p as usize % nx, p as usize / nx].into_iter().enumerate() {
                (lo[k], hi[k]) = (lo[k].min(v), hi[k].max(v));
            }
        }
        // The points of the cells from `a` to `b` along an axis, between the first and last changed
        // ones. Past its edge the ground goes on as it is there.
        let span = |a: Real, b: Real, from: Real, n: usize, k: usize| {
            let last = (n - 1) as Real;
            let first = ((a - from) / t.cell).floor().clamp(0.0, last) as usize;
            let end = ((b - from) / t.cell).ceil().clamp(0.0, last) as usize;
            first.max(lo[k])..(end + 1).min(hi[k] + 1)
        };
        // Most of a large world is nowhere near: a cell round the changed points, or past the edge they are on.
        let side = |from: Real, n: usize, k: usize| {
            let low = if lo[k] == 0 { Real::NEG_INFINITY } else { from + (lo[k] - 1) as Real * t.cell };
            (low, if hi[k] + 1 >= n { Real::INFINITY } else { from + (hi[k] + 1) as Real * t.cell })
        };
        let ((x0, x1), (z0, z1)) = (side(t.x0, nx, 0), side(t.z0, nz, 1));
        let within = Reach {
            lo: Vec3::new(x0, Real::NEG_INFINITY, z0),
            hi: Vec3::new(x1, Real::INFINITY, z1),
        };
        let over = |r: &Reach| {
            if r.hi.x < x0 || r.lo.x > x1 || r.hi.z < z0 || r.lo.z > z1 {
                return false;
            }
            let along = span(r.lo.x, r.hi.x, t.x0, nx, 0);
            span(r.lo.z, r.hi.z, t.z0, nz, 1).any(|j| along.clone().any(|i| changed[i + j * nx]))
        };
        let mut near = Vec::new();
        self.each_parked(&within, &[], |i, r| {
            if over(r) {
                near.push(i);
            }
        });
        // A wheel meets the ground at its rolling radius, not its hub's.
        for (w, spec) in self.wheel_spec.iter().enumerate() {
            for i in self.wheel_nodes[w] {
                if (i as usize) < self.pos.len() && self.node_parked(i) && over(&Reach::EMPTY.add(self.pos[i as usize], spec.radius)) {
                    near.push(i);
                }
            }
        }
        self.wake_nodes(near, WAKE_GROUND);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::park::NODE_PARKED;
    use crate::world::BeamSpec;

    /// Every parked thing whose box meets `within`, found the long way: one box for each thing.
    fn long_way(w: &World, within: &Reach, skip: &[bool]) -> Vec<u32> {
        let ball = |i: u32| Reach::EMPTY.add(w.pos[i as usize], w.radius[i as usize]);
        let nodes = (0..w.pos.len() as u32).filter(|&i| w.node_parked(i) && !skip[i as usize] && within.meets(&ball(i)));
        let beams = (0..w.beam_count()).filter_map(|k| {
            let (a, b) = (w.beam_a[k as usize], w.beam_b[k as usize]);
            let owner = if w.node_parked(a) { a } else { b };
            let ok = w.beam_alive(k) && !skip[a as usize] && !skip[b as usize] && w.node_parked(owner);
            (ok && within.meets(&ball(a).join(&ball(b)))).then_some(owner)
        });
        nodes.chain(beams).collect()
    }

    /// The short cut past far things finds the same ones, in the same order, as a box for each:
    /// with beams across the box, one end parked, things to skip, touching sides and open sides.
    #[test]
    fn far_things_are_passed_over_and_nothing_else() {
        let mut seed = 7u32;
        let mut pick = |n: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) % n
        };
        let mut met = 0;
        for _ in 0..200 {
            let mut w = World::new();
            for _ in 0..60 {
                // Whole numbers, so many things only just touch a side.
                let p = Vec3::new(pick(20) as Real, pick(20) as Real, pick(20) as Real);
                let r = pick(3) as Real;
                w.add_node(p, 1.0, r);
            }
            for i in 0..60 {
                if pick(3) != 0 {
                    w.node_flags[i] |= NODE_PARKED;
                }
            }
            for _ in 0..120 {
                let (a, b) = (pick(60), pick(60));
                if a != b {
                    w.add_beam(a, b, BeamSpec { rest: 1.0, compliance: 0.0, damping: 0.0, yield_strain: 1.0, break_strain: 2.0 });
                }
            }
            let skip: Vec<bool> = (0..60).map(|_| pick(8) == 0).collect();
            let c = Vec3::new(pick(20) as Real, pick(20) as Real, pick(20) as Real);
            let mut within = Reach::EMPTY.add(c, pick(5) as Real);
            if pick(2) == 0 {
                (within.lo.y, within.hi.y) = (Real::NEG_INFINITY, Real::INFINITY);
            }
            if pick(4) == 0 {
                within.hi.x = Real::INFINITY;
            }
            let mut short = Vec::new();
            w.each_parked(&within, &skip, |i, r| {
                if within.meets(r) {
                    short.push(i);
                }
            });
            assert_eq!(short, long_way(&w, &within, &skip));
            met += short.len();
        }
        assert!(met > 1000, "only {met} were near");
    }
}
