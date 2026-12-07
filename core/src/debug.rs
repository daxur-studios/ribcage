//! The debug view's core writer (plan 026, phase 26.1): what the physics sees, as one flat buffer
//! of tagged primitives the host draws (the Three.js adapter is `src/debug-view.ts`).
//!
//! The core writes only what the host cannot read for itself: collider radii, contacts, joint
//! frames and limits, sleep tier and island per group of nodes, the forces of the last step,
//! gravity and up, and the ground patch outline. Beams, stress, joint angles and positions the host
//! already reads.
//!
//! **Read-only.** [`write_debug`] takes the world by shared reference. The one thing it leaves
//! behind is [`World::debug_keep_forces`], which asks the next steps to keep a copy of each node's
//! force before it is cleared; that copy is in no hash and read by nothing in the step. So every
//! mask gives the same state hash, on any thread count and in WebAssembly.
//!
//! **Record layout** (stable, ABI 39): [`RECORD_F32`] `f32` per primitive.
//!
//! | slot | field |
//! |------|-------|
//! | 0 | kind: [`KIND_LINE`], [`KIND_SPHERE`], [`KIND_CIRCLE`], [`KIND_ARROW`] |
//! | 1 | category: the bit's index (`CAT_COLLIDERS` is bit 0, so 0) |
//! | 2..5 | point `a`: a line's or arrow's start, a sphere's or circle's centre |
//! | 5..8 | `b`: a line's or arrow's end; a circle's unit axis (a direction, not moved by the origin); zero for a sphere |
//! | 8 | radius: a sphere's, a circle's, or a capsule's about its line; else 0 |
//! | 9 | value: the scalar the colour reads (per category, below) |
//! | 10 | index: the world index the primitive belongs to (node, beam, wheel, joint, island root), for picking later |
//! | 11 | sub: which kind of thing within the category (below) |
//!
//! Points are `(p − origin)` taken in `f64` and only then rounded to `f32`, as `rc_write_render`.
//! Indices are written as `f32`, exact below 2²⁴.
//!
//! **Categories** (bit, then what is written; numbers never change, new ones are added):
//! - 0 colliders: every live node's sphere at its radius (sub 0; value 1 when collide-flagged for
//!   craft contact, else 0), each collide-flagged live beam as a capsule line (sub 1), each live
//!   wheel's circle (sub 2), each coarse shape (sub 3).
//! - 1 contacts: each movable or riding node within [`CONTACT_SKIN`] of the ground (sub 0; not the
//!   riders of a wheeled body), each beam midpoint the same (sub 1), each wheel's lowest point the
//!   same (sub 2): an arrow from the point on the ground along its normal, [`CONTACT_ARROW_M`]
//!   long, value the depth (positive is overlap). Each craft pair of the last search (sub 3): a
//!   line between the two nearest centre-line points, value the surface gap.
//! - 2 joints: each live joint's axis `a0 → a1` (line, sub = its kind: 0 hinge, 1 slider, 2 unit;
//!   value its angle or slide position), its two reference arms `a0 → ra` and `b0 → rb` (arrows,
//!   sub 10 and 11), a hinge's limits as arms at the min and max angles (arrows, sub 12 and 13,
//!   value the limit) when it has limits, and a slider's or unit's travel as a line from min to max
//!   along the axis (sub 14) when both ends are finite.
//! - 3 sleep: per island, a sphere round it (centre the mean of its movable nodes, radius to its
//!   farthest node's surface), value the tier: 0 awake, 1 rigid sleep (every node in a sleeping
//!   segment), 2 parked. Sub 0.
//! - 4 islands: per island the same sphere, value the island's ordinal (ascending root, as the
//!   step orders them), index its root. Sub 0.
//! - 5 forces: per node, the last step's applied force (commands and thrust; sub 0) and its
//!   environment force (air and water; sub 1) when at least [`FORCE_MIN_N`]; per island its weight
//!   at its centre of mass (sub 2). Arrows [`FORCE_M_PER_KN`] long per kN, capped at
//!   [`FORCE_ARROW_CAP_M`]; value the force in kN. Node forces appear from the step after the
//!   first call with this bit (the step must be asked to keep them).
//! - 6 gravity: per island at its centre of mass, the gravity arrow ([`GRAVITY_M_PER_MS2`] per
//!   m/s², sub 0, value |g|) and the up arrow ([`UP_ARROW_M`], sub 1).
//! - 7 ground patch: the deformable patch's outline as lines at its heights, every
//!   [`PATCH_OUTLINE_STRIDE`] vertices (sub 0 flat grid, sub 1 the planet's patch).
//! - 8 effects: the host's own (the effects rig's debug lines); the core writes nothing for it.

use crate::body::NO_BODY;
use crate::contact::CONTACT_SKIN;
use crate::island::{components, find_root};
use crate::park::NODE_PARKED;
use crate::planet::{gravity_at, up_at};
use crate::real::{Real, Vec3};
use crate::segment::NO_SEGMENT;
use crate::terrain::{Ground, GRID_CELL, GRID_N};
use crate::world::{World, NODE_ALIVE};

/// `f32` per primitive.
pub const RECORD_F32: usize = 12;

pub const KIND_LINE: u32 = 0;
pub const KIND_SPHERE: u32 = 1;
pub const KIND_CIRCLE: u32 = 2;
pub const KIND_ARROW: u32 = 3;

pub const CAT_COLLIDERS: u32 = 1 << 0;
pub const CAT_CONTACTS: u32 = 1 << 1;
pub const CAT_JOINTS: u32 = 1 << 2;
pub const CAT_SLEEP: u32 = 1 << 3;
pub const CAT_ISLANDS: u32 = 1 << 4;
pub const CAT_FORCES: u32 = 1 << 5;
pub const CAT_GRAVITY: u32 = 1 << 6;
pub const CAT_GROUND_PATCH: u32 = 1 << 7;
/// Host-side only: the core writes nothing for it.
pub const CAT_EFFECTS: u32 = 1 << 8;
/// Every category the core writes.
pub const CAT_CORE: u32 = 0xff;

/// Length of a contact's normal arrow, metres.
pub const CONTACT_ARROW_M: Real = 0.3;
/// Force arrows: metres of arrow per kilonewton.
///
/// **[decision]** 0.1 m/kN: a 1 t craft's weight (9.8 kN) is about a metre, a node's share of a
/// few kN a few centimetres; a 50 kN engine reaches the cap.
pub const FORCE_M_PER_KN: Real = 0.1;
/// Longest force arrow, metres, so a huge impulse stays readable (the value still says how big).
pub const FORCE_ARROW_CAP_M: Real = 5.0;
/// Smallest node force drawn, newtons.
pub const FORCE_MIN_N: Real = 1.0;
/// Gravity arrow: metres per m/s² (9.81 m/s² is about a metre).
pub const GRAVITY_M_PER_MS2: Real = 0.1;
/// Up arrow length, metres.
pub const UP_ARROW_M: Real = 1.0;
/// The ground patch outline takes every this many vertices along each edge.
pub const PATCH_OUTLINE_STRIDE: usize = 4;

struct Out<'a> {
    buf: &'a mut Vec<f32>,
    origin: Vec3,
}

impl Out<'_> {
    #[allow(clippy::too_many_arguments)]
    fn push(&mut self, kind: u32, cat: u32, a: Vec3, b: Vec3, b_is_point: bool, radius: Real, value: Real, index: u32, sub: u32) {
        let o = self.origin;
        let b = if b_is_point { b - o } else { b };
        let a = a - o;
        self.buf.extend_from_slice(&[
            kind as f32,
            cat as f32,
            a.x as f32,
            a.y as f32,
            a.z as f32,
            b.x as f32,
            b.y as f32,
            b.z as f32,
            radius as f32,
            value as f32,
            index as f32,
            sub as f32,
        ]);
    }

    #[allow(clippy::too_many_arguments)]
    fn line(&mut self, cat: u32, a: Vec3, b: Vec3, radius: Real, value: Real, index: u32, sub: u32) {
        self.push(KIND_LINE, cat, a, b, true, radius, value, index, sub);
    }

    fn arrow(&mut self, cat: u32, a: Vec3, b: Vec3, value: Real, index: u32, sub: u32) {
        self.push(KIND_ARROW, cat, a, b, true, 0.0, value, index, sub);
    }

    fn sphere(&mut self, cat: u32, c: Vec3, radius: Real, value: Real, index: u32, sub: u32) {
        self.push(KIND_SPHERE, cat, c, Vec3::ZERO, false, radius, value, index, sub);
    }
}

/// The bit index of a single-bit category.
fn bit(cat: u32) -> u32 {
    cat.trailing_zeros()
}

/// A movable node or a rider: what the island split and the contacts take.
fn movable(w: &World, i: usize) -> bool {
    w.node_flags[i] & NODE_ALIVE != 0 && (w.node_body[i] != NO_BODY || w.inv_mass[i] != 0.0)
}

/// One island as the debug view draws it.
struct Group {
    root: u32,
    sum: Vec3,
    count: u32,
    mass: Real,
    moment: Vec3,
    parked: bool,
    all_asleep: bool,
    reach: Real,
}

/// The islands as the next step would find them, in ascending root order, with their centre,
/// mass, centre of mass, sleep tier and reach.
#[allow(clippy::needless_range_loop)]
fn groups(w: &World) -> Vec<Group> {
    let n = w.node_count() as usize;
    let mut parent = components(w);
    let mut slot = vec![u32::MAX; n];
    let mut out: Vec<Group> = Vec::new();
    let mut body_seen = vec![false; w.body_slot_count() as usize];
    let mut of = vec![u32::MAX; n];
    for i in 0..n {
        if !movable(w, i) {
            continue;
        }
        let r = find_root(&mut parent, i as u32) as usize;
        if slot[r] == u32::MAX {
            slot[r] = out.len() as u32;
            out.push(Group { root: r as u32, sum: Vec3::ZERO, count: 0, mass: 0.0, moment: Vec3::ZERO, parked: false, all_asleep: true, reach: 0.0 });
        }
        let g = slot[r];
        of[i] = g;
        let grp = &mut out[g as usize];
        let p = w.pos[i];
        grp.sum = grp.sum + p;
        grp.count += 1;
        let b = w.node_body[i];
        if b != NO_BODY {
            if !body_seen[b as usize] {
                body_seen[b as usize] = true;
                let m = w.body_mass[b as usize];
                grp.mass += m;
                grp.moment = grp.moment + w.body_centre[b as usize] * m;
            }
        } else if w.inv_mass[i] != 0.0 {
            let m = 1.0 / w.inv_mass[i];
            grp.mass += m;
            grp.moment = grp.moment + p * m;
        }
        if w.node_flags[i] & NODE_PARKED != 0 {
            grp.parked = true;
        }
        let s = w.node_segment[i];
        let asleep = s != NO_SEGMENT && w.sleep.asleep.get(s as usize).copied().unwrap_or(0) == 1;
        if !asleep {
            grp.all_asleep = false;
        }
    }
    for i in 0..n {
        if of[i] == u32::MAX {
            continue;
        }
        let g = &mut out[of[i] as usize];
        let c = g.sum / g.count as Real;
        let d = (w.pos[i] - c).length() + w.radius[i];
        if d > g.reach {
            g.reach = d;
        }
    }
    out
}

impl Group {
    fn centre(&self) -> Vec3 {
        self.sum / self.count as Real
    }

    fn com(&self) -> Vec3 {
        if self.mass > 0.0 {
            self.moment / self.mass
        } else {
            self.centre()
        }
    }

    fn tier(&self) -> Real {
        if self.parked {
            2.0
        } else if self.all_asleep {
            1.0
        } else {
            0.0
        }
    }
}

/// An arrow for a force `f` (newtons) at `p`, [`FORCE_M_PER_KN`] long per kN, capped.
fn force_arrow(out: &mut Out, p: Vec3, f: Vec3, index: u32, sub: u32) {
    let mag = f.length();
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(mag >= FORCE_MIN_N) || !mag.is_finite() {
        return;
    }
    let kn = mag / 1000.0;
    let len = (kn * FORCE_M_PER_KN).min(FORCE_ARROW_CAP_M);
    out.arrow(bit(CAT_FORCES), p, p + f * (len / mag), kn, index, sub);
}

/// `v` turned by `angle` about the unit axis `u` (`v` perpendicular to `u`).
fn turn(v: Vec3, u: Vec3, angle: Real) -> Vec3 {
    let (s, c) = crate::maths::sin_cos(angle);
    v * c + u.cross(v) * s
}

/// Writes the primitives of every category in `mask` into `buf` (cleared first) relative to
/// `origin` and returns how many there are. Mask 0 writes nothing.
pub fn write_debug(w: &World, mask: u32, origin: Vec3, buf: &mut Vec<f32>) -> u32 {
    buf.clear();
    let mask = mask & CAT_CORE;
    if mask == 0 {
        return 0;
    }
    let mut out = Out { buf, origin };
    let n = w.node_count() as usize;
    if mask & CAT_COLLIDERS != 0 {
        let c = bit(CAT_COLLIDERS);
        for i in 0..n {
            if w.node_flags[i] & NODE_ALIVE != 0 && w.radius[i] > 0.0 {
                let craft = if w.collide.node_flag(i as u32) { 1.0 } else { 0.0 };
                out.sphere(c, w.pos[i], w.radius[i], craft, i as u32, 0);
            }
        }
        for k in 0..w.beam_count() {
            if w.beam_alive(k) && w.collide.beam_flag(k) {
                let (a, b) = (w.beam_a[k as usize] as usize, w.beam_b[k as usize] as usize);
                out.line(c, w.pos[a], w.pos[b], crate::collide::capsule_radius(w, k), 0.0, k, 1);
            }
        }
        for k in 0..w.wheel_count() as usize {
            if !w.wheel_live(k) {
                continue;
            }
            let [a, b] = w.wheel_nodes[k];
            let (pa, pb) = (w.pos[a as usize], w.pos[b as usize]);
            let axle = pb - pa;
            let al = axle.length();
            if al > 0.0 {
                out.push(KIND_CIRCLE, c, (pa + pb) * 0.5, axle / al, false, w.wheel_spec[k].radius, 0.0, k as u32, 2);
            }
        }
        for s in 0..w.collide.shape_a.len() {
            let (a, b) = (w.collide.shape_a[s] as usize, w.collide.shape_b[s] as usize);
            if a < n && b < n {
                out.line(c, w.pos[a], w.pos[b], w.collide.shape_radius[s], 0.0, s as u32, 3);
            }
        }
    }
    if mask & CAT_CONTACTS != 0 {
        let c = bit(CAT_CONTACTS);
        if let Some(ground) = w.ground() {
            write_ground_contacts(w, &ground, &mut out);
        }
        for pair in &w.collide.pairs {
            out.line(c, pair.pa, pair.pb, 0.0, pair.gap, pair.a, 3);
        }
    }
    if mask & CAT_JOINTS != 0 {
        write_joints(w, &mut out);
    }
    if mask & (CAT_SLEEP | CAT_ISLANDS | CAT_FORCES | CAT_GRAVITY) != 0 {
        let gs = groups(w);
        for (k, g) in gs.iter().enumerate() {
            if mask & CAT_SLEEP != 0 {
                out.sphere(bit(CAT_SLEEP), g.centre(), g.reach, g.tier(), g.root, 0);
            }
            if mask & CAT_ISLANDS != 0 {
                out.sphere(bit(CAT_ISLANDS), g.centre(), g.reach, k as Real, g.root, 0);
            }
        }
        if mask & CAT_FORCES != 0 {
            if w.debug_force.len() == n && w.debug_env_force.len() == n {
                for i in 0..n {
                    if w.node_flags[i] & NODE_ALIVE == 0 {
                        continue;
                    }
                    let env = w.debug_env_force[i];
                    force_arrow(&mut out, w.pos[i], w.debug_force[i] - env, i as u32, 0);
                    force_arrow(&mut out, w.pos[i], env, i as u32, 1);
                }
            }
            for g in &gs {
                let com = g.com();
                force_arrow(&mut out, com, gravity_at(&w.planet, com) * g.mass, g.root, 2);
            }
        }
        if mask & CAT_GRAVITY != 0 {
            let c = bit(CAT_GRAVITY);
            for g in &gs {
                let com = g.com();
                let gv = gravity_at(&w.planet, com);
                out.arrow(c, com, com + gv * GRAVITY_M_PER_MS2, gv.length(), g.root, 0);
                out.arrow(c, com, com + up_at(&w.planet, com) * UP_ARROW_M, 0.0, g.root, 1);
            }
        }
    }
    if mask & CAT_GROUND_PATCH != 0 {
        write_patch(w, &mut out);
    }
    (out.buf.len() / RECORD_F32) as u32
}

fn write_ground_contacts(w: &World, ground: &Ground, out: &mut Out) {
    let c = bit(CAT_CONTACTS);
    let n = w.node_count() as usize;
    // Bodies that carry a wheel meet the ground as the wheel's circle (as the contacts do).
    let mut wheeled = vec![false; w.body_slot_count() as usize];
    for k in 0..w.wheel_count() as usize {
        if !w.wheel_live(k) {
            continue;
        }
        let [a, b] = w.wheel_nodes[k];
        let ba = w.node_body[a as usize];
        if ba != NO_BODY && ba == w.node_body[b as usize] {
            wheeled[ba as usize] = true;
        }
    }
    let on_wheel = |i: usize| {
        let b = w.node_body[i];
        b != NO_BODY && wheeled[b as usize]
    };
    let touch = |p: Vec3, radius: Real, index: u32, sub: u32, out: &mut Out| {
        let plane = ground.plane_at(p);
        let dist = plane.distance(p);
        let gap = dist - radius;
        if gap < CONTACT_SKIN {
            let foot = p - plane.normal * dist;
            out.arrow(c, foot, foot + plane.normal * CONTACT_ARROW_M, -gap, index, sub);
        }
    };
    for i in 0..n {
        if movable(w, i) && !on_wheel(i) {
            touch(w.pos[i], w.radius[i], i as u32, 0, out);
        }
    }
    for k in 0..w.beam_count() {
        if !w.beam_alive(k) {
            continue;
        }
        let (a, b) = (w.beam_a[k as usize] as usize, w.beam_b[k as usize] as usize);
        if !(movable(w, a) || movable(w, b)) || (on_wheel(a) && on_wheel(b)) {
            continue;
        }
        let inside = w.node_body[a] != NO_BODY && w.node_body[a] == w.node_body[b];
        if inside && w.planet.is_none() {
            continue;
        }
        let r = w.radius[a].min(w.radius[b]);
        touch((w.pos[a] + w.pos[b]) * 0.5, r, k, 1, out);
    }
    for k in 0..w.wheel_count() as usize {
        if !w.wheel_live(k) {
            continue;
        }
        let [a, b] = w.wheel_nodes[k];
        let (pa, pb) = (w.pos[a as usize], w.pos[b as usize]);
        let first = ground.plane_at((pa + pb) * 0.5);
        if let Some((_, p, _, _)) = crate::wheel::wheel_frame(pa, pb, w.wheel_spec[k].radius, first.normal) {
            touch(p, 0.0, k as u32, 2, out);
        }
    }
}

fn write_joints(w: &World, out: &mut Out) {
    use crate::joint::{JOINT_HINGE, JOINT_UNIT};
    let c = bit(CAT_JOINTS);
    for j in 0..w.joint_count() as usize {
        if !w.joint_nodes_live(j) || w.joint_dead[j] {
            continue;
        }
        let [a0, a1, ra, b0, _b1, rb] = w.joint_nodes[j].map(|i| w.pos[i as usize]);
        let kind = w.joint_kind[j];
        out.line(c, a0, a1, 0.0, w.joint_angle[j], j as u32, kind);
        out.arrow(c, a0, ra, 0.0, j as u32, 10);
        out.arrow(c, b0, rb, 0.0, j as u32, 11);
        let axis = a1 - a0;
        let al = axis.length();
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(al > 0.0) {
            continue;
        }
        let u = axis / al;
        if kind == JOINT_HINGE {
            let (lo, hi) = (w.joint_min[j], w.joint_max[j]);
            let free = lo <= -crate::maths::PI && hi >= crate::maths::PI;
            let arm = ra - a0;
            let arm = arm - u * arm.dot(u);
            let len = arm.length();
            if !free && len > 0.0 {
                let zero = w.joint_zero[j];
                for (lim, sub) in [(lo, 12), (hi, 13)] {
                    let d = turn(arm, u, lim + zero);
                    out.arrow(c, a0, a0 + d, lim, j as u32, sub);
                }
            }
        } else {
            let (lo, hi) = if kind == JOINT_UNIT { (w.joint_slide_min[j], w.joint_slide_max[j]) } else { (w.joint_min[j], w.joint_max[j]) };
            if lo.is_finite() && hi.is_finite() {
                let x0 = w.joint_slide_zero[j];
                out.line(c, a0 + u * (x0 + lo), a0 + u * (x0 + hi), 0.0, w.joint_angle[j], j as u32, 14);
            }
        }
    }
}

fn write_patch(w: &World, out: &mut Out) {
    let c = bit(CAT_GROUND_PATCH);
    let ring = |m: usize| -> Vec<(usize, usize)> {
        let mut pts = Vec::new();
        let last = m - 1;
        let mut k = 0;
        while k < last {
            pts.push((k, 0));
            k += PATCH_OUTLINE_STRIDE;
        }
        k = 0;
        while k < last {
            pts.push((last, k));
            k += PATCH_OUTLINE_STRIDE;
        }
        k = last;
        while k > 0 {
            pts.push((k, last));
            k = k.saturating_sub(PATCH_OUTLINE_STRIDE);
        }
        k = last;
        while k > 0 {
            pts.push((0, k));
            k = k.saturating_sub(PATCH_OUTLINE_STRIDE);
        }
        pts
    };
    if let Some(t) = &w.terrain {
        if let Some(g) = &t.grid {
            let at = |(i, j): (usize, usize)| Vec3::new(g.x0 + i as Real * GRID_CELL, g.heights[i + j * GRID_N], g.z0 + j as Real * GRID_CELL);
            let pts = ring(GRID_N);
            for k in 0..pts.len() {
                out.line(c, at(pts[k]), at(pts[(k + 1) % pts.len()]), 0.0, 0.0, 0, 0);
            }
        }
        return;
    }
    if let (Some(planet), Some(pg)) = (&w.planet, &w.planet_ground) {
        if let Some(patch) = &pg.patch {
            use crate::planet_ground::{face_w, PATCH_N};
            let at = |(i, j): (usize, usize)| {
                let wv = face_w(patch.face as usize, patch.u0 + i as Real * patch.du, patch.v0 + j as Real * patch.du);
                planet.centre + wv * ((planet.radius + patch.heights[i + j * PATCH_N]) / wv.length())
            };
            let pts = ring(PATCH_N);
            for k in 0..pts.len() {
                out.line(c, at(pts[k]), at(pts[(k + 1) % pts.len()]), 0.0, 0.0, 0, 1);
            }
        }
    }
}
