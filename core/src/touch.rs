//! Where two convex things touch (plan 031, phases 31.2 and 31.3): a pure function of their world
//! geometry.
//!
//! Every shape is a convex **core** and a radius around it: a node or a sphere is a point, a beam
//! or a capsule a segment, a box or a hull a hull with no radius. So there are three cases: round
//! against round (closest points), round against hull (closest feature, or the least way out when
//! the core is inside) and hull against hull (separating axes, then the touching faces clipped
//! against each other). A flat touch gives up to [`MAX_POINTS`] points, so a box stands on its
//! corners and a capsule on its two ends.
//!
//! [`touch`] also follows the pair's motion over the step. The side that moves is carried forward
//! until the gap closes, each time by as much as the plane between them allows, so nothing tunnels
//! and something flying past an edge gets no contact from a face it never reaches.

use crate::collide::{closest_on_segment, closest_segments};
use crate::real::{Real, Vec3};
use crate::solid::Hull;

/// Most points one touch gives.
pub const MAX_POINTS: usize = 4;
/// An edge pair, or the other body's face, must beat the first choice by this, m. Without it a
/// box resting flat changes its contact points with the last bit of its pose.
const PREFER: Real = 5e-4;
/// Steps of the carry forward. Flat faces need one; round against an edge, a few.
const CARRIES: usize = 8;
/// A closest direction this near a face's normal rests on the face.
const FLAT: Real = 0.9998;

/// A convex core in the world, and the radius around it.
#[derive(Clone, Copy)]
pub struct Geo<'a> {
    pub points: &'a [Vec3],
    pub radius: Real,
    /// Only a hull core has these.
    pub faces: Option<Faces<'a>>,
}

#[derive(Clone, Copy)]
pub struct Faces<'a> {
    pub hull: &'a Hull,
    pub normals: &'a [Vec3],
    pub planes: &'a [Real],
    /// Per edge of the hull: the cross product of its two faces' normals.
    pub cross: &'a [Vec3],
}

/// A touch: the unit normal from `b` to `a`, the gap between the surfaces, and pairs of points on
/// the two cores (`a`'s, `b`'s), all where the bodies are at the step's start.
#[derive(Clone, Copy, Debug)]
pub struct Touch {
    pub normal: Vec3,
    pub gap: Real,
    pub count: usize,
    pub points: [(Vec3, Vec3); MAX_POINTS],
}

impl Touch {
    fn one(normal: Vec3, gap: Real, a: Vec3, b: Vec3) -> Touch {
        Touch { normal, gap, count: 1, points: [(a, b); MAX_POINTS] }
    }

    fn swapped(mut self) -> Touch {
        self.normal = -self.normal;
        for p in &mut self.points {
            *p = (p.1, p.0);
        }
        self
    }
}

/// Where `a` and `b` touch, or will within the step in which `a` moves by `motion` against `b`:
/// nearer than `skin` at some moment of it. `None` when they do not.
pub fn touch(a: &Geo, b: &Geo, motion: Vec3, skin: Real) -> Option<Touch> {
    let radii = a.radius + b.radius;
    let len = motion.length();
    let mut t: Real = 0.0;
    for k in 0..CARRIES {
        let by = motion * t;
        let mut found = cores(a, b, by, radii + skin + len * (1.0 - t), skin + len)?;
        let gap = found.gap - radii;
        if gap <= skin || k + 1 == CARRIES {
            for p in &mut found.points {
                p.0 = p.0 - by;
            }
            found.gap = gap;
            return Some(found);
        }
        let closing = -motion.dot(found.normal);
        if !(closing > 0.0) {
            return None;
        }
        t += (gap - 0.5 * skin) / closing;
        if t >= 1.0 {
            return None;
        }
    }
    None
}

/// The touch of the two cores with `a` moved by `by`; `gap` is between the cores. `None` when they
/// are further apart than `reach`. Points up to `keep` further out than the nearest are kept.
fn cores(a: &Geo, b: &Geo, by: Vec3, reach: Real, keep: Real) -> Option<Touch> {
    match (&a.faces, &b.faces) {
        (None, None) => round_round(a.points, b.points, by),
        (None, Some(f)) => round_hull(a.points, by, b.points, f, reach),
        (Some(f), None) => {
            let mut t = round_hull(b.points, -by, a.points, f, reach)?.swapped();
            for p in &mut t.points {
                *p = (p.0 + by, p.1 + by);
            }
            Some(t)
        }
        (Some(fa), Some(fb)) => hull_hull(a.points, fa, b.points, fb, by, reach, keep),
    }
    .filter(|t| t.gap <= reach)
}

fn ends(points: &[Vec3], by: Vec3) -> (Vec3, Vec3) {
    (points[0] + by, points[points.len() - 1] + by)
}

fn round_round(a: &[Vec3], b: &[Vec3], by: Vec3) -> Option<Touch> {
    let ((a0, a1), (b0, b1)) = (ends(a, by), ends(b, Vec3::ZERO));
    let (s, t) = match (a.len(), b.len()) {
        (1, 1) => (0.0, 0.0),
        (1, _) => (0.0, closest_on_segment(a0, b0, b1)),
        (_, 1) => (closest_on_segment(b0, a0, a1), 0.0),
        _ => closest_segments(a0, a1, b0, b1),
    };
    let (p, q) = (a0 + (a1 - a0) * s, b0 + (b1 - b0) * t);
    let d = p - q;
    let len = d.length();
    let normal = if len > 0.0 { d / len } else { Vec3::new(0.0, 1.0, 0.0) };
    Some(Touch::one(normal, len, p, q))
}

/// The corners of face `f`.
fn face<'a>(hull: &'a Hull, f: usize) -> &'a [u32] {
    &hull.corners[hull.start[f] as usize..hull.start[f + 1] as usize]
}

/// The part `t0 ..= t1` of the segment `p`–`q` over face `f`, or `None`.
fn over_face(p: Vec3, q: Vec3, points: &[Vec3], faces: &Faces, f: usize) -> Option<(Real, Real)> {
    let (mut t0, mut t1) = (0.0 as Real, 1.0 as Real);
    let c = face(faces.hull, f);
    for k in 0..c.len() {
        let (u, v) = (points[c[k] as usize], points[c[(k + 1) % c.len()] as usize]);
        let side = (v - u).cross(faces.normals[f]);
        let (d0, d1) = (side.dot(p - u), side.dot(q - u));
        if d0 > 0.0 && d1 > 0.0 {
            return None;
        }
        if d0 > 0.0 {
            t0 = t0.max(d0 / (d0 - d1));
        } else if d1 > 0.0 {
            t1 = t1.min(d0 / (d0 - d1));
        }
    }
    if t0 <= t1 { Some((t0, t1)) } else { None }
}

/// The point or segment `a`, moved by `by`, against a hull.
fn round_hull(a: &[Vec3], by: Vec3, points: &[Vec3], faces: &Faces, reach: Real) -> Option<Touch> {
    let (p, q) = ends(a, by);
    let long = a.len() > 1;
    // The face it is furthest out of, and the part of it inside every face.
    let (mut out, mut best) = (Real::NEG_INFINITY, 0);
    let (mut t0, mut t1, mut outside) = (0.0 as Real, 1.0 as Real, false);
    for f in 0..faces.normals.len() {
        let (d0, d1) = (faces.normals[f].dot(p) - faces.planes[f], faces.normals[f].dot(q) - faces.planes[f]);
        let d = d0.min(d1);
        if d > out {
            (out, best) = (d, f);
        }
        if d0 > 0.0 && d1 > 0.0 {
            outside = true;
        } else if d0 > 0.0 {
            t0 = t0.max(d0 / (d0 - d1));
        } else if d1 > 0.0 {
            t1 = t1.min(d0 / (d0 - d1));
        }
    }
    if out > reach {
        return None;
    }
    let edges = &faces.hull.edges;
    // On a face: the ends of the part over it.
    let flat = |f: usize| -> Option<Touch> {
        let (t0, t1) = over_face(p, q, points, faces, f)?;
        let n = faces.normals[f];
        let at = |t: Real| {
            let x = p + (q - p) * t;
            let d = n.dot(x) - faces.planes[f];
            (d, (x, x - n * d))
        };
        let (d0, x0) = at(t0);
        let mut touch = Touch::one(n, d0, x0.0, x0.1);
        if long && t1 > t0 {
            let (d1, x1) = at(t1);
            touch.gap = d0.min(d1);
            touch.points[1] = x1;
            touch.count = 2;
        }
        Some(touch)
    };
    if !outside && t0 <= t1 {
        // The core is inside: the shortest way out, through a face or across an edge.
        let mut way = out;
        let mut edge = None;
        if long {
            for (e, x) in edges.chunks_exact(4).zip(faces.cross) {
                let (u, v) = (points[e[0] as usize], points[e[1] as usize]);
                let axis = (q - p).cross(v - u);
                let len = axis.length();
                if !(len > 1e-6 * (q - p).length() * (v - u).length()) {
                    continue;
                }
                let (n0, n1) = (faces.normals[e[2] as usize], faces.normals[e[3] as usize]);
                let axis = if axis.dot(n0 + n1) < 0.0 { axis / -len } else { axis / len };
                if n0.cross(axis).dot(*x) < 0.0 || axis.cross(n1).dot(*x) < 0.0 {
                    continue; // the edge is not the hull's furthest point that way
                }
                let d = axis.dot(p - u);
                if d > way + PREFER {
                    (way, edge) = (d, Some((axis, u, v)));
                }
            }
        }
        if let Some((axis, u, v)) = edge {
            let (s, t) = closest_segments(p, q, u, v);
            return Some(Touch::one(axis, way, p + (q - p) * s, u + (v - u) * t));
        }
        return flat(best).or_else(|| {
            let n = faces.normals[best];
            let x = if n.dot(p) < n.dot(q) { p } else { q };
            Some(Touch::one(n, out, x, x - n * out))
        });
    }
    // Apart: the nearest of an end over a face and the segment along an edge.
    let mut near = (Real::INFINITY, p, p);
    for x in [p, q] {
        for f in 0..faces.normals.len() {
            let d = faces.normals[f].dot(x) - faces.planes[f];
            if d > 0.0 && d < near.0 && over_face(x, x, points, faces, f).is_some() {
                near = (d, x, x - faces.normals[f] * d);
            }
        }
        if !long {
            break;
        }
    }
    for e in edges.chunks_exact(4) {
        let (u, v) = (points[e[0] as usize], points[e[1] as usize]);
        let (s, t) = if long { closest_segments(p, q, u, v) } else { (0.0, closest_on_segment(p, u, v)) };
        let (x, y) = (p + (q - p) * s, u + (v - u) * t);
        let d = (x - y).length();
        if d < near.0 {
            near = (d, x, y);
        }
    }
    let (d, x, y) = near;
    if !(d > 1e-9) {
        return flat(best).or(Some(Touch::one(faces.normals[best], d, x, y)));
    }
    let normal = (x - y) / d;
    if long {
        if let Some(f) = (0..faces.normals.len()).find(|&f| faces.normals[f].dot(normal) > FLAT) {
            if let Some(t) = flat(f) {
                return Some(t);
            }
        }
    }
    Some(Touch::one(normal, d, x, y))
}

/// The face of `f` that has all of `points`, moved by `by`, furthest in front of it, and how far.
/// `None` when that is more than `reach`.
fn best_face(f: &Faces, shift: Vec3, points: &[Vec3], by: Vec3, reach: Real) -> Option<(Real, usize)> {
    let mut best = (Real::NEG_INFINITY, 0);
    for (k, n) in f.normals.iter().enumerate() {
        let mut low = Real::INFINITY;
        for p in points {
            low = low.min(n.dot(*p));
        }
        let d = low + n.dot(by - shift) - f.planes[k];
        if d > reach {
            return None;
        }
        if d > best.0 {
            best = (d, k);
        }
    }
    Some(best)
}

fn hull_hull(a: &[Vec3], fa: &Faces, b: &[Vec3], fb: &Faces, by: Vec3, reach: Real, keep: Real) -> Option<Touch> {
    let (da, ka) = best_face(fa, by, b, Vec3::ZERO, reach)?;
    let (db, kb) = best_face(fb, Vec3::ZERO, a, by, reach)?;
    let face_way = da.max(db);
    let mut way = face_way + PREFER;
    let mut edge = None;
    // Edge pairs that meet on the sphere of normals are the only ones that can be the way out.
    for (ea, xa) in fa.hull.edges.chunks_exact(4).zip(fa.cross) {
        let (a0, a1) = (fa.normals[ea[2] as usize], fa.normals[ea[3] as usize]);
        for (eb, xb) in fb.hull.edges.chunks_exact(4).zip(fb.cross) {
            let (b0, b1) = (-fb.normals[eb[2] as usize], -fb.normals[eb[3] as usize]);
            let (p0, p1) = (b0.dot(*xa), b1.dot(*xa));
            if p0 * p1 >= 0.0 {
                continue;
            }
            let (q0, q1) = (a0.dot(*xb), a1.dot(*xb));
            if q0 * q1 >= 0.0 {
                continue;
            }
            // The two arcs' great circles cross at `xa × xb` or its opposite: both arcs must reach
            // the same one.
            let dir = xa.cross(*xb);
            let len = dir.length();
            if !(len > 1e-6 * xa.length() * xb.length()) {
                continue;
            }
            let n = if dir.dot(a0 + a1) < 0.0 { dir / -len } else { dir / len };
            if n.dot(b0 + b1) <= 0.0 {
                continue;
            }
            let d = n.dot(b[eb[0] as usize] - a[ea[0] as usize] - by);
            if d > reach {
                return None;
            }
            if d > way {
                way = d;
                edge = Some((n, ea, eb));
            }
        }
    }
    if let Some((n, ea, eb)) = edge {
        let (a0, a1) = (a[ea[0] as usize] + by, a[ea[1] as usize] + by);
        let (b0, b1) = (b[eb[0] as usize], b[eb[1] as usize]);
        let (s, t) = closest_segments(a0, a1, b0, b1);
        return Some(Touch::one(-n, way, a0 + (a1 - a0) * s, b0 + (b1 - b0) * t));
    }
    if da > db + PREFER {
        Some(face_touch(a, by, fa, ka, b, Vec3::ZERO, fb, da, keep).swapped())
    } else {
        Some(face_touch(b, Vec3::ZERO, fb, kb, a, by, fa, db, keep))
    }
}

/// Hull `r`'s face `k` against hull `i`: `i`'s most facing face cut to the prism over `k`. The
/// result has `i` as its first side.
#[allow(clippy::too_many_arguments)]
fn face_touch(r: &[Vec3], r_by: Vec3, fr: &Faces, k: usize, i: &[Vec3], i_by: Vec3, fi: &Faces, way: Real, keep: Real) -> Touch {
    let n = fr.normals[k];
    let plane = fr.planes[k] + n.dot(r_by);
    let mut facing = (Real::INFINITY, 0);
    for (f, m) in fi.normals.iter().enumerate() {
        let d = m.dot(n);
        if d < facing.0 {
            facing = (d, f);
        }
    }
    let mut poly: Vec<Vec3> = face(fi.hull, facing.1).iter().map(|&c| i[c as usize] + i_by).collect();
    let mut next = Vec::with_capacity(poly.len() + 8);
    let c = face(fr.hull, k);
    for e in 0..c.len() {
        let (u, v) = (r[c[e] as usize] + r_by, r[c[(e + 1) % c.len()] as usize] + r_by);
        let side = (v - u).cross(n);
        next.clear();
        for j in 0..poly.len() {
            let (x, y) = (poly[j], poly[(j + 1) % poly.len()]);
            let (dx, dy) = (side.dot(x - u), side.dot(y - u));
            if dx <= 0.0 {
                next.push(x);
            }
            if (dx < 0.0 && dy > 0.0) || (dx > 0.0 && dy < 0.0) {
                next.push(x + (y - x) * (dx / (dx - dy)));
            }
        }
        std::mem::swap(&mut poly, &mut next);
    }
    let gap = |x: Vec3| n.dot(x) - plane;
    let low = poly.iter().fold(Real::INFINITY, |m, &x| m.min(gap(x)));
    poly.retain(|&x| gap(x) <= low + keep);
    if poly.is_empty() {
        // Corner against corner, past each other's faces: the nearest corner alone.
        let mut x = i[0] + i_by;
        for &p in i {
            if gap(p + i_by) < gap(x) {
                x = p + i_by;
            }
        }
        return Touch::one(n, way, x, x - n * gap(x));
    }
    reduce(&mut poly, n, &gap);
    let mut out = Touch::one(n, low, Vec3::ZERO, Vec3::ZERO);
    out.count = poly.len();
    for (slot, &x) in out.points.iter_mut().zip(&poly) {
        *slot = (x, x - n * gap(x));
    }
    out
}

/// Keeps the [`MAX_POINTS`] points that hold most: the deepest, the one furthest from it, and the
/// two that span the most area either side of the line between them.
fn reduce(poly: &mut Vec<Vec3>, n: Vec3, gap: &dyn Fn(Vec3) -> Real) {
    if poly.len() <= MAX_POINTS {
        return;
    }
    let pick = |score: &dyn Fn(Vec3) -> Real| {
        let mut best = 0;
        for k in 1..poly.len() {
            if score(poly[k]) > score(poly[best]) {
                best = k;
            }
        }
        best
    };
    let a = pick(&|x| -gap(x));
    let pa = poly[a];
    let b = pick(&|x| (x - pa).length_squared());
    let across = (poly[b] - pa).cross(n);
    let c = pick(&|x| (x - pa).dot(across));
    let d = pick(&|x| -(x - pa).dot(across));
    let mut keep = vec![a, b, c, d];
    keep.sort_unstable();
    keep.dedup();
    *poly = keep.into_iter().map(|k| poly[k]).collect();
}

/// The volume under the plane `up · p = level`, and its centre, of the hull `points`.
pub fn volume_under(points: &[Vec3], hull: &Hull, up: Vec3, level: Real) -> (Real, Vec3) {
    // Tetrahedra from a point on the plane: the cut itself then adds nothing.
    let o = points[0] + up * (level - up.dot(points[0]));
    let (mut six, mut moment) = (0.0 as Real, Vec3::ZERO);
    let mut poly = Vec::new();
    for f in 0..hull.normals.len() {
        let c = face(hull, f);
        poly.clear();
        for k in 0..c.len() {
            let (x, y) = (points[c[k] as usize] - o, points[c[(k + 1) % c.len()] as usize] - o);
            let (dx, dy) = (up.dot(x), up.dot(y));
            if dx <= 0.0 {
                poly.push(x);
            }
            if (dx < 0.0 && dy > 0.0) || (dx > 0.0 && dy < 0.0) {
                poly.push(x + (y - x) * (dx / (dx - dy)));
            }
        }
        for k in 1..poly.len().max(2) - 1 {
            let det = poly[0].dot(poly[k].cross(poly[k + 1]));
            six += det;
            moment = moment + (poly[0] + poly[k] + poly[k + 1]) * (det / 24.0);
        }
    }
    let volume = six / 6.0;
    if volume > 0.0 { (volume, o + moment / volume) } else { (0.0, o) }
}
