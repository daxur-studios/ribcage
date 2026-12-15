//! Craters (plan 022, phase 22.3b): a blast near the ground cuts a bowl out of the patch in the
//! step its front starts.
//!
//! The law, from Glasstone and Dolan, *The Effects of Nuclear Weapons* (1977), chapter 6:
//!
//! - §6.09: a 1 kt surface burst in dry soil or dry soft rock leaves an apparent crater of radius
//!   about 60 ft (18.29 m) and depth about 30 ft (9.14 m), and every crater dimension scales
//!   approximately as `W^0.3`. A material row's `radius` column is that `K` in `R0 = K · W^0.3`
//!   (m per kg^0.3), its `depth` column `D0 / R0`. The yield is the blast command's, kg of TNT; a
//!   nuclear yield blasts as half its TNT equivalent (phase 22.2b), so the 1 kt anchor is
//!   `5 · 10⁵` kg and dry soil's `K` is `18.29 / (5 · 10⁵)^0.3 ≈ 0.357`.
//! - §2.21: a 1 Mt weapon makes no appreciable crater above about 450 ft (137.16 m). §6.08: the
//!   crater begins below about a tenth of the fireball's radius, so the cut-off scales as the
//!   fireball, `W^0.4` (§2.127). Here `H = 137.16 · (W / 5 · 10⁸)^0.4` metres.
//!
//! **[assumption]** The same law for a chemical charge, with the height measured from the charge's
//! underside (`h − r_charge`, a TNT sphere of 1600 kg/m³), and the crater shrinking with height
//! as `R = R0 · s`, `D = D0 · s²`, `s = 1 − h / H` (§6.08: the depth falls faster than the
//! radius). A buried charge craters as one on the surface. The row's `dig` column is the deepest
//! a vertex can be cut in all (the rock under it); its `density` gives the rows' masses.
//!
//! The cut. Each patch vertex of the material's row within `R` of the centre on the ground's
//! tangent plane (the footprint the surface loads use) loses `D · (1 − ρ² / R²)` at once, past
//! the erosion rate limit, to its `dig` depth, into its removed depth; a vertex that touches a
//! hard cell, or of a row with no `radius`, keeps its height. The crater is the removed material
//! alone: the rim waits for plan 032's deposited depth (phase 32.3). A crater wider than the patch
//! is cut only inside it. The cut material leaves as erosion table rows, one per 1 m tile and
//! material, after the step's erosion rows (so a tile can be in both), thrown out and up.

use crate::maths::{cbrt, exp, ln, PI};
use crate::real::{Real, Vec3};
use crate::surface_load::{footprint, grow, Cols, ErosionRow, Frame, Ground, SurfaceLoads, TILE_VERTICES};
use crate::terrain::MAX_MATERIALS;

/// The crater law's yield exponent (§6.09).
pub const CRATER_EXPONENT: Real = 0.3;
/// The cut-off's reference: no crater above 137.16 m for a 1 Mt burst (§2.21), as TNT, kg.
pub const CUTOFF_REF_M: Real = 137.16;
pub const CUTOFF_REF_KG: Real = 5.0e8;
/// The cut-off's yield exponent, the fireball's (§2.127, §6.08).
pub const CUTOFF_EXPONENT: Real = 0.4;
/// A cast TNT charge's density, kg/m³, for its radius. **[assumption]**
pub const TNT_DENSITY: Real = 1600.0;

/// The crater columns of the material table (`CMD_SET_CRATER`), one array per field, rows as the
/// erosion table's. A row never written never craters.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Craters {
    /// `K` in `R0 = K · W^0.3`, m per kg^0.3; 0 never craters.
    pub radius: [Real; MAX_MATERIALS],
    /// The depth as a share of the radius, `D0 / R0`.
    pub depth: [Real; MAX_MATERIALS],
    /// The deepest a vertex can be cut in all, m.
    pub dig: [Real; MAX_MATERIALS],
    /// Bulk density as it lies, kg/m³, for the rows' masses.
    pub density: [Real; MAX_MATERIALS],
}

impl Craters {
    /// Whether row `m` craters.
    pub fn craters(&self, m: u8) -> bool {
        let m = m as usize;
        m < MAX_MATERIALS && self.radius[m] > 0.0 && self.depth[m] > 0.0 && self.dig[m] > 0.0
    }

    /// Whether any row craters: the blast collects its craters only then.
    pub fn any(&self) -> bool {
        (0..MAX_MATERIALS).any(|m| self.craters(m as u8))
    }
}

/// `x^a` for `x > 0`, from the core's own maths.
fn pow(x: Real, a: Real) -> Real {
    exp(a * ln(x))
}

/// The radius of a TNT sphere of `w` kg, m.
pub fn charge_radius(w: Real) -> Real {
    cbrt(3.0 * w / (4.0 * PI * TNT_DENSITY))
}

/// The cut-off height for a yield of `w` kg of TNT, m.
pub fn cutoff(w: Real) -> Real {
    CUTOFF_REF_M * pow(w / CUTOFF_REF_KG, CUTOFF_EXPONENT)
}

/// The crater a blast of `w` kg of TNT whose centre is `h` metres above the ground leaves in
/// material row `m`: its radius and depth, m, or `None` for none (module docs).
pub fn size(c: &Craters, m: u8, w: Real, h: Real) -> Option<(Real, Real)> {
    if !c.craters(m) || !(w > 0.0) || !h.is_finite() {
        return None;
    }
    let mi = m as usize;
    let r0 = c.radius[mi] * pow(w, CRATER_EXPONENT);
    let above = h - charge_radius(w);
    let above = if above > 0.0 { above } else { 0.0 };
    let s = 1.0 - above / cutoff(w);
    if !(s > 0.0) {
        return None;
    }
    Some((r0 * s, r0 * c.depth[mi] * s * s))
}

/// A crater ready to cut: its frame on the patch lattice (the surface loads'), radius and depth.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Plan {
    pub fr: Frame,
    pub radius: Real,
    pub depth: Real,
}

/// How deep vertex `v` of material `m`, `rr` m² from the centre on the tangent plane, is cut.
fn depth_at(c: &Craters, p: &Plan, m: u8, rr: Real, removed: Real) -> Real {
    if !c.craters(m) {
        return 0.0;
    }
    let d = p.depth * (1.0 - rr / (p.radius * p.radius));
    let left = c.dig[m as usize] - removed;
    let d = if d < left { d } else { left };
    if d > 0.0 {
        d
    } else {
        0.0
    }
}

/// The offset of lattice vertex `(i, j)` from the crater's centre on its tangent plane, m.
fn offset(fr: &Frame, i: usize, j: usize) -> Vec3 {
    fr.eu * (i as Real - fr.gi) + fr.ev * (j as Real - fr.gj)
}

/// Cuts crater `p` into an `n` by `n` lattice whose heights are canonical, appends its rows to
/// `loads.rows` and grows `loads.changed`; returns the mass cut, kg (the rows' masses summed in
/// row order).
pub(crate) fn cut<G: Ground>(g: &G, c: Cols, p: &Plan, loads: &mut SurfaceLoads, n: usize) -> Real {
    let tiles = n.div_ceil(TILE_VERTICES);
    let craters = loads.craters;
    let mut keys: Vec<u64> = Vec::new();
    footprint(&p.fr, p.radius, n, |i, j| {
        let v = i + j * n;
        let Some(m) = g.material(v) else { return };
        let o = offset(&p.fr, i, j);
        if !(depth_at(&craters, p, m, o.dot(o), c.removed[v]) > 0.0) {
            return;
        }
        let key = ((j / TILE_VERTICES) * tiles + i / TILE_VERTICES) * MAX_MATERIALS + m as usize;
        keys.push(((key as u64) << 32) | v as u64);
    });
    keys.sort_unstable();
    let mut total = 0.0;
    let mut at = 0;
    while at < keys.len() {
        let key = (keys[at] >> 32) as usize;
        let m = (key % MAX_MATERIALS) as u8;
        let mut row = ErosionRow { tile_i: ((key / MAX_MATERIALS) % tiles) as u32, tile_j: ((key / MAX_MATERIALS) / tiles) as u32, material: m as u32, ..Default::default() };
        let mut place = Vec3::ZERO;
        let mut throw = Vec3::ZERO;
        while at < keys.len() && (keys[at] >> 32) as usize == key {
            let v = (keys[at] & 0xffff_ffff) as usize;
            let (i, j) = (v % n, v / n);
            let o = offset(&p.fr, i, j);
            let d = depth_at(&craters, p, m, o.dot(o), c.removed[v]);
            c.removed[v] += d;
            c.heights[v] = (g.base(v) - c.removed[v]) - c.compaction[v];
            grow(&mut loads.changed, v, n);
            let dv = d * g.area(v);
            row.volume += dv;
            place = place + g.point(v, c.heights[v]) * dv;
            // Out along the ground and up, 45°: straight up at the centre.
            let out = o - p.fr.normal * o.dot(p.fr.normal);
            let len = out.length();
            let out = if len > 0.0 { out * (1.0 / len) } else { Vec3::ZERO };
            throw = throw + (out + p.fr.normal) * dv;
            row.vertices += 1;
            at += 1;
        }
        let w = place * (1.0 / row.volume);
        row.point = [w.x, w.y, w.z];
        let len = throw.length();
        if len > 0.0 {
            row.throw = [throw.x / len, throw.y / len, throw.z / len];
        }
        row.mass = row.volume * craters.density[m as usize];
        total += row.mass;
        loads.rows.push(row);
    }
    total
}
