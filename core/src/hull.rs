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
//! 1. the water plane at the triangle's centroid (height and up normal, [`Water::sample`]); on a
//!    planet (phase 20.5, D6), the round sea's tangent plane over the compartment's centroid, one
//!    plane and one gravity for the whole compartment;
//! 2. the depth of each vertex below that plane, measured along the plane's normal;
//! 3. the triangle clipped to its submerged part ([`clip`]), a polygon of at most four corners in
//!    barycentric coordinates, fanned into at most two sub-triangles;
//! 4. each sub-triangle gives `F = −ρ g d_c S`, with `S` its outward vector area and `d_c` the mean
//!    depth of its corners (the depth at its centroid, depth being linear);
//! 5. the force goes to the three nodes by the barycentric weights of the sub-triangle's centre of
//!    pressure, through [`World::add_env_force`], so it never trips the force-jump wake.
//!
//! Because the depth is linear, `d_c S` is the exact integral of the pressure over a flat piece
//! for the force, and the centre-of-pressure split makes the nodal loads the consistent ones
//! `∫ p λ_i n dA`: in still water the buoyancy is exactly minus the gradient of the hydrostatic
//! potential `ρ g ∫ δ dV`, so it does no net work round a closed path (phase 7.6; 7.5 split at the
//! centroid, which leaked a yaw torque on a chirally triangulated tank). A triangle with
//! no compartment gives no buoyancy: an open shell fills with water. Flooding (7.8) scales the
//! force of a compartment by `1 − flooded`.
//!
//! **Stability (phase 7.6).** Two changes make explicit water add no energy:
//!
//! - *Predicted positions.* The corners are read at `x + v·Δt` ([`BUOYANCY_LEAD`] steps ahead), not
//!   at `x`. Held over a step, a force read at the step's start pumps a heave of frequency `ω` by
//!   about `ω²Δt²/2` per step; read one step ahead it removes about as much, an implied damping
//!   ratio near `ωΔt/4` (1.8% for the 7.5 tank) that stands in for the radiation damping not
//!   modelled. Half a step ahead is neutral but leaves a heave ringing; one step settles it.
//! - *Only the pressure that varies over a compartment.* Under the surface, a closed compartment's
//!   pressure is uniform up to its shallowest corner. A uniform pressure on a closed surface has no
//!   net force or torque, so that part is taken off. Left on, it grows with depth into loads that
//!   cancel only at the instant they are read, and a light hull spun up from that lag gained
//!   energy without bound below a few metres. The cost: deep water no longer squeezes a hull.
//!   A compartment that is not closed (a dead triangle, or a summed vector area that is not zero,
//!   [`CLOSED_TOLERANCE`]) keeps the full pressure.
//!
//! Only add, subtract, multiply, divide and square root appear here; the water's sin, cos and exp
//! are the core's own.

use crate::event::{Event, EVENT_COMPARTMENT_BREACHED};
use crate::real::{Real, Vec3};
use crate::planet::{altitude, down_gravity, up_at};
use crate::water::ITERATIONS;
use crate::world::World;

/// How far ahead, in steps, buoyancy reads the positions by default ([`World::buoyancy_lead`]):
/// one step, measured in phase 7.6 as the value that adds no heave energy and settles it.
pub const BUOYANCY_LEAD: Real = 1.0;

/// A compartment counts as closed for the uniform-pressure cancellation of [`apply_buoyancy`] when
/// its summed vector area is within this fraction of its summed area (rounding only, for any
/// closed triangulated surface however deformed).
pub const CLOSED_TOLERANCE: Real = 1e-9;

/// Compartment id of a triangle that bounds none (an open shell).
pub const NO_COMPARTMENT: u32 = u32::MAX;

/// Beam id of a triangle edge that has no beam under it (it can never breach its compartment).
pub const NO_BEAM: u32 = u32::MAX;

/// Discharge coefficient of a breach opening (plan 007, phase 7.8): flooded volume per second is
/// `C_d · A_open · sqrt(2 g d)`, Torricelli's law with a sharp-edged orifice's coefficient.
pub const DISCHARGE: Real = 0.6;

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
    /// The beams along each triangle's edges `a→b`, `b→c`, `c→a` ([`NO_BEAM`] for none) and their
    /// generations when the triangle was made. A compartment breaches when one of these is broken
    /// or gone (phase 7.8).
    pub edge: Vec<[u32; 3]>,
    pub edge_gen: Vec<[u32; 3]>,
    /// Per compartment: 1 once it has breached (set by [`World::breach_pass`], never cleared).
    pub opened: Vec<u8>,
    /// Per compartment: the fraction of its volume that has flooded, 0 to 1. It falls only where
    /// water pools ([`crate::pool`]).
    pub flooded: Vec<Real>,
    /// How wide a broken edge gapes, m ([`crate::pool`]); zero: a torn triangle is open all over.
    pub crack: Real,
    /// Openings that were always there ([`crate::pool`]).
    pub passages: Vec<crate::pool::Passage>,
}

impl Hull {
    pub fn is_empty(&self) -> bool {
        self.a.is_empty() && self.volume.is_empty()
    }

    /// Whether any triangle declared an edge beam. Only then do the breach state and the beams
    /// enter the state hash, so a hull sent without them (every ABI 18 list) hashes as before.
    pub fn has_edges(&self) -> bool {
        self.edge.iter().any(|e| e.iter().any(|&b| b != NO_BEAM))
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
    /// Barycentric weights of the sub-triangle's centre of pressure on the triangle's three nodes.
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
        let corner = [0, k, k + 1];
        let sum = poly.depth[0] + poly.depth[k] + poly.depth[k + 1];
        let dc = sum / 3.0;
        // The centre of pressure, not the centroid (phase 7.6): with depth linear, corner `j` of the
        // piece carries `∫ δ λ_j dA / ∫ δ dA = (Σδ + δ_j) / (4 Σδ)` of the force. These are the
        // consistent nodal loads, so in still water the force is exactly the gradient of the
        // hydrostatic potential; the centroid split was not, and spun a chirally meshed tank.
        let mut weight = [0.0; 3];
        for &j in &corner {
            let c = (sum + poly.depth[j]) / (4.0 * sum);
            for i in 0..3 {
                weight[i] += c * poly.bary[j][i];
            }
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
    /// Read the moving gas boundary. The same torn faces that admit water
    /// delimit the opening. Keep them as virtual caps for the volume integral
    /// only while a single connected shell still defines a chamber.
    pub fn pressure_surface(&self, index: u32) -> Option<[Real; 2]> {
        let h = &self.hull;
        if index >= self.compartment_count() { return None; }
        let volume = self.compartment_volume(index);
        if !volume.is_finite() || volume <= 0.0 { return None; }
        let mut piece = None;
        let mut total = 0.0;
        let mut sum = Vec3::ZERO;
        for t in 0..h.a.len() {
            if h.compartment[t] != index { continue; }
            if !self.hull_tri_live(t) { return None; }
            let (a, b, c) = (h.a[t], h.b[t], h.c[t]);
            let vessel = *piece.get_or_insert_with(|| self.node_vessel(a));
            if [a, b, c].iter().any(|&n| self.node_vessel(n) != vessel) { return None; }
            let p = self.pos[a as usize];
            let area = (self.pos[b as usize] - p).cross(self.pos[c as usize] - p) * 0.5;
            sum = sum + area;
            total += area.length();
        }
        let opening = self.opening(index).0;
        // Stop counting gas between fragments even without vessel tracking.
        (2.0 * opening < total && sum.length() <= CLOSED_TOLERANCE * total).then_some([volume, opening])
    }

    /// Supply once, after edits and before stepping. Host saves the gas at
    /// step boundaries. Duplicate requests cannot double a compartment's load.
    pub fn pressure_load(&mut self, index: u32, inside: Real, outside: Real) -> bool {
        self.pressure_load_liquid(index, inside, outside, 0.0)
    }

    /// Liquid displacement is held fixed through the solve. The host samples
    /// actual fuel at the same tick boundary as gas transfer and wall volume.
    pub fn pressure_load_liquid(&mut self, index: u32, inside: Real, outside: Real, liquid: Real) -> bool {
        if !inside.is_finite() || inside < 0.0 || !outside.is_finite() || outside < 0.0
            || !liquid.is_finite() || liquid < 0.0
            || self.pressure.iter().any(|&(c, ..)| c == index)
            || !self.pressure_surface(index).is_some_and(|s| s[0] > liquid) {
            return false;
        }
        self.pressure.push((index, inside, outside, liquid));
        true
    }

    /// Initial forces drive wakes and the stress estimate. Packed islands
    /// update the face normals throughout the solve.
    pub(crate) fn pressure_forces(&mut self) {
        for i in 0..self.pressure.len() {
            let (index, inside, outside, _) = self.pressure[i];
            let pa = inside - outside;
            if pa == 0.0 { continue; }
            for t in 0..self.hull.a.len() {
                let h = &self.hull;
                if h.compartment[t] != index || !self.hull_tri_live(t) || self.hull_tri_breached(t) { continue; }
                let (a, b, c) = (h.a[t], h.b[t], h.c[t]);
                let p = self.pos[a as usize];
                let f = (self.pos[b as usize] - p).cross(self.pos[c as usize] - p) * (pa / 6.0);
                for n in [a, b, c] { self.add_force(n, f); }
            }
        }
    }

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
        self.hull.opened.push(0);
        self.hull.flooded.push(0.0);
        Some(self.hull.volume.len() as u32 - 1)
    }

    /// Adds a hull triangle on three distinct live nodes. `compartment` is an existing compartment
    /// or [`NO_COMPARTMENT`]. `None`, and nothing changed, otherwise. No edge beams are declared,
    /// so it can never breach.
    pub fn add_hull_tri(&mut self, a: u32, b: u32, c: u32, compartment: u32) -> Option<u32> {
        self.add_hull_tri_edges(a, b, c, compartment, [NO_BEAM; 3])
    }

    /// [`World::add_hull_tri`] with the beams along the edges `a→b`, `b→c`, `c→a` ([`NO_BEAM`] for
    /// none). A beam that is not a live slot is refused.
    pub fn add_hull_tri_edges(&mut self, a: u32, b: u32, c: u32, compartment: u32, edges: [u32; 3]) -> Option<u32> {
        let ok = |i: u32| i < self.node_count() && self.node_alive(i);
        if !(ok(a) && ok(b) && ok(c)) || a == b || b == c || a == c {
            return None;
        }
        if compartment != NO_COMPARTMENT && compartment >= self.compartment_count() {
            return None;
        }
        if edges.iter().any(|&e| e != NO_BEAM && (e >= self.beam_count() || self.beam_flags[e as usize] & crate::world::BEAM_ALIVE == 0)) {
            return None;
        }
        let gen = [self.node_gen[a as usize], self.node_gen[b as usize], self.node_gen[c as usize]];
        let edge_gen = edges.map(|e| if e == NO_BEAM { 0 } else { self.beam_gen[e as usize] });
        let h = &mut self.hull;
        h.edge.push(edges);
        h.edge_gen.push(edge_gen);
        h.a.push(a);
        h.b.push(b);
        h.c.push(c);
        h.gen.push(gen);
        h.compartment.push(compartment);
        Some(h.a.len() as u32 - 1)
    }

    /// Whether beam `k` of triangle `t`'s edges is broken, deleted or replaced. A triangle edge with
    /// no beam never is.
    pub(crate) fn hull_edge_breached(&self, t: usize, k: usize) -> bool {
        let e = self.hull.edge[t][k];
        e != NO_BEAM && (e >= self.beam_count() || self.beam_gen[e as usize] != self.hull.edge_gen[t][k] || !self.beam_alive(e))
    }

    /// Gas and water lose exactly the same faces, once per face even at a torn corner.
    pub(crate) fn hull_tri_breached(&self, t: usize) -> bool {
        (0..3).any(|k| self.hull_edge_breached(t, k))
    }

    /// The breach test (plan 007, phase 7.8), run once a step after the break pass has copied its
    /// flags back: a compartment opens when any beam along any of its triangles' edges is broken
    /// (or gone). One [`EVENT_COMPARTMENT_BREACHED`] per compartment the step it opens, in
    /// ascending compartment order (rule 8); `index` is the compartment and `value` the area of
    /// its opening, m². A compartment never closes again.
    pub fn breach_pass(&mut self, step: u64) {
        let comps = self.hull.volume.len();
        if comps == 0 || !self.hull.has_edges() {
            return;
        }
        let mut hit = vec![false; comps];
        for t in 0..self.hull.a.len() {
            let c = self.hull.compartment[t];
            if c == NO_COMPARTMENT || self.hull.opened[c as usize] != 0 {
                continue;
            }
            if self.hull_tri_breached(t) {
                hit[c as usize] = true;
            }
        }
        for c in 0..comps {
            if hit[c] {
                self.hull.opened[c] = 1;
                let (area, _) = self.opening(c as u32);
                self.events.push(Event { kind: EVENT_COMPARTMENT_BREACHED, index: c as u32, step, value: area });
            }
        }
    }

    /// A compartment's opening now: the summed area of its live triangles with a broken edge beam,
    /// and the area-weighted centre of those triangles.
    pub fn opening(&self, compartment: u32) -> (Real, Vec3) {
        let h = &self.hull;
        let (mut area, mut sum) = (0.0, Vec3::ZERO);
        for t in 0..h.a.len() {
            if h.compartment[t] != compartment || !self.hull_tri_live(t) || !self.hull_tri_breached(t) {
                continue;
            }
            let (a, b, c) = (self.pos[h.a[t] as usize], self.pos[h.b[t] as usize], self.pos[h.c[t] as usize]);
            let s = (b - a).cross(c - a).length() * 0.5;
            area += s;
            sum = sum + (a + b + c) * (s / 3.0);
        }
        if area > 0.0 { (area, sum / area) } else { (0.0, Vec3::ZERO) }
    }

    /// The flood update (plan 007, phase 7.8), once a step after every island has been solved. For
    /// each breached compartment, in ascending order: with `d` the depth of its opening's centre
    /// under the water surface of the step just taken (zero if above), the flooded fraction rises by
    /// `C_d · A_open · sqrt(2 g d) · Δt / V_c`, capped at 1. It never falls: nothing drains.
    pub fn flood_pass(&mut self, step: u64) {
        if !self.water.ever {
            return;
        }
        if self.hull.pools() {
            return self.pool_pass(step);
        }
        if self.hull.opened.iter().all(|&o| o == 0) {
            return;
        }
        for c in 0..self.hull.volume.len() {
            if self.hull.opened[c] == 0 || self.hull.flooded[c] >= 1.0 {
                continue;
            }
            let (area, centre) = self.opening(c as u32);
            if !(area > 0.0) {
                continue;
            }
            // Phase 20.2: gravity at the opening along the local down; phase 20.5: on a planet, the
            // depth under the round sea.
            let g = self.cylinder_sea.map_or_else(|| down_gravity(&self.planet, centre), |s| s.gravity);
            let d = match self.curved_depth(centre) {
                Some(d) => d,
                None => self.water.sample(centre.x, centre.z, 0.0, step).height - altitude(&self.planet, centre),
            };
            if !(d > 0.0) {
                continue;
            }
            let rise = DISCHARGE * area * (2.0 * g * d).sqrt() * crate::STEP_SECONDS / self.hull.volume[c];
            self.hull.flooded[c] = (self.hull.flooded[c] + rise).min(1.0);
        }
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
    // Phase 20.2 (D6): with a planet, each compartment takes one gravity, `|g|` at its centroid,
    // for the step; with none, the flat `g` every triangle always read. Phase 20.5: with a planet,
    // each compartment also takes one water plane, the round sea's tangent plane over its centroid.
    let planet = world.planet;
    if let Some(pl) = planet {
        if !(pl.sea_radius > 0.0) {
            return;
        }
    }
    let g_flat = world.cylinder_sea.map_or_else(|| down_gravity(&None, Vec3::ZERO), |s| s.gravity);
    let curved = planet.is_some() || world.cylinder_sea.is_some();
    let step = world.step_count;
    let lead = world.buoyancy_lead * crate::STEP_SECONDS;
    let tris = world.hull.a.len();
    let comps = world.hull.volume.len();
    let at = |i: u32| {
        let i = i as usize;
        if lead == 0.0 { world.pos[i] } else { world.pos[i] + world.vel[i] * lead }
    };
    // With a planet: each compartment's area-weighted centroid and summed area, from the same
    // predicted corners the depths use.
    let mut comp_c = vec![Vec3::ZERO; if curved { comps } else { 0 }];
    let mut comp_a = vec![0.0 as Real; if curved { comps } else { 0 }];
    if curved {
        for t in 0..tris {
            let c = world.hull.compartment[t];
            if c == NO_COMPARTMENT || c as usize >= comps || !world.hull_tri_live(t) {
                continue;
            }
            let p = [at(world.hull.a[t]), at(world.hull.b[t]), at(world.hull.c[t])];
            let centroid = (p[0] + p[1] + p[2]) / 3.0;
            let a = ((p[1] - p[0]).cross(p[2] - p[0]) * 0.5).length();
            comp_c[c as usize] = comp_c[c as usize] + centroid * a;
            comp_a[c as usize] += a;
        }
        for c in 0..comps {
            if comp_a[c] > 0.0 {
                comp_c[c] = comp_c[c] / comp_a[c];
            }
        }
    }
    // First pass: each live triangle's corners and depths, and each compartment's shallowest corner.
    let mut corners = vec![[Vec3::ZERO; 3]; tris];
    let mut depths = vec![[0.0 as Real; 3]; tris];
    let mut top = vec![Real::INFINITY; comps];
    // Each compartment's summed vector area and summed area: zero and positive for a closed one.
    let mut sum_s = vec![Vec3::ZERO; comps];
    let mut sum_a = vec![0.0 as Real; comps];
    // With a planet: each triangle's centroid.
    let mut tri_c = vec![Vec3::ZERO; if planet.is_some() { tris } else { 0 }];
    for t in 0..tris {
        let c = world.hull.compartment[t];
        if c == NO_COMPARTMENT {
            continue;
        }
        let c = c as usize;
        if !world.hull_tri_live(t) {
            // A breached compartment is not closed, so a uniform pressure would not cancel on it.
            if c < comps {
                top[c] = Real::NEG_INFINITY;
            }
            continue;
        }
        let nodes = [world.hull.a[t], world.hull.b[t], world.hull.c[t]];
        let p = [at(nodes[0]), at(nodes[1]), at(nodes[2])];
        let centroid = (p[0] + p[1] + p[2]) / 3.0;
        let (normal, plane) = match planet {
            None if world.cylinder_sea.is_some() => {
                // One tangent per compartment keeps pressure balanced, as on a planet.
                let over = if c < comps && comp_a[c] > 0.0 { comp_c[c] } else { centroid };
                let (depth, up, _) = world.cylinder_sea.unwrap().sample(over);
                (up, over + up * depth)
            }
            None => {
                let s = world.water.sample_with(centroid.x, centroid.z, 0.0, step, iterations);
                (s.normal, Vec3::new(centroid.x, s.height, centroid.z))
            }
            Some(pl) => {
                let over = if c < comps && comp_a[c] > 0.0 { comp_c[c] } else { centroid };
                let up = up_at(&planet, over);
                (up, pl.centre + up * pl.sea_radius)
            }
        };
        let d = [normal.dot(plane - p[0]), normal.dot(plane - p[1]), normal.dot(plane - p[2])];
        corners[t] = p;
        depths[t] = d;
        if planet.is_some() {
            tri_c[t] = centroid;
        }
        if c < comps {
            top[c] = top[c].min(d[0]).min(d[1]).min(d[2]);
            let area = (p[1] - p[0]).cross(p[2] - p[0]) * 0.5;
            sum_s[c] = sum_s[c] + area;
            sum_a[c] += area.length();
        }
    }
    // Second pass: the pressure above each closed compartment's shallowest corner is uniform over
    // it, and a uniform pressure on a closed surface has no net force or torque, so it is taken off.
    // A surface is closed when its vector area sums to zero (to rounding).
    for c in 0..comps {
        if !(sum_s[c].length() <= CLOSED_TOLERANCE * sum_a[c]) {
            top[c] = Real::NEG_INFINITY;
        }
    }
    let comp_g: Vec<Real> = if planet.is_some() {
        (0..comps).map(|c| if comp_a[c] > 0.0 { down_gravity(&planet, comp_c[c]) } else { g_flat }).collect()
    } else {
        Vec::new()
    };
    let pooled = if world.hull.pools() { world.pooled(lead) } else { Vec::new() };
    let mut next = vec![0usize; pooled.len()];
    for t in 0..tris {
        let c = world.hull.compartment[t];
        if c == NO_COMPARTMENT || !world.hull_tri_live(t) {
            continue;
        }
        let reference = if (c as usize) < comps && top[c as usize] > 0.0 && top[c as usize].is_finite() { top[c as usize] } else { 0.0 };
        let d = [depths[t][0] - reference, depths[t][1] - reference, depths[t][2] - reference];
        // Pooled water presses back from inside, and the sea's own push stays whole.
        let mut inner = None;
        if let Some(Some((room, level))) = pooled.get(c as usize) {
            if !room.is_whole() {
                continue;
            }
            inner = Some(room.depth(next[c as usize], *level));
            next[c as usize] += 1;
        }
        let wet = |d: [Real; 3]| d[0] > 0.0 || d[1] > 0.0 || d[2] > 0.0;
        if !wet(d) && !inner.is_some_and(wet) {
            continue;
        }
        // Water inside cancels water displaced (phase 7.8): a flooded compartment gives
        // `1 − flooded` of its buoyancy. An unflooded one takes the old path, bit for bit.
        let flooded = if c == NO_COMPARTMENT || inner.is_some() { 0.0 } else { world.hull.flooded[c as usize] };
        if flooded >= 1.0 {
            continue;
        }
        let nodes = [world.hull.a[t], world.hull.b[t], world.hull.c[t]];
        let g = match planet {
            None => g_flat,
            Some(_) if (c as usize) < comps => comp_g[c as usize],
            Some(_) => down_gravity(&planet, tri_c[t]),
        };
        if let Some(d) = inner {
            let (out, n) = pieces(corners[t], d, rho, g);
            for piece in &out[..n] {
                for k in 0..3 {
                    world.add_env_force(nodes[k], piece.force * -piece.weight[k]);
                }
            }
        }
        let (out, n) = pieces(corners[t], d, rho, g);
        for piece in &out[..n] {
            for k in 0..3 {
                if flooded > 0.0 {
                    world.add_env_force(nodes[k], piece.force * (piece.weight[k] * (1.0 - flooded)));
                } else {
                    world.add_env_force(nodes[k], piece.force * piece.weight[k]);
                }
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
