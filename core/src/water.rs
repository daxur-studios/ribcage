//! The water surface (plan 007, phase 7.4): a still level plus up to four Gerstner waves, as a
//! pure function of position and the integer step count. Nothing here acts on nodes yet; buoyancy
//! and drag come in phases 7.5 and 7.6.
//!
//! **The surface.** Wave `i` has a unit direction `d`, wavenumber `k = 2π / L`, amplitude `A` and
//! steepness `Q`. A surface point that sits at the undisplaced place `p0 = (x0, z0)` is at
//!
//! ```text
//! θ   = k (d · p0) − ω t
//! x   = x0 − Σ Q A d_x sin θ        z = z0 − Σ Q A d_z sin θ
//! y   = level + Σ A cos θ
//! ```
//!
//! so the surface moves sideways as well as up. Horizontal displacement and height are the two
//! halves of a circular orbit when `Q = 1`.
//!
//! **Folding.** The map `p0 → (x, z)` has the Jacobian `I − Σ Q k A (d dᵀ) cos θ`, whose smallest
//! eigenvalue is at least `1 − Σ Q k A`. `CMD_ADD_WAVE` refuses a wave that would take the sum
//! above [`MAX_FOLD`] (0.9), so the map is always invertible and the surface never folds over
//! itself. (The plan wrote the test as `Q k A · count > 0.9`; the sum is the exact bound and is
//! the same for equal waves.)
//!
//! **Time.** Deep-water dispersion gives `ω = √(g k)`. The period is then snapped to a whole
//! number of steps `P` and `ω` becomes `2π / (P Δt)`, so the phase uses `(step mod P) · Δt`. Time
//! stays an integer, the phase never loses precision, and the field repeats exactly after the
//! least common multiple of the periods (bit for bit: the same arithmetic runs on the same
//! inputs). The snap moves `ω` by at most `1 / (2P)` of itself.
//!
//! **Height at a point.** The height under `(x, z)` needs the undisplaced `p0` that lands there.
//! That is a root of `X(p0) = (x, z)`, found by [`ITERATIONS`] (3) Newton steps from `p0 = (x, z)`
//! with the exact 2 by 2 Jacobian above. The plan said fixed-point iteration; a plain fixed point
//! contracts only by `Σ Q k A` per pass and leaves 0.18 m after three passes on four steep waves
//! at the 0.9 limit, while three Newton steps leave under 0.6 mm (ER 007, phase 7.4). The count
//! is fixed, with no branch on convergence, so the result is deterministic.
//!
//! **Orbital velocity.** At the surface point, wave `i` moves it with
//! `(Q A ω d_x cos θ, A ω sin θ, Q A ω d_z cos θ)`; at depth `δ` below the surface the wave's
//! share is scaled by `exp(−k δ)`. Depth is below the local surface; a point above it uses zero.
//!
//! **Far phases.** The core's sine is NaN past `|θ| > 1e6` rad, which a 20 m wave reaches about
//! 3,180 km along its axis (ER 015, 15.2). So a phase past [`WRAP_FROM`] (1e5 rad) is first reduced
//! in f64 to a whole-cycle remainder by [`wrap_phase`], with `2π` in two parts; a phase at or below
//! it is not touched, so every scene nearer the origin keeps its bits (plan 015, phase 15.5).
//!
//! Only add, subtract, multiply, divide, square root and the core's own `sin_cos` and `exp`
//! (`maths.rs`), so native and WebAssembly agree on the bits. `src/water.ts` mirrors all of it.

use crate::maths::{exp, sin_cos, TAU};
use crate::real::{Real, Vec3};
use crate::planet::down_gravity;
use crate::STEP_SECONDS;

/// Waves a world can hold.
pub const MAX_WAVES: usize = 4;
/// Largest summed `Q k A` a wave field may have (below 1, where the surface folds).
pub const MAX_FOLD: Real = 0.9;
/// Newton steps used to find the undisplaced point under `(x, z)`.
pub const ITERATIONS: u32 = 3;
/// Sea water, kg/m³: what the host passes when it has no better number.
pub const DEFAULT_DENSITY: Real = 1025.0;
/// Shortest period, in steps, a wave may snap to (below it the field aliases).
pub const MIN_PERIOD: u32 = 2;
/// Longest period, in steps.
pub const MAX_PERIOD: u32 = 1 << 24;
/// A wave phase whose magnitude is above this many radians is reduced by [`wrap_phase`].
pub const WRAP_FROM: Real = 1.0e5;
/// `2π` in two parts: the high part has 21 significant bits, so `n · TAU_HI` is exact for every
/// `|n| < 2^32` (phases to about 2.7e10 rad); the low part is the rest of `2π` rounded to f64.
const TAU_HI: Real = 6.283_184_051_513_672;
const TAU_LO: Real = 1.255_665_914_601_925_2e-6;

/// A wave phase reduced to a whole-cycle remainder in about `[-π, π]` once `|θ| > WRAP_FROM`, and
/// returned unchanged (same bits) at or below it, or when it is not finite. `n = round(θ / 2π)`;
/// `θ − n · TAU_HI` is exact (both terms exact and within a factor two of each other), and the
/// rounding left is that of `n · TAU_LO`, under 1e-13 rad to `|θ|` of 1e9.
pub fn wrap_phase(theta: Real) -> Real {
    if !(theta.abs() > WRAP_FROM) || !theta.is_finite() {
        return theta;
    }
    let t = theta / TAU;
    let n = (t + if t < 0.0 { -0.5 } else { 0.5 }) as i64 as Real;
    (theta - n * TAU_HI) - n * TAU_LO
}

/// The still round sea of a planet (plan 020, phase 20.5; brief D6): the sphere of radius
/// `sea_radius` about the planet's centre. Returns the depth of `p` below it along the local up,
/// `R_sea − |p − c|` (negative above it), or `None` with no planet, where the flat sea applies.
/// A planet with a sea radius of zero has no sea: the depth is minus infinity. On a planet the
/// water's level and waves are not read (waves on a round sea are the optional slice, not done);
/// `CMD_SET_WATER` still sets the density and switches the water on.
#[inline]
pub fn round_depth(planet: &Option<crate::planet::Planet>, p: Vec3) -> Option<Real> {
    match planet {
        None => None,
        Some(pl) if pl.sea_radius > 0.0 => {
            let d = p - pl.centre;
            Some(pl.sea_radius - d.dot(d).sqrt())
        }
        Some(_) => Some(Real::NEG_INFINITY),
    }
}

/// Inner free surface for steady spin. Current is relative to the rotating
/// wall. At the axis the water is always below the point and has no east.
#[derive(Clone, Copy)]
pub(crate) struct CylinderSea {
    pub pivot: Vec3,
    pub wall: crate::weather::Cylinder,
    pub radius: Real,
    pub gravity: Real,
    pub east: Real,
    pub axial: Real,
    pub half_width: Real,
}

impl CylinderSea {
    /// Signed immersion, inward unit normal, water velocity. A finite
    /// channel is centred on the wall chart origin with a soft bank.
    pub fn sample(self, p: Vec3) -> (Real, Vec3, Vec3) {
        let axis = self.wall.axis();
        let offset = p - self.pivot;
        let along = offset.dot(axis);
        let radial = offset - axis * along;
        let r = radial.length();
        if r == 0. {
            return (-self.radius, Vec3::new(0., 1., 0.), Vec3::ZERO);
        }
        let out = radial / r;
        let mut flow = axis.cross(out) * self.east + axis * self.axial;
        if self.half_width > 0. && flow.length_squared() > 0. {
            let angle = self.wall.angle(radial);
            let arc = self.radius * (angle - TAU * (angle / TAU).round());
            let cross = (along * self.east - arc * self.axial).abs() / flow.length();
            flow = flow * ((1. - cross / self.half_width) * 4.).clamp(0., 1.);
        }
        (r - self.radius, -out, flow)
    }
}

impl crate::world::World {
    pub(crate) fn curved_depth(&self, p: Vec3) -> Option<Real> {
        self.cylinder_sea.map(|sea| sea.sample(p).0).or_else(|| round_depth(&self.planet, p))
    }
}

/// One Gerstner wave, as set by `CMD_ADD_WAVE`.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Wave {
    /// Unit direction of travel on the ground plane.
    pub dx: Real,
    pub dz: Real,
    /// Wavenumber `2π / L`.
    pub k: Real,
    /// Angular frequency after the snap, `2π / (P Δt)`.
    pub omega: Real,
    /// Amplitude, metres.
    pub amp: Real,
    /// Steepness: horizontal orbit radius over `amp`.
    pub q: Real,
    /// Period in whole steps.
    pub period: u32,
}

/// The water the world holds. In the state hash once `CMD_SET_WATER` has run.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Water {
    /// `CMD_SET_WATER` has run at least once: the settings are hashed from then.
    pub ever: bool,
    /// Still level, metres.
    pub level: Real,
    /// Density, kg/m³ (zero or more).
    pub density: Real,
    pub count: u32,
    pub waves: [Wave; MAX_WAVES],
}

impl Default for Water {
    fn default() -> Water {
        Water {
            ever: false,
            level: 0.0,
            density: DEFAULT_DENSITY,
            count: 0,
            waves: [Wave::default(); MAX_WAVES],
        }
    }
}

/// The surface at one place and time.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    /// Surface height above the world's `y = 0`.
    pub height: Real,
    /// Unit surface normal, pointing up.
    pub normal: Vec3,
    /// Orbital velocity of the water at the asked depth below the surface.
    pub velocity: Vec3,
}

impl Water {
    /// Summed `Q k A` of the waves held.
    pub fn fold(&self) -> Real {
        let mut s = 0.0;
        for w in &self.waves[..self.count as usize] {
            s += w.q * w.k * w.amp;
        }
        s
    }

    /// Adds a wave from wavelength `length`, amplitude, steepness and a direction (any nonzero
    /// length); `false` and nothing changed when it would be refused: no water set, four waves
    /// already, a number not finite, a zero direction, a wavelength not above zero or too long to
    /// snap, a negative amplitude or steepness, a period outside `MIN_PERIOD..MAX_PERIOD`, or a
    /// summed `Q k A` above [`MAX_FOLD`].
    pub fn add_wave(&mut self, dir_x: Real, dir_z: Real, length: Real, amp: Real, q: Real) -> bool {
        if !self.ever || self.count as usize >= MAX_WAVES {
            return false;
        }
        if ![dir_x, dir_z, length, amp, q].iter().all(|v| v.is_finite()) {
            return false;
        }
        let norm = (dir_x * dir_x + dir_z * dir_z).sqrt();
        if !(norm > 0.0) || !(length > 0.0) || amp < 0.0 || q < 0.0 {
            return false;
        }
        let k = TAU / length;
        // The waves live on the flat sea plane, so their dispersion uses the flat `g`. Waves on a
        // round sea take the action point's gravity in phase 20.6 (brief D6).
        let g = down_gravity(&None, Vec3::ZERO);
        let natural = (g * k).sqrt();
        let periods = TAU / natural / STEP_SECONDS;
        if !(periods >= MIN_PERIOD as Real && periods < MAX_PERIOD as Real) {
            return false;
        }
        let period = (periods + 0.5) as u32;
        if !(period >= MIN_PERIOD && period < MAX_PERIOD) {
            return false;
        }
        if !(self.fold() + q * k * amp <= MAX_FOLD) {
            return false;
        }
        self.waves[self.count as usize] = Wave {
            dx: dir_x / norm,
            dz: dir_z / norm,
            k,
            omega: TAU / (period as Real * STEP_SECONDS),
            amp,
            q,
            period,
        };
        self.count += 1;
        true
    }

    /// Phase offset `ω · (step mod P) · Δt` of each wave at this step.
    fn phases(&self, step: u64) -> [Real; MAX_WAVES] {
        let mut psi = [0.0; MAX_WAVES];
        for (i, w) in self.waves[..self.count as usize].iter().enumerate() {
            psi[i] = w.omega * ((step % w.period as u64) as Real * STEP_SECONDS);
        }
        psi
    }

    /// The undisplaced point whose surface point lies over `(x, z)`, by `n` Newton steps.
    fn locate(&self, x: Real, z: Real, psi: &[Real; MAX_WAVES], n: u32) -> (Real, Real) {
        let (mut x0, mut z0) = (x, z);
        let count = self.count as usize;
        for _ in 0..n {
            let (mut px, mut pz) = (x0, z0);
            let (mut a, mut b, mut c) = (0.0, 0.0, 0.0);
            for i in 0..count {
                let w = &self.waves[i];
                let (s, co) = sin_cos(wrap_phase(w.k * (w.dx * x0 + w.dz * z0) - psi[i]));
                let qa = w.q * w.amp;
                px -= qa * w.dx * s;
                pz -= qa * w.dz * s;
                let g = w.q * w.k * w.amp * co;
                a += g * w.dx * w.dx;
                b += g * w.dx * w.dz;
                c += g * w.dz * w.dz;
            }
            let (rx, rz) = (x - px, z - pz);
            let (jxx, jxz, jzz) = (1.0 - a, -b, 1.0 - c);
            let det = jxx * jzz - jxz * jxz;
            x0 += (jzz * rx - jxz * rz) / det;
            z0 += (jxx * rz - jxz * rx) / det;
        }
        (x0, z0)
    }

    /// Height, normal and orbital velocity at depth `depth` below the surface, at `(x, z)` and
    /// the given step, with `n` Newton steps (the core uses [`ITERATIONS`]; tests pass others to
    /// measure the error).
    pub fn sample_with(&self, x: Real, z: Real, depth: Real, step: u64, n: u32) -> Sample {
        let psi = self.phases(step);
        let (x0, z0) = self.locate(x, z, &psi, n);
        let d = if depth > 0.0 { depth } else { 0.0 };
        let mut height = self.level;
        // Surface tangents along x0 and z0: Pu = (1 - a, -hx, -b), Pv = (-b, -hz, 1 - c).
        let (mut a, mut b, mut c) = (0.0, 0.0, 0.0);
        let (mut hx, mut hz) = (0.0, 0.0);
        let mut vel = Vec3::ZERO;
        for i in 0..self.count as usize {
            let w = &self.waves[i];
            let (s, co) = sin_cos(wrap_phase(w.k * (w.dx * x0 + w.dz * z0) - psi[i]));
            height += w.amp * co;
            let g = w.q * w.k * w.amp * co;
            a += g * w.dx * w.dx;
            b += g * w.dx * w.dz;
            c += g * w.dz * w.dz;
            let ak = w.amp * w.k * s;
            hx += ak * w.dx;
            hz += ak * w.dz;
            let e = if d > 0.0 { exp(-(w.k * d)) } else { 1.0 };
            let ao = w.amp * w.omega * e;
            let h = w.q * ao * co;
            vel = vel + Vec3::new(h * w.dx, ao * s, h * w.dz);
        }
        let pu = Vec3::new(1.0 - a, -hx, -b);
        let pv = Vec3::new(-b, -hz, 1.0 - c);
        let n = pv.cross(pu);
        let len = (n.x * n.x + n.y * n.y + n.z * n.z).sqrt();
        let normal = Vec3::new(n.x / len, n.y / len, n.z / len);
        Sample {
            height,
            normal,
            velocity: vel,
        }
    }

    /// [`Water::sample_with`] with the core's iteration count.
    pub fn sample(&self, x: Real, z: Real, depth: Real, step: u64) -> Sample {
        self.sample_with(x, z, depth, step, ITERATIONS)
    }

    /// Surface height at `(x, z)`.
    pub fn height(&self, x: Real, z: Real, step: u64) -> Real {
        self.sample(x, z, 0.0, step).height
    }

    /// Least common multiple of the periods in steps (1 with no waves; saturates at `u64::MAX`).
    pub fn common_period(&self) -> u64 {
        fn gcd(a: u64, b: u64) -> u64 {
            if b == 0 {
                a
            } else {
                gcd(b, a % b)
            }
        }
        let mut l: u64 = 1;
        for w in &self.waves[..self.count as usize] {
            let p = w.period as u64;
            l = match (l / gcd(l, p)).checked_mul(p) {
                Some(v) => v,
                None => return u64::MAX,
            };
        }
        l
    }
}
