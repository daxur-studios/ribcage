//! Standing convex solids in a local ruin. Static vertices need no world
//! nodes. Fixed geometry and the unique axes of each loose piece are
//! compiled once per failure wave. The regular solver does all response.
use crate::body::NO_BODY;
use crate::island::Island;
use crate::real::{Real, Vec3};
use crate::world::World;
use crate::STEP_SECONDS;
pub mod debris;
mod rest;

const GROUP: usize = 8;

#[derive(Default)]
pub struct Scene {
    fixed: Vec<Solid>,
    groups: Vec<Bounds>,
    pub(crate) scratch: Vec<Island>,
    moving: Vec<Option<Shape>>, // keyed by first world node of a rigid piece
    // Only shared city plots participate. Contacts supported by a
    // building are invalidated when its boundary changes.
    rest: Vec<rest::Rest>,
}

struct Solid {
    points: Vec<Vec3>,
    bounds: Bounds,
    axes: Axes,
}

struct Shape {
    count: usize,
    axes: Axes, // body frame
    loose: debris::Proxy,
}

#[derive(Default)]
struct Axes {
    faces: Vec<Vec3>,
    edges: Vec<Vec3>,
}

#[derive(Clone, Copy)]
struct Bounds(Vec3, Vec3);

impl Bounds {
    fn of(points: &[Vec3]) -> Self {
        let mut a = points[0];
        let mut b = a;
        for p in &points[1..] {
            if p.x < a.x {
                a.x = p.x
            }
            if p.y < a.y {
                a.y = p.y
            }
            if p.z < a.z {
                a.z = p.z
            }
            if p.x > b.x {
                b.x = p.x
            }
            if p.y > b.y {
                b.y = p.y
            }
            if p.z > b.z {
                b.z = p.z
            }
        }
        Self(a, b)
    }

    #[inline]
    fn near(&self, other: &Bounds, margin: Real) -> bool {
        // The loose-piece sweep already rejected most misses along x.
        self.0.z - other.1.z <= margin
            && other.0.z - self.1.z <= margin
            && self.0.x - other.1.x <= margin
            && other.0.x - self.1.x <= margin
            && self.0.y - other.1.y <= margin
            && other.0.y - self.1.y <= margin
    }

    fn gap(&self, other: &Bounds) -> Real {
        let a = self.0 - other.1;
        let b = other.0 - self.1;
        // Same finite-coordinate assumption as span().
        let mut gap = a.x;
        for d in [a.y, a.z, b.x, b.y, b.z] {
            if d > gap {
                gap = d;
            }
        }
        gap
    }
}

fn axis(axes: &mut Vec<Vec3>, v: Vec3) {
    let len = v.length();
    if len > 1e-10 {
        let n = v / len;
        if axes.iter().all(|a| a.dot(n).abs() < 1.0 - 1e-10) {
            axes.push(n);
        }
    }
}

// Finite geometry. Direct comparisons avoid a pair of Wasm min/max
// NaN-handling calls per vertex per axis.
#[inline]
fn span(points: &[Vec3], n: Vec3) -> (Real, Real) {
    let mut lo = n.dot(points[0]);
    let mut hi = lo;
    for &p in &points[1..] {
        let d = n.dot(p);
        if d < lo {
            lo = d
        }
        if d > hi {
            hi = d
        }
    }
    (lo, hi)
}

struct Plane {
    normal: Vec3,
    offset: Real,
    gap: Real,
}

/// Only fast, closing riders of a falling piece. The solver may apply
/// zero impulse to any of these (the broad phase includes a margin).
#[derive(Default)]
pub struct Landings(Vec<(u32, usize, usize, Real)>);

impl Landings {
    /// Combine all loaded corners of one piece on one fixed shape.
    /// Each row is two u32s (first rider, fixed ordinal) and eight f64s
    /// (normal impulse, impulse-weighted speed, position and normal).
    pub fn write(&self, isl: &Island, bytes: &mut Vec<u8>) {
        for patch in self.0.chunk_by(|a, b| a.0 == b.0 && a.1 == b.1) {
            let (first, fixed, c, _) = patch[0];
            let n = isl.contact_normal[c];
            let mut impulse = 0.0;
            let mut work = 0.0;
            let mut point = Vec3::ZERO;
            for &(_, _, k, speed) in patch {
                let j = isl.contact_jn[k].max(0.0);
                let i = isl.contact_node[k] as usize;
                impulse += j;
                work += j * speed;
                point = point + isl.pos[i] * j;
            }
            if impulse <= 0.0 {
                continue;
            }
            let p = point / impulse;
            let offset = isl.contact_offset[c] + isl.radius[isl.contact_node[c] as usize];
            let p = p + n * (offset - n.dot(p));
            bytes.extend(first.to_le_bytes());
            bytes.extend((fixed as u32).to_le_bytes());
            for x in [impulse, work / impulse, p.x, p.y, p.z, n.x, n.y, n.z] {
                bytes.extend(x.to_le_bytes());
            }
        }
    }
}

impl Solid {
    // Separating axis test. In particular a long diagonal splinter can
    // miss a corner even when every face projection overlaps.
    fn contact(&self, points: &[Vec3], axes: &Axes, margin: Real) -> Option<Plane> {
        separating_plane(&self.axes, axes, margin, |n| {
            (span(&self.points, n), span(points, n))
        })
    }
}

fn separating_plane(
    left: &Axes,
    right: &Axes,
    margin: Real,
    spans: impl Fn(Vec3) -> ((Real, Real), (Real, Real)),
) -> Option<Plane> {
    let mut best = Plane {
        normal: Vec3::ZERO,
        offset: 0.0,
        gap: Real::NEG_INFINITY,
    };
    let mut test = |n: Vec3| {
        let ((lo, hi), (a, b)) = spans(n);
        if a - hi > margin || lo - b > margin {
            return false;
        }
        if a - hi > best.gap {
            best = Plane {
                normal: n,
                offset: hi,
                gap: a - hi,
            };
        }
        if lo - b > best.gap {
            best = Plane {
                normal: -n,
                offset: -lo,
                gap: lo - b,
            };
        }
        true
    };
    for &n in left.faces.iter().chain(&right.faces) {
        if !test(n) {
            return None;
        }
    }
    for &a in &left.edges {
        for &b in &right.edges {
            let c = a.cross(b);
            let len = c.length();
            if len > 1e-7 && !test(c / len) {
                return None;
            }
        }
    }
    Some(best)
}

impl Scene {
    /// Repeated little-endian u32 records: first node, vertex count, face
    /// count, then each loop's length and zero-based local vertex indices.
    /// A first node of u32::MAX embeds fixed xyz triples immediately after
    /// the three header words, two words per coordinate (low word first).
    pub fn read(world: &World, bytes: &[u8]) -> Option<Self> {
        if bytes.len() % 4 != 0 {
            return None;
        }
        let mut data = bytes
            .chunks_exact(4)
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize);
        let mut scene = Self::default();
        while let Some(first) = data.next() {
            let count = data.next()?;
            let faces = data.next()?;
            if !(4..=64).contains(&count) || !(4..=64).contains(&faces) {
                return None;
            }
            let mut fixed = Vec::new();
            let (body, points) = if first == u32::MAX as usize {
                let mut coord = || {
                    let low = data.next()? as u64;
                    Some(Real::from_bits(low | ((data.next()? as u64) << 32)))
                };
                fixed.reserve(count);
                for _ in 0..count {
                    let p = Vec3::new(coord()?, coord()?, coord()?);
                    if !p.is_finite() {
                        return None;
                    }
                    fixed.push(p);
                }
                (NO_BODY, fixed.as_slice())
            } else {
                let end = first.checked_add(count)?;
                if end > world.pos.len() {
                    return None;
                }
                let body = world.node_body[first];
                if (first..end).any(|i| {
                    !world.node_alive(i as u32)
                        || world.node_body[i] != body
                        || (body == NO_BODY && world.inv_mass[i] != 0.0)
                }) {
                    return None;
                }
                let positions = if body == NO_BODY {
                    &world.pos
                } else {
                    &world.node_offset
                };
                (body, &positions[first..end])
            };
            let mut axes = Axes::default();
            for _ in 0..faces {
                let len = data.next()?;
                if !(3..=count).contains(&len) {
                    return None;
                }
                let a = *points.get(data.next()?)?;
                let mut b = *points.get(data.next()?)?;
                axis(&mut axes.edges, b - a);
                for _ in 2..len {
                    let c = *points.get(data.next()?)?;
                    axis(&mut axes.faces, (b - a).cross(c - a));
                    axis(&mut axes.edges, c - b);
                    b = c;
                }
                axis(&mut axes.edges, a - b);
            }
            if axes.faces.len() < 3 {
                return None;
            }
            if body == NO_BODY {
                let bounds = Bounds::of(points);
                scene.fixed.push(Solid {
                    points: if fixed.is_empty() {
                        points.to_vec()
                    } else {
                        fixed
                    },
                    bounds,
                    axes,
                });
            } else {
                if first >= scene.moving.len() {
                    scene.moving.resize_with(first + 1, || None);
                }
                let loose = debris::Proxy::of(points, &axes);
                scene.moving[first] = Some(Shape { count, axes, loose });
            }
        }
        // Adjacent records usually belong to the same building or street.
        // Cull whole runs but visit the survivors in original contact order.
        for chunk in scene.fixed.chunks(GROUP) {
            let mut endpoints = [Vec3::ZERO; 2 * GROUP];
            for (i, solid) in chunk.iter().enumerate() {
                endpoints[2 * i] = solid.bounds.0;
                endpoints[2 * i + 1] = solid.bounds.1;
            }
            scene.groups.push(Bounds::of(&endpoints[..2 * chunk.len()]));
        }
        Some(scene)
    }

    fn nearby(&self, bounds: Bounds, margin: Real) -> impl Iterator<Item = (usize, &Solid)> {
        self.groups.iter().enumerate()
            .filter(move |(_, group)| bounds.near(group, margin))
            .flat_map(|(g, _)| {
                let start = g * GROUP;
                self.fixed[start..].iter().take(GROUP).enumerate()
                    .map(move |(i, solid)| (start + i, solid))
            })
    }

    pub fn prepare(&self, isl: &mut Island) -> Landings {
        let mut landings = Landings::default();
        if isl.skipped {
            return landings;
        }
        let mut axes = Axes::default();
        let mut pending = Vec::new();
        for (start, &id) in isl.node_world.iter().enumerate() {
            // The spent rock is a free sphere. Keep the radius on this
            // contact so it rolls on top of the surviving roof.
            if !isl.rides(start) && isl.inv_mass[start] > 0.0 {
                let p = isl.pos[start];
                let r = isl.radius[start];
                let margin = r + 0.012 + isl.vel[start].length() * STEP_SECONDS;
                for solid in &self.fixed {
                    if !solid.bounds.near(&Bounds(p, p), margin) {
                        continue;
                    }
                    if let Some(plane) = solid.contact(&[p], &Axes::default(), margin) {
                        pending.push((start, plane.normal, plane.offset + r));
                    }
                }
                continue;
            }
            let Some(Some(shape)) = self.moving.get(id as usize) else {
                continue;
            };
            let end = start + shape.count;
            // All riders of one body are packed in ascending node order.
            if !isl.rides(start)
                || isl.node_world.get(end - 1) != Some(&(id + shape.count as u32 - 1))
            {
                continue;
            }
            let body = isl.node_body[start] as usize;
            let rot = isl.body_rot[body];
            axes.faces.clear();
            axes.edges.clear();
            let points = &isl.pos[start..end];
            let bounds = Bounds::of(points);
            let speed = isl.vel[start..end]
                .iter()
                .map(|v| v.length_squared())
                .fold(0.0, Real::max)
                .sqrt();
            // A new piece is launched by this step's force. Its last
            // velocity is still zero, even across a narrow fracture gap.
            let launch = isl.body_force[body].length() * isl.body_inv_mass[body] * STEP_SECONDS;
            let margin = 0.012 + (speed + launch) * STEP_SECONDS;
            for (fixed, solid) in self.nearby(bounds, margin) {
                if !bounds.near(&solid.bounds, margin) {
                    continue;
                }
                if axes.faces.is_empty() {
                    axes.faces.extend(shape.axes.faces.iter().map(|&v| rot.rotate(v)));
                    axes.edges.extend(shape.axes.edges.iter().map(|&v| rot.rotate(v)));
                }
                let Some(plane) = solid.contact(points, &axes, margin) else {
                    continue;
                };
                // Use only the contact patch. A roof can overhang a narrow
                // wall. Holding its far corners against an infinite plane
                // would prevent it tipping off. For an edge crossing with no
                // vertex in the patch, use the closest supporting rider.
                let mut nearest = None;
                let mut best = Real::INFINITY;
                let before = pending.len();
                for (j, &point) in points.iter().enumerate() {
                    let gap = plane.normal.dot(point) - plane.offset;
                    if gap > plane.gap + margin {
                        continue;
                    }
                    let distance = solid.bounds.gap(&Bounds(point, point));
                    if distance < best {
                        best = distance;
                        nearest = Some(start + j);
                    }
                    // Once embedded, constrain the whole supporting edge.
                    // A lone rider inside the patch lets the far end rotate
                    // through a thin obstacle and keeps deepening the overlap.
                    if distance > margin && plane.gap >= -0.004 {
                        continue;
                    }
                    pending.push((start + j, plane.normal, plane.offset));
                }
                if before == pending.len() {
                    if let Some(i) = nearest {
                        pending.push((i, plane.normal, plane.offset));
                    }
                }
                // A resting load, a scrape and the recovery of an overlap
                // are not new blows. Sample speed before the solve stops it.
                if plane.normal.y > 0.35 && speed > 2.5 {
                    for (k, &(i, n, _)) in pending[before..].iter().enumerate() {
                        let v = isl.vel[i];
                        let closing = -v.dot(n);
                        if v.y < -2.5 && closing > 2.5 {
                            let c = isl.contact_node.len() + before + k;
                            landings.0.push((id, fixed, c, closing));
                        }
                    }
                }
            }
        }
        // The normal ground solver handles friction and capped recovery.
        // Cancel the node radius on the actual boundary.
        for (i, n, d) in pending {
            isl.contact_node.push(i as u32);
            isl.contact_normal.push(n);
            isl.contact_offset.push(d - isl.radius[i]);
            isl.contact_material.push(0);
        }
        landings
    }
}
