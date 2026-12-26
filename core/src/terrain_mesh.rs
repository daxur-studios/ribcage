//! Ground replacement for flat maps and planets. One tree serves all features of an island.
use crate::real::{Real, Vec3};
use crate::static_mesh::{Scratch, Shape, Volume};
use crate::terrain::{Ground, Plane};

// For boundaries cut from continuous ground. Bound the allowed
// height error and change in slope independently.
const JOIN: Real = 0.001;
fn matches(legacy: Plane, q: Vec3, normal: Vec3) -> bool {
    legacy.normal.dot(normal) > 1.0 - 1e-9 && legacy.distance(q).abs() < JOIN
}

pub(crate) struct Site<'a> {
    pub mesh: &'a Volume,
    pub origin: Vec3,
    pub scratch: Scratch,
    ground: Ground<'a>,
}
impl<'a> Site<'a> {
    pub fn from(ground: Ground<'a>) -> Option<Self> {
        let (mesh, centre) = match ground {
            Ground::Planet(p) => (p.ground.volume.as_deref()?, p.centre),
            Ground::Flat(t) => (t.volume.as_deref()?, Vec3::ZERO),
            Ground::Sphere(_) => return None,
        };
        Some(Self {
            mesh,
            origin: centre + mesh.anchor,
            scratch: Scratch::default(),
            ground,
        })
    }
    // Keep a nearer, uncovered height field. A point below it but inside a
    // replacement must see the tunnel floor, never the surface over its head.
    pub fn sample(&self, p: Vec3, ordinary: Real) -> Option<[Real; 6]> {
        let (down, height) = match self.ground {
            Ground::Planet(g) => {
                let d = g.centre - p;
                if d.length() == 0.0 {
                    return None;
                }
                (d / d.length(), d.length() - g.radius)
            }
            _ => (Vec3::new(0.0, -1.0, 0.0), p.y),
        };
        let gap = height - ordinary;
        let covered = self.owns(p + down * gap);
        let span = self.mesh.bounds.1 - self.mesh.bounds.0;
        let limit = (p - self.origin).length() + span.length();
        if let Some((d, _, plane)) = self.mesh.ray(p - self.origin, down, limit) {
            if !covered && gap >= 0.0 && gap < d {
                return None;
            }
            let n = plane.normal;
            return Some([
                n.x,
                n.y,
                n.z,
                plane.offset + n.dot(self.origin),
                crate::terrain::ROCK as Real,
                height - d,
            ]);
        }
        (covered || (self.owns(p) && gap < 0.0)).then_some([Real::NAN; 6])
    }

    pub fn owns(&self, p: Vec3) -> bool {
        self.mesh.bounds.contains(p - self.origin)
    }
    pub fn inside(&self, p: Vec3, r: Real) -> bool {
        let d = Vec3::new(r, r, r);
        self.owns(p - d) && self.owns(p + d)
    }
    // Wheel tread depends on the normal. At the join the radial tread
    // can lie a few micrometres inside while the flat tread lies outside
    // (or vice versa). Prefer an actual local match. In its absence allow
    // fallback only if a short probe confirms a continuous floor.
    pub fn wheel_covered(&self, tread: Vec3, legacy: Plane) -> bool {
        if self.inside(tread, JOIN) {
            return true;
        }
        let covered = self.owns(tread);
        let foot = tread - legacy.normal * legacy.distance(tread);
        for h in &self.scratch.hits {
            if matches(h.plane, foot - self.origin, legacy.normal) {
                return true;
            }
        }
        if !covered {
            return false;
        }
        let start = foot - self.origin + legacy.normal * JOIN;
        !self
            .mesh
            .ray(start, -legacy.normal, 2.0 * JOIN)
            .is_some_and(|(d, _, plane)| {
                matches(
                    legacy,
                    self.origin + start - legacy.normal * d,
                    plane.normal,
                )
            })
    }
    // The ordinary path uses one sample per beam. Prefer its midpoint.
    // If covered, sample halfway along the deeper exposed span. Don't
    // reapply an endpoint node's own constraint as a beam constraint.
    fn outside(&self, a: Vec3, b: Vec3, r: Real) -> Option<Real> {
        let mid = (a + b) * 0.5;
        if self.inside(a, r) && (a == b || self.inside(b, r)) {
            return None;
        }
        let foot = |p: Vec3| p - self.ground.plane_at(p).normal * r;
        let start = foot(mid);
        if !self.owns(start) {
            return Some(0.5);
        }
        if a == b {
            return None;
        }
        let p = start - self.origin;
        let crate::static_mesh::Bounds(lo, hi) = self.mesh.bounds;
        [a, b]
            .into_iter()
            .enumerate()
            .filter_map(|(i, end)| {
                let d = foot(end) - start;
                let mut exit: Real = 1.0;
                for (x, v, l, h) in [
                    (p.x, d.x, lo.x, hi.x),
                    (p.y, d.y, lo.y, hi.y),
                    (p.z, d.z, lo.z, hi.z),
                ] {
                    if v > 0.0 {
                        exit = exit.min((h - x) / v);
                    }
                    if v < 0.0 {
                        exit = exit.min((l - x) / v);
                    }
                }
                if exit >= 1.0 {
                    return None;
                }
                let t = if i == 0 {
                    0.25 * (1.0 - exit)
                } else {
                    0.75 + 0.25 * exit
                };
                let q = a + (b - a) * t;
                let plane = self.ground.plane_at(q);
                (!self.owns(q - plane.normal * r)).then(|| (plane.distance(q), t))
            })
            .min_by(|x, y| x.0.total_cmp(&y.0))
            .map(|(_, t)| t)
    }
    pub fn visit(
        &mut self,
        a: Vec3,
        b: Vec3,
        radius: Real,
        margin: Real,
        wheel: bool,
        mut emit: impl FnMut(Plane, Real),
    ) -> Option<Real> {
        let shape = Shape {
            a: a - self.origin,
            b: b - self.origin,
            radius,
            wheel,
        };
        self.mesh.contacts(shape, margin, &mut self.scratch);
        let mut outside = if wheel {
            None
        } else {
            self.outside(a, b, radius)
        };
        for hit in &self.scratch.hits {
            // At a matching join the artificial lip must not push sideways.
            // Compare the original face, not the rounded edge's push normal.
            // Keep sharp edges, real steps and separate levels independent.
            if let Some(t) = outside {
                let q = a + (b - a) * hit.t - hit.plane.normal * hit.d;
                let legacy = self.ground.plane_at(q);
                if matches(legacy, q, hit.face_normal) {
                    if t == 0.5
                        && !self.inside(q, 1e-7)
                        && legacy.distance((a + b) * 0.5) < radius + margin
                    {
                        continue;
                    }
                    if t != 0.5 && hit.t == 0.5 {
                        outside = None;
                    }
                }
            }
            let mut plane = hit.plane;
            plane.offset += plane.normal.dot(self.origin);
            emit(plane, hit.t);
        }
        outside
    }
}

impl crate::world::World {
    pub(crate) fn activate_terrain_mesh(&mut self, next: Option<Box<Volume>>) -> bool {
        let slot = if let Some(t) = &mut self.terrain {
            &mut t.volume
        } else if let (Some(_), Some(g)) = (&self.planet, &mut self.planet_ground) {
            &mut g.volume
        } else {
            return false;
        };
        if slot.is_none() && next.is_none() {
            return true;
        }
        *slot = next;
        // Terrain changes are infrequent. Conservatively refresh existing support
        // and invalidate cached ground forces, including parked shape-only bodies.
        if self.park.on {
            self.park.wake_all = crate::park::WAKE_COMMAND;
            self.park.crossings = None;
        }
        for s in &mut self.shapes {
            s.parked = false;
            s.still = 0;
        }
        self.solids
            .contacts
            .retain(|c| c.soil == crate::solid_contact::NO_SOIL);
        true
    }
}

#[cfg(test)]
#[path = "terrain_mesh_tests.rs"]
mod tests;
