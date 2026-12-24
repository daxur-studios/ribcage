//! What a blast gives a rigid solid (plan 038, phase 38.8), by the law walls take it by
//! ([`crate::blast`]).
//!
//! Each face of a hull or a box is a one-sided wall: one that looks at the centre takes
//! `J = I · A · (−n · r̂)` along `−n` at its middle, the others nothing. So a solid is pushed away
//! and turned by where the push lands. A ball and a capsule take the same pressure over the half
//! that looks at the centre, summed exactly for a front as flat as the distance makes it: a ball
//! `I · 2/3 · π r²` away from the centre, a capsule that and `I · π/2 · r · L · s` square to its
//! axis, `L` between its ends' centres and `s` the sine of the angle between the axis and `r̂`.
//! Neither turns.
//!
//! The front meets a solid when it would meet its nearest lit face, and freezes the push and the
//! turn there; both are given over the positive phase, and act on the body the shape rides then.
//! The speed change is clipped as a node's is, by the body's mass. A static solid takes nothing,
//! nor does a packed craft's, nor a skin: the nodes, beams and surfaces it stands for take the blast.
//!
//! A parked body is judged whole, by the sum of its shapes' pushes over its mass and the rule a
//! parked node has (`World::front_wakes`); one of shapes alone is a loose piece, so the longer
//! nudge a world may set for those is its own. The row counts nodes only, but its total takes in
//! what solids were given.

use crate::blast::{scaled_arrival, scaled_impulse, share_by, Front, HOLD, WAKE_BLAST};
use crate::body::NO_BODY;
use crate::maths::PI;
use crate::pack::NODE_PACKED;
use crate::park::PARK_DRIFT;
use crate::real::{Real, Vec3};
use crate::solid::{SHAPE_CAPSULE, SHAPE_SPHERE};
use crate::world::{World, NODE_ALIVE, NODE_FROZEN};
use crate::STEP_SECONDS;

/// A part of a shape's push, waiting for its parked body to be judged.
struct Held {
    body: u32,
    shape: u32,
    push: Vec3,
    turn: Vec3,
    /// The size of its whole impulse.
    whole: Real,
}

impl World {
    /// Shape `k`'s impulse from a blast at `centre` now, the angular impulse about its own centre
    /// and the distance the front meets it at; `None` when nothing of it is lit within `reach`.
    fn blast_shape_impulse(&self, k: usize, centre: Vec3, w3: Real, reach: Real) -> Option<(Vec3, Vec3, Real)> {
        let s = &self.shapes[k];
        let (c, q) = self.shape_pose(k);
        let far = c - centre;
        let r = far.dot(far).sqrt();
        if !(r - s.reach <= reach) || r == 0.0 {
            return None;
        }
        let per_area = |r: Real| w3 * scaled_impulse(r / w3);
        if s.kind == SHAPE_SPHERE || s.kind == SHAPE_CAPSULE {
            if !(r <= reach) {
                return None;
            }
            let dir = far * (1.0 / r);
            let mut push = dir * (2.0 / 3.0 * PI * s.size.x * s.size.x);
            if s.kind == SHAPE_CAPSULE {
                let axis = q.rotate(Vec3::new(0.0, 1.0, 0.0));
                // Its length is the sine.
                let across = dir - axis * dir.dot(axis);
                push = push + across * (0.5 * PI * s.size.x * 2.0 * s.size.y);
            }
            return Some((push * per_area(r), Vec3::ZERO, r));
        }
        let (mut push, mut turn, mut near) = (Vec3::ZERO, Vec3::ZERO, Real::INFINITY);
        for f in 0..s.hull.normals.len() {
            let n = q.rotate(s.hull.normals[f]);
            let corners = &s.hull.corners[s.hull.start[f] as usize..s.hull.start[f + 1] as usize];
            let at = |i: usize| s.hull.points[corners[i] as usize];
            let (mut area, mut moment) = (0.0 as Real, Vec3::ZERO);
            for i in 1..corners.len() - 1 {
                let a = 0.5 * (at(i) - at(0)).cross(at(i + 1) - at(0)).length();
                area += a;
                moment = moment + (at(0) + at(i) + at(i + 1)) * (a / 3.0);
            }
            let arm = q.rotate(moment / area);
            let d = c + arm - centre;
            let r = d.dot(d).sqrt();
            if !(r <= reach) || r == 0.0 || !(n.dot(d) < 0.0) {
                continue;
            }
            let j = n * (per_area(r) * area * n.dot(d) / r);
            push = push + j;
            turn = turn + arm.cross(j);
            near = near.min(r);
        }
        if near < Real::INFINITY { Some((push, turn, near)) } else { None }
    }

    /// One step of front `f`'s solids, up to `t1` seconds after the blast. What each shape takes
    /// goes into [`crate::solid_contact::Solids::blast`]; `segs` gets the segments pushed and
    /// `wake` a node of each parked craft pushed.
    pub(crate) fn front_shapes(&mut self, f: &mut Front, w3: Real, t1: Real, segs: &mut Vec<u32>, wake: &mut Vec<u32>) {
        if self.shapes.is_empty() {
            return;
        }
        // Per body: a node riding it, and whether it is held still by packing.
        let slots = self.body_slot_count() as usize;
        let (mut rider, mut stuck) = (vec![u32::MAX; slots], vec![false; slots]);
        for i in 0..self.pos.len() {
            let b = self.node_body[i];
            if b != NO_BODY && self.node_flags[i] & NODE_ALIVE != 0 {
                rider[b as usize] = i as u32;
                stuck[b as usize] |= self.node_flags[i] & (NODE_PACKED | NODE_FROZEN) != 0;
            }
        }
        let old = core::mem::take(&mut f.shapes);
        let mut hits = Vec::with_capacity(old.len());
        let mut held: Vec<Held> = Vec::new();
        let mut c = 0;
        for k in 0..self.shapes.len() {
            let body = self.shape_body(k);
            let takes = body != NO_BODY && !stuck[body as usize] && self.shapes[k].mass > 0.0;
            let mut h = if c < old.len() && old[c].id as usize == k {
                c += 1;
                old[c - 1]
            } else {
                if !takes {
                    continue;
                }
                let Some((mut push, mut turn, r)) = self.blast_shape_impulse(k, f.centre, w3, f.reach) else { continue };
                let z = r / w3;
                if !(0.001 * w3 * scaled_arrival(z) < t1) {
                    continue;
                }
                let dv = push.length() / self.body_mass[body as usize];
                if dv > self.max_speed {
                    (push, turn) = (push * (self.max_speed / dv), turn * (self.max_speed / dv));
                    f.clipped += 1;
                }
                f.shape_gives.push((push, turn));
                Self::front_hit(k as u32, z, w3, f.shape_gives.len() - 1, 1)
            };
            if h.taken < 1.0 {
                let now = share_by(t1, h.arrive, h.duration);
                let share = now - h.taken;
                if share > 0.0 {
                    h.taken = now;
                    if takes {
                        let (push, turn) = f.shape_gives[h.first as usize];
                        let one = Held { body, shape: k as u32, push: push * share, turn: turn * share, whole: push.length() };
                        if self.shapes[k].parked {
                            held.push(one);
                        } else {
                            self.shape_push(f, &one, segs);
                        }
                    }
                }
            }
            hits.push(h);
        }
        f.shapes = hits;

        held.sort_by_key(|h| (h.body, h.shape));
        for one in held.chunk_by(|a, b| a.body == b.body) {
            let b = one[0].body as usize;
            let v = one.iter().map(|h| h.whole).sum::<Real>() / self.body_mass[b];
            let g = crate::planet::gravity_at(&self.planet, self.body_centre[b]).length();
            let alone = rider[b] == u32::MAX;
            let slide = if alone && self.park.loose_nudge > PARK_DRIFT { self.park.loose_nudge } else { PARK_DRIFT };
            if v * v < 2.0 * HOLD * g * slide && !one.iter().any(|h| self.shape_afloat(h.shape as usize)) {
                continue;
            }
            if alone {
                self.wake_solid(one[0].body);
            } else {
                wake.push(rider[b]);
            }
            for h in one {
                self.shape_push(f, h, segs);
            }
        }
    }

    fn shape_push(&mut self, f: &mut Front, h: &Held, segs: &mut Vec<u32>) {
        let n = self.shapes.len();
        self.solids.blast.resize(n, (Vec3::ZERO, Vec3::ZERO));
        let to = &mut self.solids.blast[h.shape as usize];
        *to = (to.0 + h.push * (1.0 / STEP_SECONDS), to.1 + h.turn * (1.0 / STEP_SECONDS));
        f.total = f.total + h.push;
        f.size += h.push.length();
        segs.push(self.shapes[h.shape as usize].segment);
    }

    /// Before the shapes of the segments `gone` names are taken out of the list: the live fronts
    /// forget them and number the rest as they will be.
    pub(crate) fn blast_forget_shapes(&mut self, gone: impl Fn(u32) -> bool) {
        if self.blast.fronts.iter().all(|f| f.shapes.is_empty()) {
            return;
        }
        let mut next = 0;
        let to: Vec<Option<u32>> = self
            .shapes
            .iter()
            .map(|s| {
                if gone(s.segment) {
                    return None;
                }
                next += 1;
                Some(next - 1)
            })
            .collect();
        for f in &mut self.blast.fronts {
            f.shapes.retain(|h| to[h.id as usize].is_some());
            for h in &mut f.shapes {
                h.id = to[h.id as usize].expect("kept above");
            }
        }
    }

    /// Wakes the parked craft a front's push on their solids moved, each named by a node.
    pub(crate) fn front_wake_riders(&mut self, wake: &[u32]) {
        self.park.pending.extend(wake.iter().map(|&i| (i, WAKE_BLAST)));
    }
}
