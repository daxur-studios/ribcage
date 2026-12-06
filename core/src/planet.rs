//! A round planet (plan 020, phase 20.1; design brief D1, D2, D3, D8): gravity toward a centre,
//! set by `CMD_SET_PLANET`.
//!
//! **Frame (D1).** The world keeps its local origin; the planet is a centre `c`, an `f64` point
//! that may be far away (`(0, −R, 0)` puts the north pole at the origin). Everything is computed
//! from `p − c`. `CMD_SHIFT_GROUND` moves `c` with the ground, in whole steps of
//! [`PLANET_SHIFT_STEP`] on every axis, so the centre stays exact.
//!
//! **Gravity (D2).** `μ = g0 · R²`, from the surface gravity `g0` at the ground radius `R`.
//! Outside `R_min = R / 2` gravity is `−μ (p − c) / r³`; inside it is a solid ball,
//! `−μ (p − c) / R_min³`, so there is no singularity. Only `+ − × ÷` and `sqrt`, so native code
//! and WebAssembly agree on the bits. With no planet, gravity is today's `(0, −9.81, 0)`, bit
//! for bit.
//!
//! **Hash.** Once `CMD_SET_PLANET` has run, the planet (or its removal) is hashed; a world that
//! never sent it hashes as before.

use crate::real::{Real, Vec3};

/// Gravity with no planet, m/s²: the flat world's, unchanged since milestone 1.
pub const FLAT_GRAVITY: Vec3 = Vec3 { x: 0.0, y: -9.81, z: 0.0 };

/// With a planet set, `CMD_SHIFT_GROUND` takes only whole multiples of this on every axis, metres:
/// a power of two, so the centre moves exactly and matches the host's render origin step.
pub const PLANET_SHIFT_STEP: Real = 1024.0;

/// A planet: its centre, gravitational parameter and radii. Small and `Copy`: every island carries
/// one, so pool workers read the same planet as the main thread.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Planet {
    /// The centre `c`, world metres.
    pub centre: Vec3,
    /// `μ = g0 · R²`, m³/s².
    pub mu: Real,
    /// The ground (reference) radius `R`, metres.
    pub radius: Real,
    /// The sea radius, metres; zero for no sea. Read from phase 20.5.
    pub sea_radius: Real,
    /// Below this distance from the centre gravity is a solid ball's: `R / 2`.
    pub r_min: Real,
}

impl Planet {
    /// The planet with centre `centre`, ground radius `radius`, surface gravity `g0` and sea
    /// radius `sea`. `None` for a radius not finite or not above zero, a surface gravity not
    /// finite or below zero, a sea radius not finite or below zero, or a centre not finite.
    pub fn new(centre: Vec3, radius: Real, g0: Real, sea: Real) -> Option<Planet> {
        let finite = centre.x.is_finite() && centre.y.is_finite() && centre.z.is_finite();
        if !finite || !radius.is_finite() || !(radius > 0.0) || !g0.is_finite() || g0 < 0.0 || !sea.is_finite() || sea < 0.0 {
            return None;
        }
        let mu = g0 * radius * radius;
        if !mu.is_finite() {
            return None;
        }
        Some(Planet { centre, mu, radius, sea_radius: sea, r_min: 0.5 * radius })
    }

    /// Gravity at `pos`, m/s² (module docs).
    #[inline]
    pub fn gravity(&self, pos: Vec3) -> Vec3 {
        let d = pos - self.centre;
        let r2 = d.dot(d);
        let r = r2.sqrt();
        let k = if r >= self.r_min {
            self.mu / (r2 * r)
        } else {
            self.mu / (self.r_min * self.r_min * self.r_min)
        };
        d * (-k)
    }

    /// Potential energy per kilogram at `pos`, J/kg (D8): `−μ / r` outside `R_min`, and the solid
    /// ball's `−μ (3 R_min² − r²) / (2 R_min³)` inside, which meets it at `R_min` and is the
    /// potential of [`Planet::gravity`] everywhere.
    pub fn potential(&self, pos: Vec3) -> Real {
        let d = pos - self.centre;
        let r2 = d.dot(d);
        let r = r2.sqrt();
        if r >= self.r_min {
            -self.mu / r
        } else {
            let rm = self.r_min;
            -self.mu * (3.0 * rm * rm - r2) / (2.0 * rm * rm * rm)
        }
    }
}

/// Gravity at `pos` under `planet`, m/s²: [`FLAT_GRAVITY`] with none.
#[inline(always)]
pub fn gravity_at(planet: &Option<Planet>, pos: Vec3) -> Vec3 {
    match planet {
        None => FLAT_GRAVITY,
        Some(p) => p.gravity(pos),
    }
}

/// Whether `CMD_SHIFT_GROUND` with a planet set takes `(dx, dy, dz)`: every part finite, below
/// [`crate::terrain::MAX_GROUND_SHIFT`] in size and a whole multiple of [`PLANET_SHIFT_STEP`].
pub fn planet_shift_ok(dx: Real, dy: Real, dz: Real) -> bool {
    let ok = |v: Real| {
        let q = v / PLANET_SHIFT_STEP;
        v.is_finite() && v.abs() < crate::terrain::MAX_GROUND_SHIFT && q == q.floor()
    };
    ok(dx) && ok(dy) && ok(dz)
}

impl crate::world::World {
    /// `CMD_SET_PLANET`: sets the planet, or removes it with `None`. From then on it is hashed.
    pub fn set_planet(&mut self, planet: Option<Planet>) {
        self.planet = planet;
        self.planet_ever = true;
    }

    /// Moves the planet centre by `(dx, dy, dz)` (the rebase, D1). A zero part leaves its value
    /// untouched bit for bit. Caller has checked [`planet_shift_ok`].
    pub(crate) fn shift_planet(&mut self, dx: Real, dy: Real, dz: Real) {
        if let Some(p) = self.planet.as_mut() {
            let add = |v: &mut Real, d: Real| {
                if d != 0.0 {
                    *v += d;
                }
            };
            add(&mut p.centre.x, dx);
            add(&mut p.centre.y, dy);
            add(&mut p.centre.z, dz);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_gravity_is_g0_toward_the_centre() {
        let p = Planet::new(Vec3::new(0.0, -250.0, 0.0), 250.0, 9.81, 0.0).unwrap();
        let g = p.gravity(Vec3::ZERO);
        assert!((g.y + 9.81).abs() < 1e-12 && g.x == 0.0 && g.z == 0.0, "{g:?}");
        // Inverse square outside: at 2R, a quarter.
        let g2 = p.gravity(Vec3::new(0.0, 250.0, 0.0));
        assert!((g2.y + 9.81 / 4.0).abs() < 1e-12, "{g2:?}");
    }

    #[test]
    fn inside_r_min_is_a_solid_ball_and_continuous() {
        let p = Planet::new(Vec3::ZERO, 100.0, 9.81, 0.0).unwrap();
        assert_eq!(p.gravity(Vec3::ZERO), Vec3::ZERO * -1.0);
        let a = p.gravity(Vec3::new(50.0, 0.0, 0.0)).x;
        let b = p.gravity(Vec3::new(50.0 - 1e-9, 0.0, 0.0)).x;
        assert!((a - b).abs() < 1e-9, "{a} {b}");
        // Potential is continuous at R_min and its slope is gravity.
        let (u0, u1) = (p.potential(Vec3::new(50.0 - 1e-6, 0.0, 0.0)), p.potential(Vec3::new(50.0 + 1e-6, 0.0, 0.0)));
        assert!(((u1 - u0) / 2e-6 + a).abs() < 1e-5, "{}", (u1 - u0) / 2e-6);
        for r in [10.0, 70.0, 300.0] {
            let h = 1e-4;
            let du = (p.potential(Vec3::new(r + h, 0.0, 0.0)) - p.potential(Vec3::new(r - h, 0.0, 0.0))) / (2.0 * h);
            assert!((du + p.gravity(Vec3::new(r, 0.0, 0.0)).x).abs() < 1e-6, "r {r}");
        }
    }

    #[test]
    fn bad_planets_are_refused() {
        let c = Vec3::ZERO;
        assert!(Planet::new(c, 0.0, 9.81, 0.0).is_none());
        assert!(Planet::new(c, -1.0, 9.81, 0.0).is_none());
        assert!(Planet::new(c, Real::INFINITY, 9.81, 0.0).is_none());
        assert!(Planet::new(c, 100.0, -1.0, 0.0).is_none());
        assert!(Planet::new(c, 100.0, Real::NAN, 0.0).is_none());
        assert!(Planet::new(c, 100.0, 9.81, -1.0).is_none());
        assert!(Planet::new(Vec3::new(Real::NAN, 0.0, 0.0), 100.0, 9.81, 0.0).is_none());
        assert!(Planet::new(c, 100.0, 0.0, 0.0).is_some());
    }

    #[test]
    fn no_planet_is_the_flat_constant() {
        assert_eq!(gravity_at(&None, Vec3::new(3.0, 7.0, -2.0)), Vec3::new(0.0, -9.81, 0.0));
    }

    #[test]
    fn shift_steps_are_whole_kibimetres() {
        assert!(planet_shift_ok(1024.0, -2048.0, 0.0));
        assert!(!planet_shift_ok(0.25, 0.0, 0.0));
        assert!(!planet_shift_ok(0.0, 512.0, 0.0));
        assert!(!planet_shift_ok(Real::NAN, 0.0, 0.0));
    }
}
