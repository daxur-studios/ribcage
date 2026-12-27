//! What solids touch, and the solve that holds it (plan 031, phases 31.2 and 31.3).
//!
//! Once a step, after the craft search and before the islands, [`World::solid_pass`] lists every
//! place a shape touches, or will touch this step: a surface node or beam of a craft (the ones its
//! collision flags name, as between craft), the ground, or another shape. Each is a
//! [`SolidContact`]: a point on either side, one normal for the step and the distance the two
//! points keep along it. A side that never moves (a static solid, the ground) is the world itself.
//!
//! The solve ([`solve`]) goes over an island's list a few times each substep, up the pile and back
//! down, and keeps each contact's push and friction as running sums. A later pass can so take back
//! part of an earlier push. The sums start from what the contact last gave, in the substep before
//! or at the end of the last step, so a resting pile starts solved and stands still. That memory is
//! state: it is saved and hashed. Overlap from before the
//! substep drains apart from that, by moving the poses alone, so it adds no speed.
//!
//! Resting solids park with the craft (`crate::park`). A solid has no node to carry the parked
//! flag, so its shapes do.

use crate::body::NO_BODY;
use crate::contact::CONTACT_SKIN;
use crate::island::{Island, NO_NODE};
use crate::maths::{Quat, Sym3, PI};
use crate::real::{Real, Vec3};
use crate::segment::NO_SEGMENT;
use crate::solid::{Hull, SHAPE_CAPSULE, SHAPE_SPHERE};
use crate::solver::{Endpoint, Mass, Pose, Soil, RECOVERY_SPEED};
use crate::terrain::MIN_FOOTPRINT_RADIUS;
use crate::touch::{touch, volume_under, Faces, Geo, Touch};
use crate::world::{World, NODE_ALIVE};
use crate::STEP_SECONDS;

/// In [`Side::n1`]: the side is the point `at` in the frame of body `n0`.
pub const ON_BODY: u32 = u32::MAX - 1;
/// In [`SolidContact::soil`]: not on the ground.
pub const NO_SOIL: u32 = u32::MAX;
/// Most passes over an island's contacts in one substep. They end early after one that moved no
/// contact by more than [`SETTLED`] metres, which is most of them for a pile at rest. With half as
/// many a pile of 200 boxes costs half as much awake, but keeps stirring and does not all park.
const PASSES: usize = 24;
const SETTLED: Real = 1e-8;
/// The share of old overlap drained in one substep, at most [`RECOVERY_SPEED`]; and the overlap
/// left alone, m. A tall stack rocks by hundredths of a millimetre while it settles; draining those
/// lifts it again and again, and the rocking grew until it fell.
const DRAIN: Real = 0.2;
const REST_OVERLAP: Real = 5e-4;
/// Drag of the water on a solid: the pressure term's coefficient, and the rate, 1/s, at which the
/// water it drags along slows it however slow it is (so a floating crate stops bobbing).
const WATER_DRAG: Real = 1.0;
const WATER_SLOWS: Real = 0.5;

/// One side of a contact. A node (`n1` is [`NO_NODE`]), the point `at.x` of the way along the beam
/// between two nodes, a point of a body ([`ON_BODY`]), or the world (`n0` is [`NO_NODE`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Side {
    pub n0: u32,
    pub n1: u32,
    pub at: Vec3,
}

impl Side {
    const WORLD: Side = Side { n0: NO_NODE, n1: NO_NODE, at: Vec3::ZERO };

    /// The nodes it is on.
    pub fn nodes(&self) -> [u32; 2] {
        if self.n1 == ON_BODY { [NO_NODE; 2] } else { [self.n0, self.n1] }
    }

    fn end(&self, m: &Mass) -> Endpoint {
        match (self.n0, self.n1) {
            (NO_NODE, _) => Endpoint::Fixed,
            (n, NO_NODE) => m.end(n),
            (b, ON_BODY) => Endpoint::Riding(b, self.at),
            (a, b) => match (m.end(a), m.end(b)) {
                (Endpoint::Riding(x, p), Endpoint::Riding(y, q)) if x == y => Endpoint::Riding(x, p + (q - p) * self.at.x),
                _ => Endpoint::Point(a, b, self.at.x),
            },
        }
    }
}

/// `high` is held at least `off` from `low` along `normal`; the world's place counts as zero, so
/// against it `off` holds the plane too. Node and body numbers are the world's until packed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SolidContact {
    pub high: Side,
    pub low: Side,
    pub normal: Vec3,
    pub off: Real,
    /// The ground's material, or [`NO_SOIL`].
    pub soil: u32,
    pub mu: Real,
    /// Which shape, what it touches (a kind and a number) and nothing about where.
    pub key: [u32; 3],
    /// The push along the normal and the friction it last gave, N.
    pub push: Real,
    pub rub: Vec3,
}

impl SolidContact {
    /// Its place on a body it is on: how it is known again a step later.
    fn mark(&self) -> Vec3 {
        if self.high.n1 == ON_BODY { self.high.at } else { self.low.at }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Solids {
    /// Found anew each step, in ascending [`SolidContact::key`] order but for the ground's, which
    /// come last. Only what a contact last gave is read from the step before.
    pub contacts: Vec<SolidContact>,
    /// Per shape: the outside force on it this step (a moving frame's), at its centre.
    pub(crate) force: Vec<Vec3>,
    /// Per shape: the force at its centre and the torque a blast gives it this step, or empty
    /// ([`crate::blast_solid`]).
    pub(crate) blast: Vec<(Vec3, Vec3)>,
}

/// A shape's geometry in the world, for one step.
struct Posed {
    points: Vec<Vec3>,
    normals: Vec<Vec3>,
    planes: Vec<Real>,
    cross: Vec<Vec3>,
}

impl Posed {
    fn of(w: &World, k: usize) -> Posed {
        let s = &w.shapes[k];
        let (c, q) = w.shape_pose(k);
        let points = match s.kind {
            SHAPE_SPHERE => vec![c],
            SHAPE_CAPSULE => {
                let up = q.rotate(Vec3::new(0.0, s.size.y, 0.0));
                vec![c - up, c + up]
            }
            _ => s.hull.points.iter().map(|&p| c + q.rotate(p)).collect(),
        };
        let normals: Vec<Vec3> = s.hull.normals.iter().map(|&n| q.rotate(n)).collect();
        let planes = normals.iter().zip(&s.hull.planes).map(|(n, d)| n.dot(c) + d).collect();
        let cross = s.hull.edges.chunks_exact(4).map(|e| normals[e[2] as usize].cross(normals[e[3] as usize])).collect();
        Posed { points, normals, planes, cross }
    }

    fn geo<'a>(&'a self, hull: &'a Hull, radius: Real) -> Geo<'a> {
        let faces = (!self.normals.is_empty()).then_some(Faces { hull, normals: &self.normals, planes: &self.planes, cross: &self.cross });
        Geo { points: &self.points, radius, faces }
    }
}

/// How a shape moves this step and the box it stays in.
struct Item {
    body: u32,
    vessel: u32,
    centre: Vec3,
    /// Its movement over the step, and how far its turning can carry its surface.
    motion: Vec3,
    swing: Real,
    lo: Vec3,
    hi: Vec3,
}

fn apart(lo: Vec3, hi: Vec3, lo2: Vec3, hi2: Vec3) -> bool {
    lo.x > hi2.x || lo2.x > hi.x || lo.y > hi2.y || lo2.y > hi.y || lo.z > hi2.z || lo2.z > hi.z
}

fn grow(lo: &mut Vec3, hi: &mut Vec3, p: Vec3) {
    *lo = Vec3::new(lo.x.min(p.x), lo.y.min(p.y), lo.z.min(p.z));
    *hi = Vec3::new(hi.x.max(p.x), hi.y.max(p.y), hi.z.max(p.z));
}

/// What a shape may touch.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Other {
    Shape(u32),
    Node(u32),
    Beam(u32),
}

const NO_VESSEL: u32 = u32::MAX;
/// The ground in [`SolidContact::key`].
const GROUND: u32 = 3;

/// Gives each contact what the nearest one between the same two things last gave.
fn remember(before: &[SolidContact], now: &mut [SolidContact]) {
    if before.is_empty() {
        return;
    }
    let mut order: Vec<u32> = (0..before.len() as u32).collect();
    order.sort_by_key(|&k| (before[k as usize].key, k));
    let mut taken = vec![false; before.len()];
    for c in now {
        let from = order.partition_point(|&k| before[k as usize].key < c.key);
        let mut best: Option<(Real, usize)> = None;
        for &k in order[from..].iter().take_while(|&&k| before[k as usize].key == c.key) {
            let k = k as usize;
            let far = (before[k].mark() - c.mark()).length_squared();
            if !taken[k] && best.is_none_or(|b| far < b.0) {
                best = Some((far, k));
            }
        }
        if let Some((_, k)) = best {
            taken[k] = true;
            (c.push, c.rub) = (before[k].push, before[k].rub);
        }
    }
}

impl World {
    /// Radius around shape `k`'s core.
    fn shape_radius(&self, k: usize) -> Real {
        let s = &self.shapes[k];
        if s.kind == SHAPE_SPHERE || s.kind == SHAPE_CAPSULE { s.size.x } else { 0.0 }
    }

    fn solid_items(&self) -> Vec<Item> {
        // The vessel a shape is part of, through a node of its segment.
        let mut vessel = vec![NO_VESSEL; self.shapes.len()];
        if self.collide.ever {
            let mut of = vec![NO_VESSEL; self.seg_parent.len()];
            for i in 0..self.pos.len() {
                let s = self.node_segment[i];
                if s != NO_SEGMENT && self.node_flags[i] & NODE_ALIVE != 0 {
                    of[s as usize] = self.node_vessel(i as u32);
                }
            }
            for (v, s) in vessel.iter_mut().zip(&self.shapes) {
                *v = of[s.segment as usize];
            }
        }
        (0..self.shapes.len())
            .map(|k| {
                let s = &self.shapes[k];
                let body = self.shape_body(k);
                let (centre, q) = self.shape_pose(k);
                let (v, spin) = if body == NO_BODY { (Vec3::ZERO, Vec3::ZERO) } else { self.shape_motion(k) };
                let motion = v * STEP_SECONDS;
                let r = self.shape_radius(k);
                let (mut lo, mut hi) = (centre, centre);
                match s.kind {
                    SHAPE_SPHERE => {}
                    SHAPE_CAPSULE => {
                        let up = q.rotate(Vec3::new(0.0, s.size.y, 0.0));
                        grow(&mut lo, &mut hi, centre + up);
                        grow(&mut lo, &mut hi, centre - up);
                    }
                    _ => {
                        for &p in &s.hull.points {
                            grow(&mut lo, &mut hi, centre + q.rotate(p));
                        }
                    }
                }
                // Turning about its own centre; its centre's own path is in `motion`.
                let swing = spin.length() * STEP_SECONDS * ((hi - lo).length() * 0.5);
                let pad = r + CONTACT_SKIN + swing;
                let pad = Vec3::new(pad, pad, pad);
                (lo, hi) = (lo - pad, hi + pad);
                let (l, h) = (lo, hi);
                grow(&mut lo, &mut hi, l + motion);
                grow(&mut lo, &mut hi, h + motion);
                Item { body, vessel: vessel[k], centre, motion, swing, lo, hi }
            })
            .collect()
    }

    /// Every pair whose boxes meet, ascending, but for those that cannot move against each other.
    fn solid_pairs(&self, items: &[Item]) -> Vec<(u32, Other)> {
        let mut out = Vec::new();
        let mut order: Vec<u32> = (0..items.len() as u32).collect();
        order.sort_by(|&a, &b| items[a as usize].lo.x.total_cmp(&items[b as usize].lo.x).then(a.cmp(&b)));
        let widest = items.iter().fold(0.0 as Real, |m, i| m.max(i.hi.x - i.lo.x));
        for (n, &a) in order.iter().enumerate() {
            let x = &items[a as usize];
            for &b in &order[n + 1..] {
                let y = &items[b as usize];
                if y.lo.x > x.hi.x {
                    break;
                }
                let same = x.body == y.body || (x.vessel != NO_VESSEL && x.vessel == y.vessel);
                if !same && !apart(x.lo, x.hi, y.lo, y.hi) {
                    out.push((a.min(b), Other::Shape(a.max(b))));
                }
            }
        }
        if self.collide.ever {
            let near = |lo: Vec3, hi: Vec3, out: &mut Vec<u32>| {
                out.clear();
                let from = order.partition_point(|&k| items[k as usize].lo.x < lo.x - widest);
                for &k in order[from..].iter().take_while(|&&k| items[k as usize].lo.x <= hi.x) {
                    if !apart(lo, hi, items[k as usize].lo, items[k as usize].hi) {
                        out.push(k);
                    }
                }
            };
            // First whole craft, then the surface of those near a shape.
            let vessels = self.vessel_ids() as usize;
            let empty = (Vec3::new(1.0, 1.0, 1.0) * Real::INFINITY, Vec3::new(1.0, 1.0, 1.0) * Real::NEG_INFINITY);
            let mut boxes = vec![empty; vessels];
            let node_box = |i: usize| {
                let r = self.radius[i] + CONTACT_SKIN;
                let r = Vec3::new(r, r, r);
                let (p, q) = (self.pos[i], self.pos[i] + self.vel[i] * STEP_SECONDS);
                let (mut lo, mut hi) = (p, p);
                grow(&mut lo, &mut hi, q);
                (lo - r, hi + r)
            };
            for i in 0..self.pos.len() {
                let v = self.node_vessel(i as u32) as usize;
                if self.node_flags[i] & NODE_ALIVE != 0 && v < vessels {
                    let (lo, hi) = node_box(i);
                    let (l, h) = &mut boxes[v];
                    grow(l, h, lo);
                    grow(l, h, hi);
                }
            }
            let skinned = self.skinned_nodes();
            let bare = |i: u32| skinned.get(i as usize) != Some(&true);
            let mut found = Vec::new();
            let close: Vec<bool> = boxes
                .iter()
                .map(|&(lo, hi)| {
                    near(lo, hi, &mut found);
                    !found.is_empty()
                })
                .collect();
            let may = |i: u32| self.node_alive(i) && close.get(self.node_vessel(i) as usize) == Some(&true);
            let mut add = |lo: Vec3, hi: Vec3, i: u32, other: Other, fixed: bool| {
                near(lo, hi, &mut found);
                for &k in &found {
                    let x = &items[k as usize];
                    if x.vessel != self.node_vessel(i) && !(fixed && x.body == NO_BODY) {
                        out.push((k, other));
                    }
                }
            };
            for i in 0..self.node_count() {
                if self.collide.node_flag(i) && may(i) && bare(i) {
                    let (lo, hi) = node_box(i as usize);
                    add(lo, hi, i, Other::Node(i), self.node_pinned(i));
                }
            }
            for k in 0..self.beam_count() {
                let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
                if self.collide.beam_flag(k) && self.beam_alive(k) && may(a) && self.node_alive(b) && (bare(a) || bare(b)) {
                    let ((mut lo, mut hi), (l, h)) = (node_box(a as usize), node_box(b as usize));
                    grow(&mut lo, &mut hi, l);
                    grow(&mut lo, &mut hi, h);
                    add(lo, hi, a, Other::Beam(k), self.node_pinned(a) && self.node_pinned(b));
                }
            }
        }
        out.sort_unstable();
        out
    }

    /// The step's contacts of every solid (module docs), after waking what they reach.
    pub(crate) fn solid_pass(&mut self, step: u64) {
        let before = std::mem::take(&mut self.solids.contacts);
        if self.shapes.is_empty() {
            return;
        }
        let items = self.solid_items();
        let pairs = self.solid_pairs(&items);
        let mut posed: Vec<Option<Posed>> = Vec::new();
        posed.resize_with(self.shapes.len(), || None);
        for &(k, other) in &pairs {
            for k in [Some(k), if let Other::Shape(j) = other { Some(j) } else { None }].into_iter().flatten() {
                if posed[k as usize].is_none() {
                    posed[k as usize] = Some(Posed::of(self, k as usize));
                }
            }
        }
        // A pair at rest is looked at only once something wakes one side of it.
        let mut found: Vec<Option<(Touch, Real)>> = vec![None; pairs.len()];
        let mut looked = vec![false; pairs.len()];
        let mut groups: Option<Vec<u32>> = None;
        loop {
            let mut woke = false;
            for (p, &(k, other)) in pairs.iter().enumerate() {
                if looked[p] {
                    continue;
                }
                let rests = |b: u32, k: usize| b == NO_BODY || self.shapes[k].parked;
                let one = rests(items[k as usize].body, k as usize);
                let ends = match other {
                    Other::Shape(_) => [NO_NODE; 2],
                    Other::Node(i) => [i, NO_NODE],
                    Other::Beam(b) => [self.beam_a[b as usize], self.beam_b[b as usize]],
                };
                let two = match other {
                    Other::Shape(j) => rests(items[j as usize].body, j as usize),
                    _ => ends.iter().all(|&i| i == NO_NODE || self.node_parked(i) || self.node_pinned(i)),
                };
                if one && two {
                    continue;
                }
                looked[p] = true;
                found[p] = self.solid_touch(&items, &posed, k, other);
                if found[p].is_none() {
                    continue;
                }
                if one && items[k as usize].body != NO_BODY {
                    self.wake_solid(items[k as usize].body);
                    woke = true;
                }
                if let (Other::Shape(j), true) = (other, two) {
                    if items[j as usize].body != NO_BODY {
                        self.wake_solid(items[j as usize].body);
                        woke = true;
                    }
                }
                for i in ends {
                    if i != NO_NODE && self.node_parked(i) {
                        let groups = groups.get_or_insert_with(|| self.park_groups());
                        self.wake_group(groups, i, step);
                        woke = true;
                    }
                }
            }
            // A craft that woke wakes the craft it touches, and that one what it stands on: the
            // islands' own touch rule comes too late for this step's contacts.
            if self.park.ever {
                for p in 0..self.collide.pairs.len() {
                    let pair = self.collide.pairs[p];
                    let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
                    let parked = ns.into_iter().find(|&i| i != NO_NODE && self.node_parked(i));
                    let awake = ns.into_iter().any(|i| i != NO_NODE && !self.node_parked(i) && !self.node_pinned(i));
                    if let (Some(i), true) = (parked, awake) {
                        let groups = groups.get_or_insert_with(|| self.park_groups());
                        self.wake_group(groups, i, step);
                        woke = true;
                    }
                }
            }
            if !woke {
                break;
            }
        }
        // A craft asleep in one piece wakes when something hits it, or it hits something.
        let (mut hits, mut speeds) = (Vec::new(), Vec::new());
        for (&(k, other), found) in pairs.iter().zip(&found) {
            let Some((_, closing)) = found else { continue };
            if *closing > crate::sleep::CONTACT_WAKE_SPEED {
                let mut hit = |s: u32| {
                    hits.push((s as usize, *closing > crate::sleep::CRASH_WAKE_SPEED));
                    speeds.push((s, *closing));
                };
                hit(self.shapes[k as usize].segment);
                match other {
                    Other::Shape(j) => hit(self.shapes[j as usize].segment),
                    Other::Node(i) => hit(self.node_segment[i as usize]),
                    Other::Beam(b) => {
                        hit(self.node_segment[self.beam_a[b as usize] as usize]);
                        hit(self.node_segment[self.beam_b[b as usize] as usize]);
                    }
                }
            }
        }
        self.sleep_wake_hits(&hits, step);
        self.whole_hits(&speeds, step);
        // Bodies may have changed hands just now, so the sides are made last.
        let mu = self.collide.contact_settings().0;
        let mut contacts = Vec::new();
        for (&(k, other), found) in pairs.iter().zip(&found) {
            let Some((t, _)) = found else { continue };
            let k = k as usize;
            for &(p, q) in &t.points[..t.count] {
                // `p` on the other thing, `q` on shape `k`; the normal points at `p`.
                let mut off = self.shape_radius(k);
                let low = self.shape_side(k, q, t.normal, &mut off, 1.0);
                let high = match other {
                    Other::Shape(j) => {
                        off += self.shape_radius(j as usize);
                        self.shape_side(j as usize, p, t.normal, &mut off, -1.0)
                    }
                    Other::Node(i) => {
                        off += self.radius[i as usize];
                        Side { n0: i, n1: NO_NODE, at: Vec3::ZERO }
                    }
                    Other::Beam(b) => {
                        let (a, c) = (self.beam_a[b as usize], self.beam_b[b as usize]);
                        let u = crate::collide::closest_on_segment(p, self.pos[a as usize], self.pos[c as usize]);
                        // At its ends the beam's nodes touch for themselves.
                        if (u < 0.02 && self.collide.node_flag(a)) || (u > 0.98 && self.collide.node_flag(c)) {
                            continue;
                        }
                        off += crate::collide::capsule_radius(self, b);
                        Side { n0: a, n1: c, at: Vec3::new(u, 0.0, 0.0) }
                    }
                };
                let key = match other {
                    Other::Shape(j) => [k as u32, 0, j],
                    Other::Node(i) => [k as u32, 1, i],
                    Other::Beam(b) => [k as u32, 2, b],
                };
                contacts.push(SolidContact { high, low, normal: t.normal, off, soil: NO_SOIL, mu, key, push: 0.0, rub: Vec3::ZERO });
            }
        }
        self.solid_ground(&items, &mut contacts);
        remember(&before, &mut contacts);
        self.solids.contacts = contacts;
    }

    /// Point `p` of shape `k` as a contact side. On a static one `off` takes the point's place
    /// along the normal instead, `sign` positive for the low side.
    fn shape_side(&self, k: usize, p: Vec3, normal: Vec3, off: &mut Real, sign: Real) -> Side {
        match self.shape_body(k) {
            NO_BODY => {
                *off += sign * normal.dot(p);
                Side::WORLD
            }
            b => {
                let u = b as usize;
                Side { n0: b, n1: ON_BODY, at: self.body_rot[u].inv_rotate(p - self.body_centre[u]) }
            }
        }
    }

    /// The touch of `other` against shape `k`, with the speed they close at.
    fn solid_touch(&self, items: &[Item], posed: &[Option<Posed>], k: u32, other: Other) -> Option<(Touch, Real)> {
        let k = k as usize;
        let geo = |k: usize| posed[k].as_ref().expect("posed above").geo(&self.shapes[k].hull, self.shape_radius(k));
        let mut line = [Vec3::ZERO; 2];
        let (a, motion, swing) = match other {
            Other::Shape(j) => (geo(j as usize), items[j as usize].motion, items[j as usize].swing),
            Other::Node(i) => {
                let i = i as usize;
                line[0] = self.pos[i];
                (Geo { points: &line[..1], radius: self.radius[i], faces: None }, self.vel[i] * STEP_SECONDS, 0.0)
            }
            Other::Beam(b) => {
                let (i, j) = (self.beam_a[b as usize] as usize, self.beam_b[b as usize] as usize);
                line = [self.pos[i], self.pos[j]];
                let mean = (self.vel[i] + self.vel[j]) * 0.5;
                let swing = (self.vel[i] - mean).length() * STEP_SECONDS;
                (Geo { points: &line, radius: crate::collide::capsule_radius(self, b), faces: None }, mean * STEP_SECONDS, swing)
            }
        };
        let motion = motion - items[k].motion;
        let t = touch(&a, &geo(k), motion, CONTACT_SKIN + swing + items[k].swing)?;
        Some((t, -motion.dot(t.normal) / STEP_SECONDS))
    }

    /// Every awake shape's corners, ends or centre against the ground under them.
    fn solid_ground(&self, items: &[Item], out: &mut Vec<SolidContact>) {
        let Some(ground) = crate::terrain::ground_of(&self.terrain, &self.planet, &self.planet_ground) else { return };
        let friction = ground.materials().2;
        let mut site = crate::terrain_mesh::Site::from(ground);
        for (k, item) in items.iter().enumerate() {
            if item.body == NO_BODY || self.shapes[k].parked {
                continue;
            }
            let r = self.shape_radius(k);
            let (c, q) = self.shape_pose(k);
            let (v, spin) = self.shape_motion(k);
            let s = &self.shapes[k];
            let ends = [Vec3::new(0.0, -s.size.y, 0.0), Vec3::new(0.0, s.size.y, 0.0)];
            let points: &[Vec3] = match s.kind {
                SHAPE_SPHERE => &[Vec3::ZERO],
                SHAPE_CAPSULE => &ends,
                _ => &s.hull.points,
            };
            let fall = 0.5 * crate::planet::gravity_at(&self.planet, item.centre).length() * STEP_SECONDS * STEP_SECONDS;
            let start = out.len();
            let u = item.body as usize;
            let emit = |out: &mut Vec<SolidContact>, at: Vec3, plane: crate::terrain::Plane, material: u8, key: u32| {
                out.push(SolidContact {
                    high: Side { n0: item.body, n1: ON_BODY, at: self.body_rot[u].inv_rotate(at - self.body_centre[u]) },
                    low: Side::WORLD,
                    normal: plane.normal,
                    off: plane.offset + r,
                    soil: material as u32,
                    mu: friction[material as usize],
                    key: [k as u32, GROUND, key],
                    push: 0.0,
                    rub: Vec3::ZERO,
                });
            };
            for (corner, &p) in points.iter().enumerate() {
                let arm = q.rotate(p);
                let at = c + arm;
                let margin = (v + spin.cross(arm)).length() * STEP_SECONDS + fall + CONTACT_SKIN;
                if let Some(site) = &mut site {
                    let outside = site.visit(at, at, r, margin, false, |plane, _| {
                        if plane.distance(c) >= 0.0 || r > 0.0 {
                            emit(out, at, plane, crate::terrain::ROCK, corner as u32);
                        }
                    });
                    if outside.is_none() { continue; }
                }
                let surface = ground.surface_at(at);
                if surface.plane.distance(at) - r < margin {
                    emit(out, at, surface.plane, surface.material, corner as u32);
                }
            }
            // A narrow ledge can meet the middle without touching a corner or end.
            let Some(site) = &mut site else { continue };
            let margin = v.length() * STEP_SECONDS + item.swing + fall + CONTACT_SKIN;
            let mut extra = |at: Vec3, plane: crate::terrain::Plane| {
                if out[start..].iter().any(|p| p.normal.dot(plane.normal) > 1.0 - 1e-9
                    && (p.off - r - plane.offset).abs() < 1e-7) { return; }
                emit(out, at, plane, crate::terrain::ROCK, points.len() as u32);
            };
            if s.kind == SHAPE_CAPSULE {
                let a = c + q.rotate(ends[0]);
                let b = c + q.rotate(ends[1]);
                site.visit(a, b, r, margin, false, |plane, t| extra(a + (b-a)*t, plane));
            } else if r == 0.0 {
                let bounds = crate::static_mesh::Bounds(item.lo - site.origin, item.hi - site.origin);
                site.mesh.ledge(bounds, c - site.origin, q, &s.hull, margin, |at, mut plane| {
                    plane.offset += plane.normal.dot(site.origin);
                    extra(at + site.origin, plane);
                });
            }
        }
    }

    pub(crate) fn node_pinned(&self, i: u32) -> bool {
        self.inv_mass[i as usize] == 0.0 && self.node_body[i as usize] == NO_BODY
    }

    /// Unparks every shape of a body.
    pub(crate) fn wake_solid(&mut self, body: u32) {
        for k in 0..self.shapes.len() {
            if self.shape_body(k) == body {
                (self.shapes[k].parked, self.shapes[k].still) = (false, 0);
            }
        }
    }

    /// The force on shape `k` from outside its contacts, and where it acts: a planet's pull, a
    /// moving frame's, and the water's lift and drag.
    pub(crate) fn shape_load(&self, k: usize) -> [(Vec3, Vec3); 2] {
        let c = self.shape_pose(k).0;
        let mut own = self.solids.force.get(k).copied().unwrap_or(Vec3::ZERO);
        if let Some(planet) = &self.planet {
            own = own + planet.gravity(c) * self.shapes[k].mass;
        }
        [(own, c), self.shape_water(k)]
    }

    /// Lift and drag of the water on shape `k`, and the centre of what is under.
    fn shape_water(&self, k: usize) -> (Vec3, Vec3) {
        let (c, q) = self.shape_pose(k);
        let none = (Vec3::ZERO, c);
        let rho = self.water.density;
        // A skin's craft floats by its own hull triangles.
        if self.shapes[k].mass == 0.0 || !self.water.ever || !(rho > 0.0) {
            return none;
        }
        let (up, level, g) = if let Some(sea) = self.cylinder_sea {
            let (depth, up, _) = sea.sample(c);
            (up, up.dot(c) + depth, sea.gravity)
        } else if let Some(p) = &self.planet {
            if !(p.sea_radius > 0.0) {
                return none;
            }
            let up = crate::planet::up_at(&self.planet, c);
            (up, up.dot(p.centre) + p.sea_radius, p.gravity(c).length())
        } else {
            let s = self.water.sample(c.x, c.z, 0.0, self.step_count);
            (s.normal, s.normal.dot(Vec3::new(c.x, s.height, c.z)), crate::planet::down_gravity(&None, c))
        };
        let s = &self.shapes[k];
        // A ball's cap, exactly. A capsule as nine balls along it that share its volume.
        let ball = |p: Vec3, r: Real, whole: Real| {
            let h = (level - up.dot(p) + r).clamp(0.0, 2.0 * r);
            let share = h * h * (3.0 * r - h) / (4.0 * r * r * r);
            let down = if share > 0.0 { 0.75 * (2.0 * r - h) * (2.0 * r - h) / (3.0 * r - h) } else { 0.0 };
            (whole * share, p - up * down)
        };
        let round = 4.0 / 3.0 * PI * s.size.x * s.size.x * s.size.x;
        let (volume, at) = match s.kind {
            SHAPE_SPHERE => ball(c, s.size.x, round),
            SHAPE_CAPSULE => {
                let whole = (round + PI * s.size.x * s.size.x * 2.0 * s.size.y) / 9.0;
                let (mut sum, mut moment) = (0.0 as Real, Vec3::ZERO);
                for n in 0..9 {
                    let y = (n as Real / 4.0 - 1.0) * s.size.y;
                    let (v, p) = ball(c + q.rotate(Vec3::new(0.0, y, 0.0)), s.size.x, whole);
                    sum += v;
                    moment = moment + p * v;
                }
                if sum > 0.0 { (sum, moment / sum) } else { (0.0, c) }
            }
            _ => {
                let points: Vec<Vec3> = s.hull.points.iter().map(|&p| c + q.rotate(p)).collect();
                volume_under(&points, &s.hull, up, level)
            }
        };
        if !(volume > 0.0) {
            return none;
        }
        let (v, spin) = self.shape_motion(k);
        let v = v + spin.cross(at - c);
        let area = crate::maths::cbrt(volume) * crate::maths::cbrt(volume);
        // At most half the speed the shape's own mass can lose in the step, however light it is.
        let drag = (rho * (0.5 * WATER_DRAG * area * v.length() + WATER_SLOWS * volume)).min(0.5 * s.mass / STEP_SECONDS);
        (up * (rho * g * volume) - v * drag, at)
    }

    pub(crate) fn shape_afloat(&self, k: usize) -> bool {
        self.water.ever && self.shape_water(k).0 != Vec3::ZERO
    }

    /// The water's hold on the turning of a shape that is in it, N·m.
    pub(crate) fn shape_water_spin(&self, k: usize) -> Vec3 {
        let b = self.shape_body(k) as usize;
        // The rate of `WATER_SLOWS` on the shape's share of the body's own inertia: never more spin
        // than there is.
        let q = self.body_rot[b];
        let rate = 2.0 * WATER_SLOWS * self.shapes[k].mass / self.body_mass[b];
        q.rotate(self.body_inertia[b].mul_vec(q.inv_rotate(self.body_omega[b]))) * -rate
    }

    /// Per shape, after the solve: how long it has been still, by the nodes' rule. The count is read
    /// only for a solid of shapes alone, which is a loose piece.
    pub(crate) fn park_after_shapes(&mut self) {
        let steps = self.solid_settle();
        for k in 0..self.shapes.len() {
            if self.shape_body(k) == NO_BODY {
                continue;
            }
            let (p, q) = self.shape_pose(k);
            let s = &mut self.shapes[k];
            let reach = if s.kind == SHAPE_SPHERE { 0.0 } else { s.reach };
            let moved = (p - s.anchor).length() + 2.0 * q.delta_vec(s.anchor_rot).length() * reach >= crate::park::PARK_DRIFT;
            if s.parked || moved {
                (s.anchor, s.anchor_rot) = (p, q);
            }
            s.still = if s.parked { 0 } else { crate::park::next_still(s.still, moved, steps) };
        }
    }
}

/// Whether the contact, with node and body numbers of the island, holds something up: its low
/// side is the world and the two touch.
pub fn grounds(isl: &Island, c: &SolidContact) -> bool {
    if c.low.n0 != NO_NODE && c.high.n0 != NO_NODE {
        return false;
    }
    let m = crate::solver::mass_of(isl);
    let at = |s: &Side| s.end(&m).place(&m, &isl.pos, &isl.body_centre, &isl.body_rot);
    c.normal.dot(at(&c.high) - at(&c.low)) - c.off < crate::park::PARK_GAP
}

/// What a push can move in one substep, a packed body or a loose node, and how far it has.
#[derive(Clone, Copy)]
struct Mover {
    /// Inverse mass, and world inverse inertia (none for a node).
    inv: Real,
    turns: Sym3,
    moved: Vec3,
    turned: Vec3,
    used: bool,
}

/// A contact's hold on one mover: at `arm` from its middle, with `share` of the push (less than
/// zero on the low side).
#[derive(Clone, Copy)]
struct Hold {
    mover: u32,
    share: Real,
    arm: Vec3,
}

/// One contact in a substep, worked out once: over so short a time its arms stay as they are, so a
/// pass only adds up.
struct Row {
    /// Its holds, in the list of them all.
    from: u32,
    to: u32,
    /// The overlap at the substep's start, and before any push.
    base: Real,
    over: Real,
    /// The slide before any push, along each of `along`.
    slid: [Real; 2],
    normal: Vec3,
    along: [Vec3; 2],
    /// How far the ends part per unit of push along each.
    weight: Real,
    gives: [Real; 2],
    soil: Soil,
    mu: Real,
    push: Real,
    rub: [Real; 2],
}

/// How far the high end has moved from the low one.
#[inline(always)]
fn parted(movers: &[Mover], holds: &[Hold]) -> Vec3 {
    holds.iter().fold(Vec3::ZERO, |sum, h| {
        let m = &movers[h.mover as usize];
        sum + (m.moved + m.turned.cross(h.arm)) * h.share
    })
}

#[inline(always)]
fn give(movers: &mut [Mover], holds: &[Hold], push: Vec3) {
    for h in holds {
        let m = &mut movers[h.mover as usize];
        let p = push * h.share;
        m.moved = m.moved + p * m.inv;
        m.turned = m.turned + m.turns.mul_vec(h.arm.cross(p));
    }
}

fn resists(movers: &[Mover], holds: &[Hold], dir: Vec3) -> Real {
    holds.iter().fold(0.0, |sum, h| {
        let m = &movers[h.mover as usize];
        let u = h.arm.cross(dir);
        sum + h.share * h.share * (m.inv + u.dot(m.turns.mul_vec(u)))
    })
}

/// Moves a pose by what the movers have; with `nodes` clear, its bodies only.
fn carry(pose: &mut Pose, movers: &[Mover], bodies: usize, nodes: bool) {
    let many = if nodes { movers.len() } else { bodies };
    for (k, m) in movers[..many].iter().enumerate().filter(|m| m.1.used) {
        if k >= bodies {
            pose.pos[k - bodies] = pose.pos[k - bodies] + m.moved;
            continue;
        }
        pose.centre[k] = pose.centre[k] + m.moved;
        let (q, t) = (pose.rot[k], m.turned);
        let d = Quat::new(0.0, t.x, t.y, t.z).mul(q);
        pose.rot[k] = Quat::new(q.w + 0.5 * d.w, q.x + 0.5 * d.x, q.y + 0.5 * d.y, q.z + 0.5 * d.z).normalize();
    }
}

/// The ground's stiffness and damping per material, as the island carries them.
pub struct Soils<'a> {
    pub stiffness: &'a [Real],
    pub damping: &'a [Real],
}

/// Holds an island's solid contacts for one substep (module docs). `impulse`, when not empty,
/// takes what each node was given, in N·s.
#[allow(clippy::too_many_arguments)]
pub fn solve(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    contacts: &mut [SolidContact],
    soils: &Soils,
    h: Real,
    impulse: &mut [Vec3],
) {
    let bodies = m.body.len();
    let still = Mover { inv: 0.0, turns: Sym3::ZERO, moved: Vec3::ZERO, turned: Vec3::ZERO, used: false };
    let mut movers = vec![still; bodies + m.node.len()];
    let mut holds: Vec<Hold> = Vec::with_capacity(2 * contacts.len());
    let mut rows: Vec<Row> = Vec::with_capacity(contacts.len());
    for c in contacts.iter() {
        let (high, low) = (c.high.end(m), c.low.end(m));
        let from = holds.len();
        for (end, sign) in [(high, 1.0), (low, -1.0)] {
            let parts = match end {
                Endpoint::Point(a, b, t) => [(m.end(a), 1.0 - t), (m.end(b), t)],
                one => [(one, 1.0), (Endpoint::Fixed, 0.0)],
            };
            for (part, share) in parts {
                let (k, arm) = match part {
                    Endpoint::Riding(b, local) => (b as usize, s.rot[b as usize].rotate(local)),
                    Endpoint::Node(i) => (bodies + i as usize, Vec3::ZERO),
                    _ => continue,
                };
                if !movers[k].used {
                    movers[k].used = true;
                    if k < bodies {
                        movers[k].inv = m.body[k];
                        movers[k].turns = m.inertia[k].rotated(&s.rot[k].to_mat3());
                    } else {
                        movers[k].inv = m.node[k - bodies];
                    }
                }
                holds.push(Hold { mover: k as u32, share: sign * share, arm });
            }
        }
        let apart = |p: &Pose| high.place(m, p.pos, p.centre, p.rot) - low.place(m, p.pos, p.centre, p.rot);
        let (now, then) = (apart(s), apart(start));
        let n = c.normal;
        // Any two directions across the normal: the axis it leans on least gives the first.
        let (x, y, z) = (n.x.abs(), n.y.abs(), n.z.abs());
        let axis = if x <= y && x <= z {
            Vec3::new(1.0, 0.0, 0.0)
        } else if y <= z {
            Vec3::new(0.0, 1.0, 0.0)
        } else {
            Vec3::new(0.0, 0.0, 1.0)
        };
        let first = n.cross(axis);
        let first = first / first.length();
        let along = [first, n.cross(first)];
        let mine = &holds[from..];
        let weight = resists(&movers, mine, n);
        rows.push(Row {
            from: from as u32,
            to: holds.len() as u32,
            base: c.off - n.dot(then),
            over: c.off - n.dot(now),
            slid: along.map(|d| d.dot(now - then)),
            normal: n,
            along,
            weight,
            gives: along.map(|d| resists(&movers, mine, d)),
            soil: if c.soil == NO_SOIL {
                Soil::HARD
            } else {
                // The material's damper is set for a node's load. Under a heavy solid it is a
                // few hundredths of what stops the spring, and the solid rocks for seconds, so a
                // corner has at least the critical damping of the mass it carries (plan 038, 38.9).
                let stiffness = soils.stiffness[c.soil as usize];
                let area = PI * MIN_FOOTPRINT_RADIUS * MIN_FOOTPRINT_RADIUS;
                let critical = if weight > 0.0 { 2.0 * (stiffness / (area * weight)).sqrt() } else { 0.0 };
                Soil { stiffness, damping: soils.damping[c.soil as usize].max(critical) }
            },
            mu: c.mu,
            // Forces to this substep's units: a push of `F h²` moves an end by `w F h²`.
            push: c.push * h * h,
            rub: along.map(|d| d.dot(c.rub) * h * h),
        });
    }
    for r in &rows {
        if r.push != 0.0 {
            give(&mut movers, &holds[r.from as usize..r.to as usize], r.normal * r.push + r.along[0] * r.rub[0] + r.along[1] * r.rub[1]);
        }
    }
    let n = rows.len();
    for pass in 0..PASSES {
        let mut most: Real = 0.0;
        for k in 0..n {
            let r = &mut rows[if pass % 2 == 0 { k } else { n - 1 - k }];
            let mine = &holds[r.from as usize..r.to as usize];
            let w = r.weight;
            if w == 0.0 {
                continue;
            }
            let d = r.over - r.normal.dot(parted(&movers, mine));
            let more = if r.soil.stiffness == 0.0 {
                (d - r.base.max(0.0)) / w
            } else {
                // Soft ground, as `push_ground_contact_from`: a spring and a damper.
                let area = PI * MIN_FOOTPRINT_RADIUS * MIN_FOOTPRINT_RADIUS;
                let alpha = 1.0 / (r.soil.stiffness * area * h * h);
                let gamma = r.soil.damping / (r.soil.stiffness * h);
                let x = (d + gamma * (d - r.base) - alpha * r.push) / ((1.0 + gamma) * w + alpha);
                x.min((RECOVERY_SPEED * h - (r.base - d)) / w)
            };
            let push = (r.push + more).max(0.0);
            if push != r.push {
                most = most.max((push - r.push).abs() * w);
                give(&mut movers, mine, r.normal * (push - r.push));
                r.push = push;
            }
            if r.push == 0.0 && r.rub == [0.0; 2] {
                continue;
            }
            let slip = parted(&movers, mine);
            let mut rub = [0, 1].map(|i| r.rub[i] - (r.slid[i] + r.along[i].dot(slip)) / r.gives[i]);
            let (limit, size) = (r.mu * r.push, (rub[0] * rub[0] + rub[1] * rub[1]).sqrt());
            if size > limit {
                rub = rub.map(|x| x * (limit / size));
            }
            let change = [rub[0] - r.rub[0], rub[1] - r.rub[1]];
            if change != [0.0; 2] {
                most = most.max(change[0].abs().max(change[1].abs()) * w);
                give(&mut movers, mine, r.along[0] * change[0] + r.along[1] * change[1]);
                r.rub = rub;
            }
        }
        if most < SETTLED {
            break;
        }
    }
    carry(s, &movers, bodies, true);
    // Old overlap drains by moving all three poses, which is no speed.
    let mut over: Vec<Real> = rows
        .iter()
        .map(|r| r.over - r.normal.dot(parted(&movers, &holds[r.from as usize..r.to as usize])) - REST_OVERLAP)
        .collect();
    for (r, d) in rows.iter().zip(&mut over) {
        if r.soil.stiffness != 0.0 || r.weight == 0.0 {
            *d = 0.0;
        }
    }
    if over.iter().any(|&d| d > 0.0) {
        for m in &mut movers {
            (m.moved, m.turned) = (Vec3::ZERO, Vec3::ZERO);
        }
        for (r, &d) in rows.iter().zip(&over).filter(|x| *x.1 > 0.0) {
            let mine = &holds[r.from as usize..r.to as usize];
            let d = d - r.normal.dot(parted(&movers, mine));
            if d > 0.0 {
                give(&mut movers, mine, r.normal * ((d * DRAIN).min(RECOVERY_SPEED * h) / r.weight));
            }
        }
        carry(s, &movers, bodies, true);
        carry(start, &movers, bodies, true);
        carry(pred, &movers, bodies, false);
    }
    for (c, r) in contacts.iter_mut().zip(&rows) {
        let rub = r.along[0] * r.rub[0] + r.along[1] * r.rub[1];
        (c.push, c.rub) = (r.push / (h * h), rub / (h * h));
        if !impulse.is_empty() && r.push != 0.0 {
            let j = (r.normal * r.push + rub) / h;
            for (side, j) in [(&c.high, j), (&c.low, -j)] {
                let [a, b] = side.nodes();
                if a != NO_NODE {
                    let share = if b == NO_NODE { 0.0 } else { side.at.x };
                    impulse[a as usize] = impulse[a as usize] + j * (1.0 - share);
                    if b != NO_NODE {
                        impulse[b as usize] = impulse[b as usize] + j * share;
                    }
                }
            }
        }
    }
}

/// Adds what the contacts remember to a hash.
pub(crate) fn hash(w: &World, h: &mut u64) {
    use crate::sim::{mix, mix_vec};
    mix(h, w.solids.contacts.len() as u64);
    for c in &w.solids.contacts {
        for x in c.key {
            mix(h, x as u64);
        }
        mix(h, c.push.to_bits());
        mix_vec(h, c.rub);
        mix_vec(h, c.mark());
    }
}
