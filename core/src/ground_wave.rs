//! Shared analytic ground waves for earthquakes and meteor impacts (Stage 1 of
//! `docs/research/ground-wave-and-meteors-design-brief.md`).
//!
//! Pure data and deterministic maths only (no `World` reference, safe for worker threads in
//! `crate::task`). A wave is a bounded-reach formula that reports a tick-integrated ground surface
//! velocity `v_ground` (m/s) at any ground contact point `(x, y, z)` during `step`. The contact
//! solver moves the ground contact boundary by `v_ground · h` (normal plane shift + tangent
//! friction slip) without injecting separate body acceleration forces.

use crate::maths::{cos, exp, sin, PI};
use crate::real::{Real, Vec3};
use crate::STEP_SECONDS;

/// Wake reason: a ground wave reached a parked island or sleeping segment.
pub const WAKE_GROUND_WAVE: u32 = 19;

/// Wave kind: sharp radial meteor impact ground shock.
pub const WAVE_IMPACT: u32 = 1;
/// Wave kind: earthquake (fast P-wave jolt + slower horizontal S/surface shaking + coda).
pub const WAVE_QUAKE: u32 = 2;

/// Minimum ground speed (m/s) required to wake a parked island or sleeping segment.
pub const WAKE_SPEED: Real = 0.05;

/// Reference distance (m) for geometric attenuation `1 / (1 + r / REF_DIST)`.
pub const REF_DIST: Real = 10.0;

/// Propagation speeds (m/s), scaled for city/launchpad visibility while staying realistic in order.
pub const IMPACT_SPEED: Real = 400.0;
pub const QUAKE_P_SPEED: Real = 500.0;
pub const QUAKE_S_SPEED: Real = 260.0;

/// Maximum simultaneous ground waves kept in a world.
pub const MAX_GROUND_WAVES: usize = 32;

/// One active analytic ground wave.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GroundWave {
    /// [`WAVE_IMPACT`] or [`WAVE_QUAKE`].
    pub kind: u32,
    /// Deterministic integer seed for quake shear orientation and phase.
    pub seed: u32,
    /// Epicentre / impact point in world coordinates.
    pub origin: Vec3,
    /// Peak surface velocity (m/s) at the epicentre (before distance attenuation).
    pub peak_speed: Real,
    /// Cut-off radius (m); beyond this distance the wave contributes zero.
    pub radius: Real,
    /// Pulse or shaking duration (s); clamped to at least one step so 60 Hz never skips it.
    pub duration: Real,
    /// World step at which the wave started (`step_count` when the command ran).
    pub start_step: u64,
}

impl GroundWave {
    /// Effective duration, never narrower than one 60 Hz step.
    #[inline]
    pub fn eff_duration(&self) -> Real {
        if self.duration > STEP_SECONDS {
            self.duration
        } else {
            STEP_SECONDS
        }
    }

    /// Fastest wave front speed for arrival checks (m/s).
    #[inline]
    pub fn fast_speed(&self) -> Real {
        if self.kind == WAVE_QUAKE {
            QUAKE_P_SPEED
        } else {
            IMPACT_SPEED
        }
    }

    /// Slowest wave speed for expiry / trailing-edge checks (m/s).
    #[inline]
    pub fn slow_speed(&self) -> Real {
        if self.kind == WAVE_QUAKE {
            QUAKE_S_SPEED
        } else {
            IMPACT_SPEED
        }
    }

    /// True once the trailing edge has completely passed the cut-off radius.
    #[inline]
    pub fn expired(&self, step: u64) -> bool {
        if step < self.start_step {
            return false;
        }
        let t = (step - self.start_step) as Real * STEP_SECONDS;
        t > self.radius / self.slow_speed() + self.eff_duration() + STEP_SECONDS
    }

    /// Distance attenuation in `[0, 1]`, smoothly reaching zero at `self.radius`.
    #[inline]
    pub fn attenuation(&self, r: Real) -> Real {
        if !(r < self.radius) || !(self.radius > 0.0) {
            return 0.0;
        }
        let q = r / self.radius;
        let tail = 1.0 - q;
        (tail * tail) / (1.0 + r / REF_DIST)
    }

    /// Upper-bound peak surface speed (m/s) that a region centred at `centre` with bounding radius
    /// `bound_radius` can experience during `step`. Returns `0.0` if the wave front has not
    /// reached the region yet or has already passed it, so distant parked craft stay asleep.
    pub fn peak_speed_in_sphere(&self, centre: Vec3, bound_radius: Real, step: u64) -> Real {
        if step < self.start_step || !(self.peak_speed > 0.0) || !(self.radius > 0.0) {
            return 0.0;
        }
        let dx = centre.x - self.origin.x;
        let dz = centre.z - self.origin.z;
        let dist = (dx * dx + dz * dz).sqrt();
        let r_near = if dist > bound_radius { dist - bound_radius } else { 0.0 };
        if r_near >= self.radius {
            return 0.0;
        }
        let r_far = dist + bound_radius;
        let t0 = (step - self.start_step) as Real * STEP_SECONDS;
        let t1 = t0 + STEP_SECONDS;
        let dur = self.eff_duration();
        // Earliest arrival at the closest point of the sphere.
        let t_arrive = r_near / self.fast_speed();
        // Latest end at the farthest point of the sphere.
        let t_end = r_far / self.slow_speed() + dur;
        if t1 < t_arrive || t0 > t_end {
            return 0.0;
        }
        self.peak_speed * self.attenuation(r_near)
    }

    /// Instantaneous surface velocity (m/s) at world position `p` and elapsed time `t` (s).
    pub fn velocity_at(&self, p: Vec3, t: Real) -> Vec3 {
        if !(t >= 0.0) || !(self.peak_speed > 0.0) || !(self.radius > 0.0) {
            return Vec3::ZERO;
        }
        let dx = p.x - self.origin.x;
        let dz = p.z - self.origin.z;
        let r = (dx * dx + dz * dz).sqrt();
        let att = self.attenuation(r);
        if !(att > 0.0) {
            return Vec3::ZERO;
        }
        let (rx, rz) = if r > 1e-6 { (dx / r, dz / r) } else { (1.0, 0.0) };
        let dur = self.eff_duration();

        if self.kind == WAVE_IMPACT {
            let ta = r / IMPACT_SPEED;
            let u = (t - ta) / dur;
            if !(u > 0.0 && u < 1.0) {
                return Vec3::ZERO;
            }
            let s = sin(PI * u);
            let env = s * s;
            let amp = self.peak_speed * att;
            // Outward radial shock + biphasic vertical heave-and-drop.
            let v_rad = amp * env;
            let v_up = amp * 0.75 * sin(2.0 * PI * u) * s;
            return Vec3::new(rx * v_rad, v_up, rz * v_rad);
        }

        if self.kind == WAVE_QUAKE {
            let amp = self.peak_speed * att;
            let mut vx = 0.0;
            let mut vy = 0.0;
            let mut vz = 0.0;

            // Deterministic fault/shear orientation from seed.
            let theta = ((self.seed % 360) as Real) * (PI / 180.0);
            let sx = cos(theta);
            let sz = sin(theta);
            // Transverse direction perpendicular to radial vector.
            let tx = -rz;
            let tz = rx;

            // 1) Fast P-wave: vertical + radial jolt (35% amplitude, 60% of duration).
            let p_dur = if dur * 0.6 > STEP_SECONDS { dur * 0.6 } else { STEP_SECONDS };
            let tp = t - r / QUAKE_P_SPEED;
            if tp > 0.0 && tp < p_dur {
                let up = tp / p_dur;
                let env = sin(PI * up) * exp(-2.0 * up);
                let osc = sin(2.0 * PI * 5.2 * tp + theta);
                let vp = amp * 0.35 * env * osc;
                vx += rx * vp * 0.7;
                vz += rz * vp * 0.7;
                vy += vp;
            }

            // 2) S / surface wave: strong horizontal shear + vertical roll, phase-shifted by r.
            let ts = t - r / QUAKE_S_SPEED;
            if ts > 0.0 && ts < dur {
                let us = ts / dur;
                let ramp = if us < 0.12 { us / 0.12 } else { 1.0 };
                let env = ramp * (1.0 - us) * exp(-1.8 * us);
                // Two incommensurate frequencies create natural irregular shaking while staying
                // 100% deterministic and spatially coherent (differential shear across footprints).
                let w1 = sin(2.0 * PI * 2.4 * ts + theta);
                let w2 = cos(2.0 * PI * 4.1 * ts - 0.5 * theta);
                let v_shear = amp * env * (0.72 * w1 + 0.28 * w2);
                let v_trans = amp * env * 0.45 * sin(2.0 * PI * 3.1 * ts + 1.3 + theta);
                let v_vert = amp * env * 0.32 * cos(2.0 * PI * 3.6 * ts + theta);
                vx += sx * v_shear + tx * v_trans;
                vz += sz * v_shear + tz * v_trans;
                vy += v_vert;
            }

            return Vec3::new(vx, vy, vz);
        }

        Vec3::ZERO
    }

    /// Tick-integrated ground surface velocity (m/s) over `[t0, t0 + STEP_SECONDS]` using
    /// deterministic 3-point Simpson quadrature so narrow shocks are never skipped at 60 Hz.
    pub fn sample_step(&self, p: Vec3, step: u64) -> Vec3 {
        if step < self.start_step {
            return Vec3::ZERO;
        }
        let t0 = (step - self.start_step) as Real * STEP_SECONDS;
        let t_mid = t0 + 0.5 * STEP_SECONDS;
        let t1 = t0 + STEP_SECONDS;
        let v0 = self.velocity_at(p, t0);
        let vm = self.velocity_at(p, t_mid);
        let v1 = self.velocity_at(p, t1);
        (v0 + vm * 4.0 + v1) * (1.0 / 6.0)
    }
}

/// Sum of all active ground waves' tick-integrated surface velocities at `p` during `step`.
pub fn sample_waves(waves: &[GroundWave], p: Vec3, step: u64) -> Vec3 {
    let mut sum = Vec3::ZERO;
    for w in waves {
        sum = sum + w.sample_step(p, step);
    }
    sum
}

/// Maximum peak surface speed across all active waves in a sphere around `centre`.
pub fn peak_speed_in_sphere(waves: &[GroundWave], centre: Vec3, bound_radius: Real, step: u64) -> Real {
    let mut best: Real = 0.0;
    for w in waves {
        let s = w.peak_speed_in_sphere(centre, bound_radius, step);
        if s > best {
            best = s;
        }
    }
    best
}
