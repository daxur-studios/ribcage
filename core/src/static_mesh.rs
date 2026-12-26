//! Immutable triangle tree for the active terrain site (031.4 / 037.1).
//! All geometry is anchor-local. Only the final plane offset enters world space.
use crate::collide::closest_segments;
use crate::real::{Real, Vec3};
use crate::sim::{mix, mix_vec, FNV_OFFSET};
use crate::terrain::Plane;
use crate::wheel::wheel_frame;

const EPS: Real = 1e-9;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Bounds(pub Vec3, pub Vec3);

impl Bounds {
    fn span(a: Vec3, b: Vec3) -> Self {
        Self(
            Vec3::new(a.x.min(b.x), a.y.min(b.y), a.z.min(b.z)),
            Vec3::new(a.x.max(b.x), a.y.max(b.y), a.z.max(b.z)),
        )
    }
    fn union(self, b: Self) -> Self {
        Self(Self::span(self.0, b.0).0, Self::span(self.1, b.1).1)
    }
    fn expand(self, r: Real) -> Self {
        let d = Vec3::new(r, r, r);
        Self(self.0 - d, self.1 + d)
    }
    pub fn contains(self, p: Vec3) -> bool {
        let Self(a, b) = self;
        a.x <= p.x && a.y <= p.y && a.z <= p.z && p.x <= b.x && p.y <= b.y && p.z <= b.z
    }
    fn intersects(self, other: Self) -> bool {
        let Self(a, b) = self;
        let Self(c, d) = other;
        a.x <= d.x && a.y <= d.y && a.z <= d.z && c.x <= b.x && c.y <= b.y && c.z <= b.z
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Face {
    key: u32,
    v: [Vec3; 3],
    plane: Plane,
    active: [bool; 3],
}
impl Face {
    fn bounds(&self) -> Bounds {
        Bounds::span(self.v[0], self.v[1]).union(Bounds(self.v[2], self.v[2]))
    }
    // Clip the segment projected on the face to its three inward half spaces.
    fn interval(&self, a: Vec3, b: Vec3) -> Option<(Real, Real)> {
        let (mut lo, mut hi): (Real, Real) = (0.0, 1.0);
        for i in 0..3 {
            let p = self.v[i];
            let inward = self.plane.normal.cross(self.v[(i + 1) % 3] - p);
            let da = inward.dot(a - p);
            let db = inward.dot(b - p);
            if da < -EPS && db < -EPS {
                return None;
            }
            if da < -EPS {
                lo = lo.max(da / (da - db));
            }
            if db < -EPS {
                hi = hi.min(da / (da - db));
            }
        }
        (lo <= hi).then_some((lo, hi))
    }
    fn capsule(&self, a: Vec3, b: Vec3, reach: Real) -> Option<Hit> {
        let da = self.plane.distance(a);
        let db = self.plane.distance(b);
        if da.max(db) < -EPS || da.min(db) > reach {
            return None;
        }
        if let Some((lo, hi)) = self.interval(a, b) {
            // When parallel use the point nearest the middle, independent of triangulation.
            let t = if (db - da).abs() < EPS {
                (0.5 as Real).clamp(lo, hi)
            } else {
                (da / (da - db)).clamp(lo, hi)
            };
            let d = da + (db - da) * t;
            if d >= -EPS && d <= reach {
                return Some(Hit {
                    plane: self.plane,
                    face_normal: self.plane.normal,
                    t,
                    d,
                    key: self.key,
                });
            }
        }
        let mut best = None;
        for i in 0..3 {
            if !self.active[i] {
                continue;
            }
            let p = self.v[i];
            let q = self.v[(i + 1) % 3];
            let (t, s) = closest_segments(a, b, p, q);
            let edge = p + (q - p) * s;
            let delta = a + (b - a) * t - edge;
            let d = delta.length();
            if d <= EPS || d > reach || self.plane.normal.dot(delta) < -EPS {
                continue;
            }
            // An edge may only push outwards in its own Voronoi region.
            if self.plane.normal.cross(q - p).dot(delta) > EPS {
                continue;
            }
            let normal = delta / d;
            let hit = Hit {
                face_normal: self.plane.normal,
                plane: Plane {
                    normal,
                    offset: normal.dot(edge),
                },
                t,
                d,
                key: self.key,
            };
            if best.is_none_or(|old: Hit| d < old.d) {
                best = Some(hit);
            }
        }
        best
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Hit {
    pub plane: Plane,
    pub face_normal: Vec3,
    pub t: Real,
    pub d: Real,
    pub key: u32,
}

#[derive(Clone, Debug, PartialEq)]
struct Branch {
    bounds: Bounds,
    // Preorder traversal skips this whole subtree on a miss.
    end: usize,
    leaf: Option<usize>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Volume {
    pub anchor: Vec3,
    pub bounds: Bounds,
    pub fingerprint: u64,
    faces: Vec<Face>,
    tree: Vec<Branch>,
}

fn build(tree: &mut Vec<Branch>, faces: &mut [Face], start: usize) {
    let bounds = faces
        .iter()
        .map(Face::bounds)
        .reduce(Bounds::union)
        .unwrap();
    let here = tree.len();
    tree.push(Branch {
        bounds,
        end: here + 1,
        leaf: None,
    });
    if faces.len() == 1 {
        tree[here].leaf = Some(start);
        return;
    }
    let d = bounds.1 - bounds.0;
    let coord = |f: &Face| {
        let c = f.v[0] + f.v[1] + f.v[2];
        if d.x >= d.y && d.x >= d.z {
            c.x
        } else if d.y >= d.z {
            c.y
        } else {
            c.z
        }
    };
    let mid = faces.len() / 2;
    // Only the two memberships matter. Unique keys break centroid ties so
    // every recursive split has the same faces as the full-sort reference.
    faces.select_nth_unstable_by(mid, |a, b| {
        coord(a).total_cmp(&coord(b)).then(a.key.cmp(&b.key))
    });
    let (l, r) = faces.split_at_mut(mid);
    build(tree, l, start);
    build(tree, r, start + mid);
    tree[here].end = tree.len();
}

impl Volume {
    pub fn new(anchor: Vec3, bounds: Bounds, mut input: Vec<(u32, [Vec3; 3])>) -> Option<Self> {
        if input.len() > 32 * 512
            || !anchor.is_finite()
            || !bounds.0.is_finite()
            || !bounds.1.is_finite()
            || !bounds.contains(bounds.0)
        {
            return None;
        }
        input.sort_by_key(|f| f.0);
        let mut fingerprint = FNV_OFFSET;
        for v in [bounds.0, bounds.1] {
            mix_vec(&mut fingerprint, v);
        }
        let mut faces: Vec<Face> = Vec::with_capacity(input.len());
        for (key, v) in input {
            if faces.last().is_some_and(|f| f.key == key)
                || v.iter().any(|&p| !p.is_finite() || !bounds.contains(p))
            {
                return None;
            }
            let n = (v[1] - v[0]).cross(v[2] - v[0]);
            let len = n.length();
            if !len.is_finite() || len < EPS {
                return None;
            }
            let normal = n / len;
            {
                mix(&mut fingerprint, key as u64);
                for p in v {
                    mix_vec(&mut fingerprint, p);
                }
            }
            faces.push(Face {
                key,
                v,
                plane: Plane {
                    normal,
                    offset: normal.dot(v[0]),
                },
                active: [true; 3],
            });
        }
        weld(&mut faces);
        let mut tree = Vec::with_capacity(2 * faces.len());
        if !faces.is_empty() {
            build(&mut tree, &mut faces, 0);
        }
        Some(Self {
            anchor,
            bounds,
            fingerprint,
            faces,
            tree,
        })
    }

    pub fn encode(&self, out: &mut Vec<u8>) {
        let mut coords = |v: Vec3| {
            for n in [v.x, v.y, v.z] {
                out.extend_from_slice(&n.to_le_bytes());
            }
        };
        for v in [self.anchor, self.bounds.0, self.bounds.1] {
            coords(v);
        }
        // The input order is the stable face key. Tree order is a derived cache.
        let mut order: Vec<_> = self.faces.iter().collect();
        order.sort_unstable_by_key(|f| f.key);
        for f in order {
            for v in f.v {
                coords(v);
            }
        }
    }

    pub fn decode(data: &[u8]) -> Option<Self> {
        const ROW: usize = 9 * 8;
        if data.len() < ROW || data.len() % ROW != 0 || data.len() > (16384 + 1) * ROW {
            return None;
        }
        let mut rows = data.chunks_exact(ROW).map(|row| {
            let mut words = row
                .chunks_exact(8)
                .map(|v| Real::from_le_bytes(v.try_into().unwrap()));
            [(); 3].map(|_| {
                Vec3::new(
                    words.next().unwrap(),
                    words.next().unwrap(),
                    words.next().unwrap(),
                )
            })
        });
        let [anchor, lo, hi] = rows.next()?;
        let bounds = Bounds(lo, hi);
        if lo.x >= hi.x || lo.y >= hi.y || lo.z >= hi.z || !(hi - lo).length().is_finite() {
            return None;
        }
        Self::new(
            anchor,
            bounds,
            rows.enumerate().map(|(k, v)| (k as u32, v)).collect(),
        )
    }

    fn visit(&self, query: Bounds, mut visit: impl FnMut(&Face)) {
        let mut i = 0;
        while i < self.tree.len() {
            let node = &self.tree[i];
            if !node.bounds.intersects(query) {
                i = node.end;
                continue;
            }
            if let Some(k) = node.leaf {
                visit(&self.faces[k]);
            }
            i += 1;
        }
    }

    // Clip active terrain edges against the moving hull, expanded along the face
    // normal by this step's approach. The point on the hull opposite the edge is
    // the first exit from the hull along -normal. Coplanar diagonals are inactive.
    pub fn ledge(
        &self,
        bounds: Bounds,
        centre: Vec3,
        q: crate::maths::Quat,
        hull: &crate::solid::Hull,
        margin: Real,
        mut emit: impl FnMut(Vec3, Plane),
    ) {
        self.visit(bounds, |face| {
            if face.plane.distance(centre) < 0.0 {
                return;
            }
            let n = q.inv_rotate(face.plane.normal);
            for i in 0..3 {
                if !face.active[i] {
                    continue;
                }
                let a = q.inv_rotate(face.v[i] - centre);
                let b = q.inv_rotate(face.v[(i + 1) % 3] - centre);
                let mut lo: Real = 0.0;
                let mut hi: Real = 1.0;
                for (&axis, &h) in hull.normals.iter().zip(&hull.planes) {
                    let d = h + margin * (-axis.dot(n)).max(0.0);
                    let x = axis.dot(a) - d;
                    let y = axis.dot(b) - d;
                    if x > 0.0 && y > 0.0 {
                        hi = -1.0;
                        break;
                    }
                    if x > 0.0 {
                        lo = lo.max(x / (x - y));
                    }
                    if y > 0.0 {
                        hi = hi.min(x / (x - y));
                    }
                }
                if lo > hi {
                    continue;
                }
                let p = a + (b - a) * ((lo + hi) * 0.5);
                let mut depth = Real::INFINITY;
                let mut enter = Real::NEG_INFINITY;
                for (&axis, &h) in hull.normals.iter().zip(&hull.planes) {
                    let dot = -axis.dot(n);
                    if dot > EPS {
                        depth = depth.min((h - axis.dot(p)) / dot);
                    }
                    if dot < -EPS {
                        enter = enter.max((h - axis.dot(p)) / dot);
                    }
                }
                if depth >= -margin && depth >= enter && depth.is_finite() {
                    emit(centre + q.rotate(p - n * depth), face.plane);
                }
            }
        });
    }

    pub fn ray(&self, p: Vec3, dir: Vec3, limit: Real) -> Option<(Real, u32, Plane)> {
        let mut best = None;
        self.visit(Bounds::span(p, p + dir * limit).expand(EPS), |f| {
            let denom = f.plane.normal.dot(dir);
            if denom >= -EPS {
                return;
            }
            let t = -f.plane.distance(p) / denom;
            if t < 0.0 || t > limit {
                return;
            }
            let q = p + dir * t;
            if f.interval(q, q).is_some() && best.is_none_or(|(d, k, _)| (t, f.key) < (d, k)) {
                best = Some((t, f.key, f.plane));
            }
        });
        best
    }

    /// Reuse one scratch list per island. The caller supplies local positions.
    pub fn contacts(&self, shape: Shape, margin: Real, scratch: &mut Scratch) {
        scratch.hits.clear();
        let Shape {
            a,
            b,
            radius,
            wheel,
        } = shape;
        let reach = radius + margin;
        self.visit(Bounds::span(a, b).expand(reach), |face| {
            let hit = if wheel {
                let plane = face.plane;
                let Some((c, p, _, _)) = wheel_frame(a, b, radius, plane.normal) else {
                    return;
                };
                let d = plane.distance(p);
                if plane.distance(c) < -EPS || d > margin || face.interval(p, p).is_none() {
                    return;
                }
                Hit {
                    plane,
                    face_normal: plane.normal,
                    t: 0.5,
                    d,
                    key: face.key,
                }
            } else if radius == 0.0 {
                // A hull corner can start a little inside yesterday's supporting
                // plane. Keep the face normal rather than a diagonal's edge normal.
                let d = face.plane.distance(a);
                if d < -crate::contact::CONTACT_SKIN || d > margin || face.interval(a, a).is_none()
                {
                    return;
                }
                Hit {
                    plane: face.plane,
                    face_normal: face.plane.normal,
                    t: 0.5,
                    d,
                    key: face.key,
                }
            } else {
                let Some(h) = face.capsule(a, b, reach) else {
                    return;
                };
                h
            };
            // One constraint per coincident plane, including on the diagonal.
            if let Some(old) = scratch.hits.iter_mut().find(|h| {
                h.plane.normal.dot(hit.plane.normal) > 1.0 - EPS
                    && (h.plane.offset - hit.plane.offset).abs() < EPS
            }) {
                if (hit.d, (hit.t - 0.5).abs(), hit.key) < (old.d, (old.t - 0.5).abs(), old.key) {
                    *old = hit;
                }
            } else {
                scratch.hits.push(hit);
            }
        });
        scratch.hits.sort_unstable_by_key(|h| h.key);
    }
}

// Match exact shared endpoints across independent vertex tables in O(n log n).
// Sort face input by stable key first. Signed zero is one geometric position.
fn edge(face: &Face, j: usize) -> (([u64; 3], [u64; 3]), bool) {
    let key = |p: Vec3| [p.x, p.y, p.z].map(|x| if x == 0.0 { 0 } else { x.to_bits() });
    let a = key(face.v[j]);
    let b = key(face.v[(j + 1) % 3]);
    ((a.min(b), a.max(b)), a < b)
}

fn weld(faces: &mut [Face]) {
    let mut edges = Vec::with_capacity(3 * faces.len());
    for (i, face) in faces.iter().enumerate() {
        for j in 0..3 {
            let (key, forward) = edge(face, j);
            edges.push((key, forward, i, j));
        }
    }
    edges.sort_unstable();
    for group in edges.chunk_by(|a, b| a.0 == b.0) {
        if let [(_, forward, i, a), (_, backward, j, b)] = group {
            if forward != backward
                && faces[*i].plane.normal.dot(faces[*j].plane.normal) >= 1.0 - EPS
            {
                faces[*i].active[*a] = false;
                faces[*j].active[*b] = false;
            }
        }
    }
}

pub(crate) struct Shape {
    pub a: Vec3,
    pub b: Vec3,
    pub radius: Real,
    pub wheel: bool,
}

#[derive(Default)]
pub(crate) struct Scratch {
    pub hits: Vec<Hit>,
}
