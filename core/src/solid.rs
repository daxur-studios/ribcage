//! Rigid solids (plan 031): collision shapes on rigid bodies, and bodies made of
//! shapes alone.
//!
//! A shape is a sphere, a box, a capsule (its axis along its own y) or a convex hull. It belongs
//! to a segment that is never live, so it always has one frame to ride:
//!
//! - **On a body** (the segment is rigid): `offset` and `rot` are its centre of mass and rotation
//!   in the body frame, as a riding node's offset is. The shape's own mass and inertia are a third
//!   term beside the nodes and the bodies in [`World::make_rigid`] and beside the riders in
//!   `refresh_body`, so a solid's mass survives every time a body is made again.
//! - **Static** (the segment has [`SEG_STATIC`]): the segment has no body and never gets one.
//!   `offset` and `rot` are world values. Nothing moves it but a shift of the ground, which
//!   carries it along ([`World::shift_solids`]).
//! - **Loose**, only inside a switch between bodies: world values, with the velocity and spin its
//!   old body gave it, as a released node has. `make_rigid` takes both in.
//!
//! A segment with shapes on a dynamic body cannot be left without one: [`World::release`] makes
//! it a body of its own again at once.
//!
//! A shape with no mass is a **skin** ([`World::add_shapes`] only): the segment's nodes keep the
//! weight and the hull triangles the water, and the shape stands for those nodes and the beams
//! between them against everything outside their own craft (phase 31.7).
//!
//! A hull is built here from its points: every plane through three points with none outside it is
//! a face, points on one plane share the face, and the faces must close. Work and order are fixed
//! by the points, so every host gets the same bits. Mass, centre and inertia are exact for the
//! solid's volume at one density.
//!
//! Shapes are saved and hashed only once one exists. What they touch is in [`crate::solid_contact`].

use crate::body::NO_BODY;
use crate::maths::{Quat, Sym3, PI};
use crate::real::{Real, Vec3};
use crate::segment::{NO_SEGMENT, SEG_NEVER_LIVE, SEG_STATIC};
use crate::world::World;

pub const SHAPE_SPHERE: u32 = 0;
pub const SHAPE_BOX: u32 = 1;
pub const SHAPE_CAPSULE: u32 = 2;
pub const SHAPE_HULL: u32 = 3;

/// Most points a hull may be given.
pub const MAX_HULL_POINTS: usize = 64;
/// Most faces it may come out with.
pub const MAX_HULL_FACES: usize = 64;
/// Points this close to a face's plane lie on it, as a share of the hull's size.
const COPLANAR: Real = 1e-7;

/// A shape as asked for: placed in the world.
#[derive(Clone, Debug, PartialEq)]
pub struct ShapeSpec {
    pub kind: u32,
    /// The shape's origin: a sphere's, box's or capsule's centre, the origin of a hull's points.
    pub at: Vec3,
    pub rot: Quat,
    /// Sphere: radius. Box: half sizes. Capsule: radius, then half the length between its ends'
    /// centres. Hull: unused.
    pub size: Vec3,
    /// kg/m³, or kg with `by_mass`; zero makes a skin (module docs). Not read for a static solid.
    pub amount: Real,
    pub by_mass: bool,
    pub points: Vec<Vec3>,
}

/// A convex hull about its own centre of mass.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Hull {
    pub points: Vec<Vec3>,
    /// Per face: the outward unit normal and the plane's distance from the centre.
    pub normals: Vec<Vec3>,
    pub planes: Vec<Real>,
    /// Face `f`'s corners are `corners[start[f] .. start[f + 1]]`, anticlockwise seen from outside.
    pub start: Vec<u32>,
    pub corners: Vec<u32>,
    /// Four numbers per edge: its two corners, then the two faces it is between.
    pub edges: Vec<u32>,
}

/// One shape in the world (module docs for its three states).
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub segment: u32,
    pub kind: u32,
    pub size: Vec3,
    /// A hull's, and a box's too: empty for the round shapes.
    pub hull: Hull,
    /// Zero on a static solid and on a skin.
    pub mass: Real,
    /// About its centre, in its own frame.
    pub inertia: Sym3,
    pub offset: Vec3,
    pub rot: Quat,
    pub vel: Vec3,
    pub omega: Vec3,
    /// How far its surface is from its centre at most.
    pub reach: Real,
    /// Parked (`crate::park`), how long it has been still, by the nodes' count, and the pose that
    /// is counted from.
    pub parked: bool,
    pub still: u32,
    pub anchor: Vec3,
    pub anchor_rot: Quat,
}

impl Shape {
    /// Its inertia about its own centre in the frame `rot` turns it into.
    pub(crate) fn inertia_in(&self, rot: Quat) -> Sym3 {
        self.inertia.rotated(&rot.to_mat3())
    }
}

/// The volume, centre and inertia at unit density of a hull given by faces about `points`.
fn hull_volume(points: &[Vec3], start: &[u32], corners: &[u32]) -> (Real, Vec3, Sym3) {
    let origin = points[corners[0] as usize];
    let (mut six_v, mut moment) = (0.0 as Real, Vec3::ZERO);
    // Second moments ∫ x xᵀ, as [xx, yy, zz, xy, xz, yz], over tetrahedra from `origin`.
    let mut c = [0.0 as Real; 6];
    for f in 0..start.len() - 1 {
        let face = &corners[start[f] as usize..start[f + 1] as usize];
        let a = points[face[0] as usize] - origin;
        for k in 1..face.len() - 1 {
            let b = points[face[k] as usize] - origin;
            let d = points[face[k + 1] as usize] - origin;
            let det = a.dot(b.cross(d));
            let s = a + b + d;
            six_v += det;
            moment = moment + s * (det / 24.0);
            for v in [s, a, b, d] {
                let q = det / 120.0;
                for (t, x) in c.iter_mut().zip([v.x * v.x, v.y * v.y, v.z * v.z, v.x * v.y, v.x * v.z, v.y * v.z]) {
                    *t += q * x;
                }
            }
        }
    }
    let volume = six_v / 6.0;
    let r = moment / volume;
    let about = Sym3 { xx: c[1] + c[2], yy: c[0] + c[2], zz: c[0] + c[1], xy: -c[3], xz: -c[4], yz: -c[5] };
    (volume, origin + r, about.add(Sym3::point(-volume, r)))
}

/// The hull of `points` about its centre of mass, with its volume, centre and unit-density inertia.
/// `None` for too few or too many points, a flat set, or faces that do not close.
fn build_hull(points: &[Vec3]) -> Option<(Hull, Real, Vec3, Sym3)> {
    let n = points.len();
    if !(4..=MAX_HULL_POINTS).contains(&n) {
        return None;
    }
    let mut size: Real = 0.0;
    for p in points {
        let d = *p - points[0];
        size = size.max(d.x.abs()).max(d.y.abs()).max(d.z.abs());
    }
    let eps = size * COPLANAR;
    if !(eps > 0.0) {
        return None;
    }
    let (mut start, mut corners, mut normals) = (vec![0u32], Vec::new(), Vec::new());
    let mut on_faces: Vec<u64> = Vec::new();
    for i in 0..n {
        for j in i + 1..n {
            for k in j + 1..n {
                let trio = 1u64 << i | 1 << j | 1 << k;
                if on_faces.iter().any(|f| f & trio == trio) {
                    continue;
                }
                let cross = (points[j] - points[i]).cross(points[k] - points[i]);
                let len = cross.length();
                if !(len > size * eps) {
                    continue; // on one line
                }
                let mut normal = cross / len;
                let (mut on, mut above, mut below) = (0u64, false, false);
                for (q, p) in points.iter().enumerate() {
                    let d = normal.dot(*p - points[i]);
                    if d > eps {
                        above = true;
                    } else if d < -eps {
                        below = true;
                    } else {
                        on |= 1 << q;
                    }
                }
                if above == below {
                    continue; // points on both sides, or a flat set
                }
                if above {
                    normal = -normal;
                }
                // The face's corners, wrapped anticlockwise about the normal from one that must be
                // a corner: the farthest from the first point on the face.
                let list: Vec<usize> = (0..n).filter(|q| on & 1 << q != 0).collect();
                let far = |from: usize| {
                    let mut best = list[0];
                    for &q in &list {
                        if (points[q] - points[from]).length_squared() > (points[best] - points[from]).length_squared() {
                            best = q;
                        }
                    }
                    best
                };
                let first = far(list[0]);
                let mut at = first;
                let begin = corners.len();
                loop {
                    corners.push(at as u32);
                    let mut next = usize::MAX;
                    for &q in &list {
                        let to = points[q] - points[at];
                        if q == at || !(to.length() > eps) {
                            continue;
                        }
                        if next == usize::MAX {
                            next = q;
                            continue;
                        }
                        let best = points[next] - points[at];
                        // How far `q` lies to the right of the edge to `next`.
                        let right = normal.dot(to.cross(best)) / best.length();
                        if right > eps || (right > -eps && to.length_squared() > best.length_squared()) {
                            next = q;
                        }
                    }
                    if next == usize::MAX || corners.len() - begin > list.len() {
                        return None;
                    }
                    at = next;
                    if at == first {
                        break;
                    }
                }
                if corners.len() - begin < 3 || normals.len() == MAX_HULL_FACES {
                    return None;
                }
                on_faces.push(on);
                normals.push(normal);
                start.push(corners.len() as u32);
            }
        }
    }
    // Closed: every edge is walked once each way.
    let mut edges: Vec<(u32, u32)> = Vec::new();
    for f in 0..normals.len() {
        let face = &corners[start[f] as usize..start[f + 1] as usize];
        for (k, &a) in face.iter().enumerate() {
            edges.push((a, face[(k + 1) % face.len()]));
        }
    }
    let mut back: Vec<(u32, u32)> = edges.iter().map(|&(a, b)| (b, a)).collect();
    edges.sort_unstable();
    back.sort_unstable();
    if edges.is_empty() || edges != back || edges.windows(2).any(|e| e[0] == e[1]) {
        return None;
    }
    let (volume, centre, inertia) = hull_volume(points, &start, &corners);
    if !(volume > 0.0) {
        return None;
    }
    // Only the corners are kept, in the order given.
    let mut renamed = vec![u32::MAX; n];
    let mut kept = Vec::new();
    for (q, p) in points.iter().enumerate() {
        if corners.contains(&(q as u32)) {
            renamed[q] = kept.len() as u32;
            kept.push(*p - centre);
        }
    }
    for c in corners.iter_mut() {
        *c = renamed[*c as usize];
    }
    let planes = (0..normals.len()).map(|f| normals[f].dot(kept[corners[start[f] as usize] as usize])).collect();
    let mut sides: Vec<(u32, u32, u32)> = Vec::new();
    for f in 0..normals.len() {
        let face = &corners[start[f] as usize..start[f + 1] as usize];
        for (k, &a) in face.iter().enumerate() {
            let b = face[(k + 1) % face.len()];
            sides.push((a.min(b), a.max(b), f as u32));
        }
    }
    // Closed, so each edge is there exactly twice.
    sides.sort_unstable();
    let edges = sides.chunks_exact(2).flat_map(|e| [e[0].0, e[0].1, e[0].2, e[1].2]).collect();
    Some((Hull { points: kept, normals, planes, start, corners, edges }, volume, centre, inertia))
}

/// A shape's own data from its spec, loose in the world and still; `None` when anything is out of
/// range. `massless` leaves its mass out.
fn build(spec: &ShapeSpec, segment: u32, massless: bool) -> Option<Shape> {
    let positive = |x: Real| x.is_finite() && x > 0.0;
    let q = spec.rot;
    let len = q.length_squared();
    if !spec.at.is_finite() || !(positive(len) && len > 1e-6) || !(massless || positive(spec.amount)) {
        return None;
    }
    let rot = q.normalize();
    let s = spec.size;
    let mut hull = Hull::default();
    let mut centre = spec.at;
    let mut size = Vec3::ZERO;
    // Volume, and inertia at unit density.
    let (volume, inertia) = match spec.kind {
        SHAPE_SPHERE if positive(s.x) => {
            size.x = s.x;
            let v = 4.0 / 3.0 * PI * s.x * s.x * s.x;
            let i = 0.4 * v * s.x * s.x;
            (v, Sym3::diag(i, i, i))
        }
        SHAPE_BOX if positive(s.x) && positive(s.y) && positive(s.z) => {
            size = s;
            let sign = |on: usize, x: Real| if on == 0 { -x } else { x };
            let corners: Vec<Vec3> = (0..8).map(|k| Vec3::new(sign(k & 1, s.x), sign(k & 2, s.y), sign(k & 4, s.z))).collect();
            hull = build_hull(&corners)?.0;
            let v = 8.0 * s.x * s.y * s.z;
            let (x, y, z) = (s.x * s.x, s.y * s.y, s.z * s.z);
            (v, Sym3::diag(v * (y + z) / 3.0, v * (x + z) / 3.0, v * (x + y) / 3.0))
        }
        SHAPE_CAPSULE if positive(s.x) && positive(s.y) => {
            size = Vec3::new(s.x, s.y, 0.0);
            let (r, h) = (s.x, s.y);
            let tube = PI * r * r * 2.0 * h;
            let ends = 4.0 / 3.0 * PI * r * r * r;
            let along = tube * r * r * 0.5 + ends * 0.4 * r * r;
            let across = tube * (r * r / 4.0 + h * h / 3.0) + ends * (0.4 * r * r + h * h + 0.75 * h * r);
            (tube + ends, Sym3::diag(across, along, across))
        }
        SHAPE_HULL if spec.points.iter().all(|p| p.is_finite()) => {
            let (built, v, c, i) = build_hull(&spec.points)?;
            hull = built;
            centre = centre + rot.rotate(c);
            (v, i)
        }
        _ => return None,
    };
    let (mass, inertia) = if massless {
        (0.0, Sym3::ZERO)
    } else {
        let density = if spec.by_mass { spec.amount / volume } else { spec.amount };
        let k = |x: Real| x * density;
        let i = inertia;
        (volume * density, Sym3 { xx: k(i.xx), yy: k(i.yy), zz: k(i.zz), xy: k(i.xy), xz: k(i.xz), yz: k(i.yz) })
    };
    if !(centre.is_finite() && inertia.is_finite() && (massless || positive(mass))) {
        return None;
    }
    let reach = match spec.kind {
        SHAPE_SPHERE | SHAPE_CAPSULE => size.x + size.y,
        _ => hull.points.iter().fold(0.0 as Real, |m, p| m.max(p.length())),
    };
    Some(Shape {
        segment,
        kind: spec.kind,
        size,
        hull,
        mass,
        inertia,
        offset: centre,
        rot,
        vel: Vec3::ZERO,
        omega: Vec3::ZERO,
        reach,
        parked: false,
        still: 0,
        anchor: centre,
        anchor_rot: rot,
    })
}

impl World {
    /// Whether the segment is a static solid.
    pub fn solid_static(&self, segment: u32) -> bool {
        self.seg_flags.get(segment as usize).is_some_and(|f| f & SEG_STATIC != 0)
    }

    pub(crate) fn segment_shaped(&self, segment: u32) -> bool {
        self.shapes.iter().any(|s| s.segment == segment)
    }

    /// The body shape `k` rides, or [`NO_BODY`] for a static or loose one.
    pub fn shape_body(&self, k: usize) -> u32 {
        self.seg_body[self.shapes[k].segment as usize]
    }

    /// Where shape `k` is: its centre of mass and rotation in the world.
    pub fn shape_pose(&self, k: usize) -> (Vec3, Quat) {
        let s = &self.shapes[k];
        match self.shape_body(k) {
            NO_BODY => (s.offset, s.rot),
            b => {
                let b = b as usize;
                (self.body_centre[b] + self.body_rot[b].rotate(s.offset), self.body_rot[b].mul(s.rot).normalize())
            }
        }
    }

    /// The velocity of shape `k`'s centre, and its spin.
    pub fn shape_motion(&self, k: usize) -> (Vec3, Vec3) {
        let s = &self.shapes[k];
        match self.shape_body(k) {
            NO_BODY => (s.vel, s.omega),
            b => {
                let b = b as usize;
                (self.body_vel[b] + self.body_omega[b].cross(self.body_rot[b].rotate(s.offset)), self.body_omega[b])
            }
        }
    }

    /// Shape `k` leaves its body, still where it is and moving as it did. The caller takes the
    /// segment out of the body next.
    pub(crate) fn detach_shape(&mut self, k: usize) {
        let ((p, q), (v, w)) = (self.shape_pose(k), self.shape_motion(k));
        let s = &mut self.shapes[k];
        (s.offset, s.rot, s.vel, s.omega) = (p, q, v, w);
    }

    /// Shape `k`, at the world pose `(p, q)`, rides a body newly made at `centre` with no rotation.
    pub(crate) fn attach_shape(&mut self, k: usize, p: Vec3, q: Quat, centre: Vec3) {
        let s = &mut self.shapes[k];
        (s.offset, s.rot, s.vel, s.omega) = (p - centre, q, Vec3::ZERO, Vec3::ZERO);
        // In another body it is not what came to rest.
        (s.parked, s.still, s.anchor, s.anchor_rot) = (false, 0, p, q);
    }

    /// Makes a solid of `specs` alone and returns its segment, whose number is also its body's
    /// slot. A dynamic one starts with velocity `vel` and spin `omega`; a static one never moves.
    /// `None`, and nothing changes, for no shape or a shape out of range.
    pub fn add_solid(&mut self, fixed: bool, vel: Vec3, omega: Vec3, specs: &[ShapeSpec]) -> Option<u32> {
        if specs.is_empty() || !vel.is_finite() || !omega.is_finite() {
            return None;
        }
        let segment = self.segment_count();
        let mut shapes = specs.iter().map(|s| build(s, segment, fixed)).collect::<Option<Vec<_>>>()?;
        if !fixed {
            let (mut mass, mut moment) = (0.0 as Real, Vec3::ZERO);
            for s in &shapes {
                mass += s.mass;
                moment = moment + s.offset * s.mass;
            }
            let centre = moment / mass;
            let mut inertia = Sym3::ZERO;
            for s in shapes.iter_mut() {
                let r = s.offset - centre;
                s.vel = vel + omega.cross(r);
                s.omega = omega;
                inertia = inertia.add(s.inertia_in(s.rot)).add(Sym3::point(s.mass, r));
            }
            if !centre.is_finite() || crate::body::degenerate_or_inverse(inertia).is_none() {
                return None;
            }
        }
        let made = self.add_segment(NO_SEGMENT, SEG_NEVER_LIVE, 0.0, 0.0);
        debug_assert_eq!(made, Some(segment));
        self.shapes.append(&mut shapes);
        if fixed {
            self.seg_flags[segment as usize] |= SEG_STATIC;
        } else {
            self.recompute_segment_mass(segment);
            self.make_rigid(&[segment]).expect("checked above");
        }
        Some(segment)
    }

    /// Adds shapes to a never-live segment, which goes rigid with them if it is not yet; to a
    /// static solid they are static too. They join moving as the body does, or as the segment's
    /// nodes do on average. One of amount zero is a skin. `false`, and nothing changes, for another segment or a bad shape.
    pub fn add_shapes(&mut self, segment: u32, specs: &[ShapeSpec]) -> bool {
        let s = segment as usize;
        if segment >= self.segment_count() || self.seg_flags[s] & SEG_NEVER_LIVE == 0 || specs.is_empty() {
            return false;
        }
        let fixed = self.solid_static(segment);
        let Some(mut shapes) = specs.iter().map(|x| build(x, segment, fixed || x.amount == 0.0)).collect::<Option<Vec<_>>>() else {
            return false;
        };
        let before = self.shapes.len();
        if fixed {
            self.shapes.append(&mut shapes);
            return true;
        }
        let b = self.seg_body[s];
        if b != NO_BODY {
            let b = b as usize;
            for x in shapes.iter_mut() {
                x.vel = self.body_vel[b] + self.body_omega[b].cross(x.offset - self.body_centre[b]);
                x.omega = self.body_omega[b];
            }
            // Out of the body and back in with the new ones: one sum over everything.
            let members: Vec<u32> = (0..self.segment_count()).filter(|&t| self.seg_body[t as usize] as usize == b).collect();
            self.unmake(&members);
            self.shapes.append(&mut shapes);
            if self.make_rigid(&members).is_none() {
                self.shapes.truncate(before);
                self.make_rigid(&members);
                return false;
            }
        } else {
            let (mut mass, mut momentum) = (0.0 as Real, Vec3::ZERO);
            for i in 0..self.pos.len() {
                if self.node_segment[i] == segment && self.node_alive(i as u32) && self.inv_mass[i] != 0.0 {
                    mass += 1.0 / self.inv_mass[i];
                    momentum = momentum + self.vel[i] / self.inv_mass[i];
                }
            }
            if mass > 0.0 {
                for x in shapes.iter_mut() {
                    x.vel = momentum / mass;
                }
            }
            self.shapes.append(&mut shapes);
            if self.make_rigid(&[segment]).is_none() {
                self.shapes.truncate(before);
                return false;
            }
        }
        self.recompute_segment_mass(segment);
        true
    }

    /// Takes every shape off a segment: a solid of shapes alone is gone, a part with nodes keeps
    /// them. `false` when it has none.
    pub fn remove_shapes(&mut self, segment: u32) -> bool {
        if !self.segment_shaped(segment) {
            return false;
        }
        self.blast_forget_shapes(|s| s == segment);
        self.shapes.retain(|s| s.segment != segment);
        self.recompute_segment_mass(segment);
        let b = self.seg_body[segment as usize];
        if b != NO_BODY {
            self.refresh_body(b);
        }
        true
    }

    /// Per node, whether a skin stands for it; empty when there is no skin.
    pub(crate) fn skinned_nodes(&self) -> Vec<bool> {
        let mut skinned = Vec::new();
        for s in self.shapes.iter().filter(|s| s.mass == 0.0 && !self.solid_static(s.segment)) {
            skinned.resize(self.seg_parent.len(), false);
            skinned[s.segment as usize] = true;
        }
        if skinned.is_empty() {
            return skinned;
        }
        self.node_segment.iter().map(|&s| skinned.get(s as usize) == Some(&true)).collect()
    }

    /// Moves every static solid with the ground.
    pub(crate) fn shift_solids(&mut self, by: Vec3) {
        for k in 0..self.shapes.len() {
            if self.solid_static(self.shapes[k].segment) {
                self.shapes[k].offset = self.shapes[k].offset + by;
            }
        }
    }

    /// `(body slot, shape)` of every riding shape, ascending.
    pub(crate) fn shapes_by_body(&self) -> Vec<(u32, u32)> {
        let mut out: Vec<(u32, u32)> =
            (0..self.shapes.len()).map(|k| (self.shape_body(k), k as u32)).filter(|e| e.0 != NO_BODY).collect();
        out.sort_unstable();
        out
    }
}

/// Adds the shapes to a hash (only called once one exists).
pub(crate) fn hash(w: &World, h: &mut u64) {
    use crate::sim::{mix, mix_vec};
    let real = |h: &mut u64, x: Real| mix(h, x.to_bits());
    mix(h, crate::command::CMD_ADD_SOLID as u64);
    mix(h, w.shapes.len() as u64);
    for s in &w.shapes {
        mix(h, s.segment as u64);
        mix(h, s.kind as u64);
        mix(h, w.solid_static(s.segment) as u64);
        for v in [s.size, s.offset] {
            mix_vec(h, v);
        }
        for x in [s.rot.w, s.rot.x, s.rot.y, s.rot.z, s.mass, s.inertia.xx, s.inertia.yy, s.inertia.zz, s.inertia.xy, s.inertia.xz, s.inertia.yz] {
            real(h, x);
        }
        mix(h, s.hull.points.len() as u64);
        for p in &s.hull.points {
            mix_vec(h, *p);
        }
        if w.park.ever {
            mix(h, (s.parked as u64) << 32 | s.still as u64);
            mix_vec(h, s.anchor);
            for x in [s.anchor_rot.w, s.anchor_rot.x, s.anchor_rot.y, s.anchor_rot.z] {
                real(h, x);
            }
        }
    }
}
