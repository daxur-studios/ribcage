//! Shared analytic ground waves for earthquakes and meteor impacts (Stage 1 of
//! `docs/research/ground-wave-and-meteors-design-brief.md`).
//!
//! Pure data and deterministic maths only (no `World` reference, safe for worker threads in
//! `crate::task`). A wave is a bounded-reach analytic **surface displacement** `u(p, t)` (m) that
//! starts at zero and returns smoothly to exact zero when it passes. Over tick `step` (`[t0, t1]`):
//! - `disp_start = u(p, t0)` shifts the contact plane at tick start so
//!   `offset_start(step + 1) == offset_end(step)` with no inter-tick reset.
//! - `vel_step = (u(p, t1) - u(p, t0)) / STEP_SECONDS` gives the exact tick-averaged ground
//!   velocity (no quadrature error on narrow pulses).
//!
//! The contact solver moves the ground contact boundary by `vel_step · h` (normal plane shift +
//! tangent friction slip) without injecting separate body acceleration forces.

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

/// Minimum pulse duration (s): at least two 60 Hz steps so the rising heave and falling return are
/// always resolved across tick boundaries regardless of arrival phase.
pub const MIN_PULSE_DURATION: Real = 2.0 * STEP_SECONDS;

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
    /// Pulse or shaking duration (s); clamped to at least [`MIN_PULSE_DURATION`].
    pub duration: Real,
    /// World step at which the wave started (`step_count` when the command ran).
    pub start_step: u64,
}

impl GroundWave {
    /// Effective duration, never narrower than [`MIN_PULSE_DURATION`].
    #[inline]
    pub fn eff_duration(&self) -> Real {
        if self.duration > MIN_PULSE_DURATION {
            self.duration
        } else {
            MIN_PULSE_DURATION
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

    /// True once the trailing edge has completely passed the cut-off radius (displacement is zero
    /// everywhere inside `radius` for both `t0` and `t1`).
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

    /// Conservative upper-bound peak surface speed (m/s) that a region centred at `centre` with
    /// bounding radius `bound_radius` can experience during `step`. Returns `0.0` if the wave
    /// front has not reached the region yet or has already passed it, so distant parked craft stay
    /// asleep.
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
        let t_arrive = r_near / self.fast_speed();
        let t_end = r_far / self.slow_speed() + dur;
        if t1 < t_arrive || t0 > t_end {
            return 0.0;
        }
        // Quakes superpose P, S, and transverse components; 1.5× is a safe upper bound.
        let margin = if self.kind == WAVE_QUAKE { 1.5 } else { 1.25 };
        self.peak_speed * self.attenuation(r_near) * margin
    }

    /// Analytic ground surface displacement (m) at world position `p` and elapsed time `t` (s).
    /// Smoothly zero before arrival and identically zero after the wave passes (no residual drift).
    pub fn displacement_at(&self, p: Vec3, t: Real) -> Vec3 {
        if !(t > 0.0) || !(self.peak_speed > 0.0) || !(self.radius > 0.0) {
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
            // Smooth C^1 heave-and-return: sin^2(pi * u) rises to peak at u=0.5, returns to 0 at
            // u=1.0. Peak derivative is (pi / dur) * A, so A = v_peak * dur / pi.
            let s = sin(PI * u);
            let env = s * s;
            let amp = self.peak_speed * att * (dur / PI);
            let d_rad = amp * env;
            let d_up = amp * 0.75 * env;
            return Vec3::new(rx * d_rad, d_up, rz * d_rad);
        }

        if self.kind == WAVE_QUAKE {
            let amp = self.peak_speed * att;
            let mut ux = 0.0;
            let mut uy = 0.0;
            let mut uz = 0.0;

            let theta = ((self.seed % 360) as Real) * (PI / 180.0);
            let sx = cos(theta);
            let sz = sin(theta);
            let tx = -rz;
            let tz = rx;

            // 1) Fast P-wave: vertical + radial jolt (35% velocity amplitude, 60% of duration).
            // Enveloped by sin^2(pi * up) so displacement starts and ends at exact zero.
            let p_dur = if dur * 0.6 > MIN_PULSE_DURATION { dur * 0.6 } else { MIN_PULSE_DURATION };
            let tp = t - r / QUAKE_P_SPEED;
            if tp > 0.0 && tp < p_dur {
                let up = tp / p_dur;
                let sp = sin(PI * up);
                let env = sp * sp * exp(-2.0 * up);
                let w_p = 2.0 * PI * 5.2;
                let dp = (amp * 0.35 / w_p) * env * sin(w_p * tp + theta);
                ux += rx * dp * 0.7;
                uz += rz * dp * 0.7;
                uy += dp;
            }

            // 2) S / surface wave: strong horizontal shear + vertical roll, phase-shifted by r.
            // Smooth C^1 ramp-in and tail-out so displacement returns to exact zero at ts == dur.
            let ts = t - r / QUAKE_S_SPEED;
            if ts > 0.0 && ts < dur {
                let us = ts / dur;
                let ramp = if us < 0.12 { us / 0.12 } else { 1.0 };
                let tail = 1.0 - us;
                let env = ramp * ramp * tail * tail * exp(-1.2 * us);
                let w1 = 2.0 * PI * 2.4;
                let w2 = 2.0 * PI * 4.1;
                let wt = 2.0 * PI * 3.1;
                let wv = 2.0 * PI * 3.6;
                let d_shear = amp * env * (0.72 * sin(w1 * ts + theta) / w1 + 0.28 * cos(w2 * ts - 0.5 * theta) / w2);
                let d_trans = amp * env * 0.45 * sin(wt * ts + 1.3 + theta) / wt;
                let d_vert = amp * env * 0.32 * cos(wv * ts + theta) / wv;
                ux += sx * d_shear + tx * d_trans;
                uz += sz * d_shear + tz * d_trans;
                uy += d_vert;
            }

            return Vec3::new(ux, uy, uz);
        }

        Vec3::ZERO
    }

    /// Exact tick-boundary surface displacement at tick start (`disp_start`, m) and tick-averaged
    /// velocity (`(disp_end - disp_start) / STEP_SECONDS`, m/s) over `step`.
    /// Guarantees `disp_start(step + 1) == disp_start(step) + vel_step * STEP_SECONDS`.
    #[inline]
    pub fn sample_step_motion(&self, p: Vec3, step: u64) -> (Vec3, Vec3) {
        if step < self.start_step {
            return (Vec3::ZERO, Vec3::ZERO);
        }
        let t0 = (step - self.start_step) as Real * STEP_SECONDS;
        let t1 = t0 + STEP_SECONDS;
        let u0 = self.displacement_at(p, t0);
        let u1 = self.displacement_at(p, t1);
        (u0, (u1 - u0) * (1.0 / STEP_SECONDS))
    }

    /// Tick-averaged ground surface velocity (m/s) over `step`.
    #[inline]
    pub fn sample_step(&self, p: Vec3, step: u64) -> Vec3 {
        self.sample_step_motion(p, step).1
    }
}

/// Sum of all active ground waves' `(disp_start, vel_step)` at `p` during `step`.
pub fn sample_waves_motion(waves: &[GroundWave], p: Vec3, step: u64) -> (Vec3, Vec3) {
    let mut disp = Vec3::ZERO;
    let mut vel = Vec3::ZERO;
    for w in waves {
        let (u0, v) = w.sample_step_motion(p, step);
        disp = disp + u0;
        vel = vel + v;
    }
    (disp, vel)
}

/// Sum of all active ground waves' tick-averaged surface velocities at `p` during `step`.
pub fn sample_waves(waves: &[GroundWave], p: Vec3, step: u64) -> Vec3 {
    sample_waves_motion(waves, p, step).1
}

/// Conservative summed peak surface speed across all active waves in a sphere around `centre`
/// so multiple individually weak waves that combine above [`WAKE_SPEED`] still wake a craft.
pub fn peak_speed_in_sphere(waves: &[GroundWave], centre: Vec3, bound_radius: Real, step: u64) -> Real {
    let mut total: Real = 0.0;
    for w in waves {
        total += w.peak_speed_in_sphere(centre, bound_radius, step);
    }
    total
}
