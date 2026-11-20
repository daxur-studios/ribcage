//! Hull triangles, compartments and buoyancy (plan 007, phase 7.5).
//!
//! A **hull triangle** is three live nodes in outward winding (the normal `(b − a) × (c − a)` points
//! out of the body) and the compartment it bounds, or [`NO_COMPARTMENT`] for an open shell (an
//! engine bell). A **compartment** is a rest volume `V_c`. Generators declare both; the assembler
//! checks that a compartment's triangles close. Nodes are stored with their generation, as aero
//! elements are, so a triangle whose node slot was reused is inert.
//!
//! **Buoyancy** ([`apply_buoyancy`]) runs once a step after the air, in ascending triangle order.
//! For each triangle of a compartment:
//!
//! 1. the water plane at the triangle's centroid (height and up normal, [`Water::sample`]);
//! 2. the depth of each vertex below that plane, measured along the plane's normal;
//! 3. the triangle clipped to its submerged part ([`clip`]), a polygon of at most four corners in
//!    barycentric coordinates, fanned into at most two sub-triangles;
//! 4. each sub-triangle gives `F = −ρ g d_c S`, with `S` its outward vector area and `d_c` the mean
//!    depth of its corners (the depth at its centroid, depth being linear);
//! 5. the force goes to the three nodes by the barycentric weights of the sub-triangle's centroid,
//!    through [`World::add_env_force`], so it never trips the force-jump wake.
//!
//! Because the depth is linear, `d_c S` is the exact integral of the pressure over a flat piece
//! for the force; the torque is exact to the piece's own pressure variation, which cancels over a
//! centrally symmetric body (see the phase 7.5 record for the measured figures). A triangle with
//! no compartment gives no buoyancy: an open shell fills with water. Flooding (7.8) will scale the
//! force of a compartment by `1 − flooded`.
//!
//! Only add, subtract, multiply, divide and square root appear here; the water's sin, cos and exp
//! are the core's own.

use crate::real::{Real, Vec3};
use crate::sim::gravity_at;
use crate::water::ITERATIONS;
use crate::world::World;

/// Compartment id of a triangle that bounds none (an open shell).
pub const NO_COMPARTMENT: u32 = u32::MAX;

/// The hull triangles and compartments, as flat arrays (layout rule 3).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Hull {
    pub a: Vec<u32>,
    pub b: Vec<u32>,
    pub c: Vec<u32>,
    /// Generation of each corner node when the triangle was made.
    pub gen: Vec<[u32; 3]>,
    /// Compartment of each triangle, or [`NO_COMPARTMENT`].
    pub compartment: Vec<u32>,
    /// Rest volume of each compartment, m³.
    pub volume: Vec<Real>,
}

impl Hull {
    pub fn is_empty(&self) -> bool {
        self.a.is_empty() && self.volume.is_empty()
    }
}

/// The part of a triangle below the water: up to four corners in barycentric coordinates and their
/// depths, in order round the polygon.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clipped {
    pub count: usize,
    pub bary: [[Real; 3]; 4],
    pub depth: [Real; 4],
}

/// Clips a triangle whose corners lie `d` below the water plane (negative = above) to the part
/// with positive depth. Sutherland–Hodgman against the plane, edges in order `0→1`, `1→2`, `2→0`.
pub fn clip(d: [Real; 3]) -> Clipped {
    let mut out = Clipped {
        count: 0,
        bary: [[0.0; 3]; 4],
        depth: [0.0; 4],
    };
    let unit = |i: usize| {
        let mut u = [0.0; 3];
        u[i] = 1.0;
        u
    };
    for i in 0..3 {
        let j = (i + 1) % 3;
        let (di, dj) = (d[i], d[j]);
        let (ini, inj) = (di > 0.0, dj > 0.0);
        if ini != inj {
            // The edge crosses the plane at t from i to j.
            let t = di / (di - dj);
            let mut u = [0.0; 3];
            u[i] = 1.0 - t;
            u[j] = t;
            out.bary[out.count] = u;
            out.depth[out.count] = 0.0;
            out.count += 1;
        }
        if inj {
            out.bary[out.count] = unit(j);
            out.depth[out.count] = dj;
            out.count += 1;
        }
    }
    out
}

/// One submerged sub-triangle's force and where it goes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Piece {
    pub force: Vec3,
    /// Barycentric weights of the sub-triangle's centroid on the triangle's three nodes.
    pub weight: [Real; 3],
    /// Area of the sub-triangle, m².
    pub area: Real,
}

/// The pieces of one triangle at positions `p`, corner depths `d`, water density `rho` and gravity
/// `g` (positive): zero, one or two.
pub fn pieces(p: [Vec3; 3], d: [Real; 3], rho: Real, g: Real) -> ([Piece; 2], usize) {
    let none = Piece {
        force: Vec3::ZERO,
        weight: [0.0; 3],
        area: 0.0,
    };
    let mut out = [none; 2];
    let poly = clip(d);
    if poly.count < 3 {
        return (out, 0);
    }
    let at = |k: usize| -> Vec3 {
        let u = poly.bary[k];
        p[0] * u[0] + p[1] * u[1] + p[2] * u[2]
    };
    let mut n = 0;
    for k in 1..poly.count - 1 {
        let (q0, q1, q2) = (at(0), at(k), at(k + 1));
        let s = (q1 - q0).cross(q2 - q0) * 0.5;
        let dc = (poly.depth[0] + poly.depth[k] + poly.depth[k + 1]) / 3.0;
        let mut weight = [0.0; 3];
        for i in 0..3 {
            weight[i] = (poly.bary[0][i] + poly.bary[k][i] + poly.bary[k + 1][i]) / 3.0;
        }
        out[n] = Piece {
            force: s * (-(rho * g * dc)),
            weight,
            area: s.length(),
        };
        n += 1;
    }
    (out, n)
}

impl World {
    pub fn compartment_count(&self) -> u32 {
        self.hull.volume.len() as u32
    }

    pub fn hull_tri_count(&self) -> u32 {
        self.hull.a.len() as u32
    }

    /// Adds a compartment of rest volume `volume` (finite, above zero); its index.
    pub fn add_compartment(&mut self, volume: Real) -> Option<u32> {
        if !(volume.is_finite() && volume > 0.0) {
            return None;
        }
        self.hull.volume.push(volume);
        Some(self.hull.volume.len() as u32 - 1)
    }

    /// Adds a hull triangle on three distinct live nodes. `compartment` is an existing compartment
    /// or [`NO_COMPARTMENT`]. `None`, and nothing changed, otherwise.
    pub fn add_hull_tri(&mut self, a: u32, b: u32, c: u32, compartment: u32) -> Option<u32> {
        let ok = |i: u32| i < self.node_count() && self.node_alive(i);
        if !(ok(a) && ok(b) && ok(c)) || a == b || b == c || a == c {
            return None;
        }
        if compartment != NO_COMPARTMENT && compartment >= self.compartment_count() {
            return None;
        }
        let gen = [self.node_gen[a as usize], self.node_gen[b as usize], self.node_gen[c as usize]];
        let h = &mut self.hull;
        h.a.push(a);
        h.b.push(b);
        h.c.push(c);
        h.gen.push(gen);
        h.compartment.push(compartment);
        Some(h.a.len() as u32 - 1)
    }

    /// Whether triangle `t`'s three nodes are the live nodes it was made on.
    pub fn hull_tri_live(&self, t: usize) -> bool {
        let h = &self.hull;
        let n = [h.a[t], h.b[t], h.c[t]];
        (0..3).all(|k| n[k] < self.node_count() && self.node_alive(n[k]) && self.node_gen[n[k] as usize] == h.gen[t][k])
    }

    /// The volume a compartment's triangles enclose now, by the divergence theorem
    /// `V = (1/6) Σ a · (b × c)`, taken about the first triangle's first corner so the sum does
    /// not depend on where the body is. Zero for a compartment with no triangles.
    pub fn compartment_volume(&self, compartment: u32) -> Real {
        let h = &self.hull;
        let mut origin: Option<Vec3> = None;
        let mut v = 0.0;
        for t in 0..h.a.len() {
            if h.compartment[t] != compartment || !self.hull_tri_live(t) {
                continue;
            }
            let o = *origin.get_or_insert(self.pos[h.a[t] as usize]);
            let (a, b, c) = (self.pos[h.a[t] as usize] - o, self.pos[h.b[t] as usize] - o, self.pos[h.c[t] as usize] - o);
            v += a.dot(b.cross(c));
        }
        v / 6.0
    }
}

/// Buoyancy on every compartment triangle, from the positions the step starts with.
pub fn apply_buoyancy(world: &mut World) {
    apply_buoyancy_with(world, ITERATIONS);
}

/// [`apply_buoyancy`] with `iterations` Newton steps in the water sample (the core uses
/// [`ITERATIONS`]; tests pass more to measure what the three cost).
pub fn apply_buoyancy_with(world: &mut World, iterations: u32) {
    if !world.water.ever || !(world.water.density > 0.0) || world.hull.a.is_empty() {
        return;
    }
    let rho = world.water.density;
    let g = -gravity_at(Vec3::ZERO).y;
    let step = world.step_count;
    for t in 0..world.hull.a.len() {
        if world.hull.compartment[t] == NO_COMPARTMENT || !world.hull_tri_live(t) {
            continue;
        }
        let nodes = [world.hull.a[t], world.hull.b[t], world.hull.c[t]];
        let p = [world.pos[nodes[0] as usize], world.pos[nodes[1] as usize], world.pos[nodes[2] as usize]];
        let centroid = (p[0] + p[1] + p[2]) / 3.0;
        let s = world.water.sample_with(centroid.x, centroid.z, 0.0, step, iterations);
        let plane = Vec3::new(centroid.x, s.height, centroid.z);
        let d = [s.normal.dot(plane - p[0]), s.normal.dot(plane - p[1]), s.normal.dot(plane - p[2])];
        if !(d[0] > 0.0 || d[1] > 0.0 || d[2] > 0.0) {
            continue;
        }
        let (out, n) = pieces(p, d, rho, g);
        for piece in &out[..n] {
            for k in 0..3 {
                world.add_env_force(nodes[k], piece.force * piece.weight[k]);
            }
        }
    }
}

/// The buoyancy stiffness at the part's nodes: for each node, the greatest rate at which the force
/// on it can grow with its sinking, `k_b = ρ g A_n`, with `A_n` its conservative share of
/// waterplane area, one sixth of the area of every compartment triangle it belongs to (a triangle
/// shares a third to each corner, and a closed hull's waterplane is at most half its area). Returns
/// `k_b` for each node slot.
pub fn node_stiffness(world: &World, rho: Real, g: Real) -> Vec<Real> {
    let mut k = vec![0.0; world.node_count() as usize];
    let h = &world.hull;
    for t in 0..h.a.len() {
        if h.compartment[t] == NO_COMPARTMENT || !world.hull_tri_live(t) {
            continue;
        }
        let (a, b, c) = (world.pos[h.a[t] as usize], world.pos[h.b[t] as usize], world.pos[h.c[t] as usize]);
        let area = (b - a).cross(c - a).length() * 0.5;
        for n in [h.a[t], h.b[t], h.c[t]] {
            k[n as usize] += rho * g * area / 6.0;
        }
    }
    k
}
