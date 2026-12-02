//! Phase 7.4: the water surface.
//!
//! The reference waves are four Gerstner waves of wavelength 20, 35, 60 and 100 m, travelling along
//! directions 0, 0.7, 1.9 and 3.0 rad from the x axis, steepness 1, each with `Q k A = S / 4` so the
//! summed `Q k A` is `S`. `S = 0.9` is the refusal limit (the steepest allowed field).
//!
//! The brute-force reference solves for the undisplaced point under `(x, z)` with 400 plain
//! fixed-point passes using the standard library's sin and cos (the core uses its own and three
//! Newton steps). A pass contracts the error by at most `S`, so `0.9^400` is far below anything
//! measured. The test statement is: the core's height is within 1 mm of it on the reference waves.
//! Measured errors are printed with `--nocapture`.

use beam_core::command::*;
use beam_core::maths::TAU;
use beam_core::real::Real;
use beam_core::sim::{physics_hash, state_hash};
use beam_core::water::{Water, MAX_FOLD};
use beam_core::world::World;
use beam_core::STEP_SECONDS;

const LENGTHS: [Real; 4] = [20.0, 35.0, 60.0, 100.0];
const DIRS: [Real; 4] = [0.0, 0.7, 1.9, 3.0];

fn rec(kind: u32, f: [Real; 6]) -> Command {
    Command { kind, a: 0, b: 0, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

/// A world with water at `level` and the given waves `(dir_x, dir_z, length, amp, q)`.
fn sea(level: Real, waves: &[(Real, Real, Real, Real, Real)]) -> World {
    let mut w = World::new();
    let mut cmds = vec![rec(CMD_SET_WATER, [level, 1025.0, 0.0, 0.0, 0.0, 0.0])];
    for &(dx, dz, l, a, q) in waves {
        cmds.push(rec(CMD_ADD_WAVE, [dx, dz, l, a, q, 0.0]));
    }
    let r = apply(&mut w, &cmds);
    assert!(r.iter().all(|&x| x != REJECTED), "setup refused: {r:?}");
    w
}

fn reference(level: Real, sum: Real) -> World {
    let waves: Vec<_> = (0..4)
        .map(|i| {
            let k = TAU / LENGTHS[i];
            (DIRS[i].cos(), DIRS[i].sin(), LENGTHS[i], sum / 4.0 / k, 1.0)
        })
        .collect();
    sea(level, &waves)
}

/// Height by plain fixed point with library maths (the independent reference).
fn brute(water: &Water, x: Real, z: Real, step: u64) -> Real {
    let psi: Vec<Real> = water.waves[..water.count as usize]
        .iter()
        .map(|w| w.omega * ((step % w.period as u64) as Real * STEP_SECONDS))
        .collect();
    let (mut x0, mut z0) = (x, z);
    for _ in 0..400 {
        let (mut px, mut pz) = (x, z);
        for (i, w) in water.waves[..water.count as usize].iter().enumerate() {
            let s = (w.k * (w.dx * x0 + w.dz * z0) - psi[i]).sin();
            px += w.q * w.amp * w.dx * s;
            pz += w.q * w.amp * w.dz * s;
        }
        x0 = px;
        z0 = pz;
    }
    let mut h = water.level;
    for (i, w) in water.waves[..water.count as usize].iter().enumerate() {
        h += w.amp * (w.k * (w.dx * x0 + w.dz * z0) - psi[i]).cos();
    }
    h
}

/// Largest height error against the brute-force search over a grid of places and steps.
fn worst_error(w: &World, n: u32) -> Real {
    let mut worst: Real = 0.0;
    for step in [0u64, 37, 211, 1000, 12345] {
        for i in -12..=12 {
            for j in -12..=12 {
                let (x, z) = (i as Real * 13.7 + 0.31, j as Real * 11.3 - 0.17);
                let h = w.water.sample_with(x, z, 0.0, step, n).height;
                worst = worst.max((h - brute(&w.water, x, z, step)).abs());
            }
        }
    }
    worst
}

#[test]
fn still_water_is_flat_at_its_level() {
    let mut w = sea(2.5, &[]);
    for step in [0u64, 1, 999] {
        w.step_count = step;
        for (x, z) in [(0.0, 0.0), (-40.0, 17.5), (1e3, -1e3)] {
            let s = w.water.sample(x, z, 3.0, step);
            assert_eq!(s.height, 2.5);
            assert_eq!((s.normal.x, s.normal.y, s.normal.z), (0.0, 1.0, 0.0));
            assert_eq!((s.velocity.x, s.velocity.y, s.velocity.z), (0.0, 0.0, 0.0));
        }
    }
}

#[test]
fn height_matches_brute_force_on_the_reference_waves() {
    let mut table = String::new();
    for sum in [0.9, 0.6, 0.3] {
        let w = reference(0.0, sum);
        assert!((w.water.fold() - sum).abs() < 1e-12);
        let e3 = worst_error(&w, 3);
        table += &format!("S={sum}: 3 Newton steps {e3:e} m (worst of 5 steps x 625 places); 4 steps {:e} m\n", worst_error(&w, 4));
        assert!(e3 < 1e-3, "S={sum}: {e3} m");
    }
    println!("{table}");
}

#[test]
fn aligned_waves_at_the_limit_are_the_worst_case() {
    // Every wave along +x: the Jacobian's smallest eigenvalue reaches 1 - S, the slowest to converge.
    let waves: Vec<_> = LENGTHS
        .iter()
        .map(|&l| (1.0, 0.0, l, 0.9 / 4.0 / (TAU / l), 1.0))
        .collect();
    let w = sea(0.0, &waves);
    let e = worst_error(&w, 3);
    println!("aligned waves, S=0.9: 3 Newton steps {e:e} m");
    assert!(e < 5e-3, "{e} m");
}

#[test]
fn the_field_repeats_exactly_after_the_least_common_period() {
    let mut w = reference(1.0, 0.9);
    let lcm = w.water.common_period();
    assert!(lcm > 1 && lcm < u64::MAX);
    for step in [0u64, 5, 123] {
        for (x, z) in [(3.0, 4.0), (-70.0, 12.5), (0.0, 0.0)] {
            let a = w.water.sample(x, z, 2.0, step);
            let b = w.water.sample(x, z, 2.0, step + lcm);
            assert_eq!(a, b);
            w.step_count = step + 2 * lcm;
            assert_eq!(w.water.sample(x, z, 2.0, w.step_count), a);
        }
    }
    // And it moves in between.
    assert_ne!(w.water.height(3.0, 4.0, 0), w.water.height(3.0, 4.0, 7));
}

#[test]
fn orbital_velocity_matches_the_formula_at_the_surface_and_one_wavelength_down() {
    let length = 30.0;
    let k = TAU / length;
    let (dx, dz) = (DIRS[1].cos(), DIRS[1].sin());
    let q = 0.8;
    let amp = 0.3 / (q * k);
    let w = sea(0.0, &[(dx, dz, length, amp, q)]);
    let wave = w.water.waves[0];
    let step = 91u64;
    let psi = wave.omega * ((step % wave.period as u64) as Real * STEP_SECONDS);
    for (x0, z0) in [(2.0, 3.0), (-11.0, 5.5), (40.0, -22.0)] {
        let th = k * (dx * x0 + dz * z0) - psi;
        let (s, c) = (th.sin(), th.cos());
        let (px, pz) = (x0 - q * amp * dx * s, z0 - q * amp * dz * s);
        for depth in [0.0, length] {
            let e = (-k * depth).exp();
            let want = [q * amp * wave.omega * dx * c * e, amp * wave.omega * s * e, q * amp * wave.omega * dz * c * e];
            let got = w.water.sample(px, pz, depth, step);
            for (g, t) in [got.velocity.x, got.velocity.y, got.velocity.z].iter().zip(want) {
                assert!((g - t).abs() < 1e-6, "depth {depth}: {g} vs {t}");
            }
            assert!((got.height - amp * c).abs() < 1e-6);
        }
    }
    // One wavelength down the motion is e^(-2π) of the surface's.
    let top = w.water.sample(10.0, 10.0, 0.0, step).velocity;
    let deep = w.water.sample(10.0, 10.0, length, step).velocity;
    assert!((deep.y / top.y - (-TAU).exp()).abs() < 1e-12);
}

#[test]
fn the_normal_is_the_slope_of_the_height() {
    let w = reference(0.0, 0.3);
    let step = 400;
    let eps = 1e-4;
    for (x, z) in [(0.0, 0.0), (17.0, -9.0), (-33.0, 41.0)] {
        let n = w.water.sample(x, z, 0.0, step).normal;
        let hx = (w.water.height(x + eps, z, step) - w.water.height(x - eps, z, step)) / (2.0 * eps);
        let hz = (w.water.height(x, z + eps, step) - w.water.height(x, z - eps, step)) / (2.0 * eps);
        let len = (hx * hx + 1.0 + hz * hz).sqrt();
        assert!((n.x + hx / len).abs() < 1e-5 && (n.y - 1.0 / len).abs() < 1e-5 && (n.z + hz / len).abs() < 1e-5);
        assert!((n.x * n.x + n.y * n.y + n.z * n.z - 1.0).abs() < 1e-12);
    }
}

#[test]
fn refusals_leave_the_water_unchanged() {
    let mut w = World::new();
    // No water set yet: a wave is refused.
    let r = apply(&mut w, &[rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.1, 1.0, 0.0])]);
    assert_eq!(r, vec![REJECTED]);
    assert!(!w.water.ever);
    let bad_set = apply(&mut w, &[rec(CMD_SET_WATER, [Real::NAN, 1025.0, 0.0, 0.0, 0.0, 0.0]), rec(CMD_SET_WATER, [0.0, -1.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(bad_set, vec![REJECTED, REJECTED]);
    assert!(!w.water.ever);
    apply(&mut w, &[rec(CMD_SET_WATER, [0.0, 1025.0, 0.0, 0.0, 0.0, 0.0])]);
    let k = TAU / 30.0;
    let ok = rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.2 / k, 1.0, 0.0]);
    assert_eq!(apply(&mut w, &[ok]), vec![0]);
    let before = w.water;
    let refused = [
        rec(CMD_ADD_WAVE, [0.0, 0.0, 30.0, 0.1, 1.0, 0.0]),            // no direction
        rec(CMD_ADD_WAVE, [1.0, 0.0, 0.0, 0.1, 1.0, 0.0]),             // no wavelength
        rec(CMD_ADD_WAVE, [1.0, 0.0, -5.0, 0.1, 1.0, 0.0]),            // negative wavelength
        rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, -0.1, 1.0, 0.0]),           // negative amplitude
        rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.1, -1.0, 0.0]),           // negative steepness
        rec(CMD_ADD_WAVE, [1.0, 0.0, Real::INFINITY, 0.1, 1.0, 0.0]),  // not finite
        rec(CMD_ADD_WAVE, [1.0, 0.0, 0.001, 0.0, 1.0, 0.0]),            // period under two steps
        rec(CMD_ADD_WAVE, [1.0, 0.0, 1.0e15, 0.0, 1.0, 0.0]),          // period over 2^24 steps
        rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.8 / k, 1.0, 0.0]),        // 0.2 + 0.8 passes 0.9
    ];
    assert!(apply(&mut w, &refused).iter().all(|&x| x == REJECTED));
    assert_eq!(w.water, before);
    // Exactly the limit is allowed; the fifth wave never is.
    assert_eq!(apply(&mut w, &[rec(CMD_ADD_WAVE, [0.0, 1.0, 30.0, (MAX_FOLD - 0.2) / k, 1.0, 0.0])]), vec![1]);
    let more = apply(&mut w, &[rec(CMD_ADD_WAVE, [0.0, 1.0, 30.0, 0.0, 0.0, 0.0]), rec(CMD_ADD_WAVE, [0.0, 1.0, 30.0, 0.0, 0.0, 0.0]), rec(CMD_ADD_WAVE, [0.0, 1.0, 30.0, 0.0, 0.0, 0.0])]);
    assert_eq!(more, vec![2, 3, REJECTED]);
    // Setting the water again clears the waves.
    apply(&mut w, &[rec(CMD_SET_WATER, [4.0, 1000.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!((w.water.count, w.water.level, w.water.density), (0, 4.0, 1000.0));
}

#[test]
fn periods_snap_to_whole_steps_within_half_a_step() {
    let w = reference(0.0, 0.5);
    for wave in &w.water.waves {
        let natural = (9.81 * wave.k).sqrt();
        let periods = TAU / natural / STEP_SECONDS;
        assert!((wave.period as Real - periods).abs() <= 0.5);
        assert!((wave.omega * wave.period as Real * STEP_SECONDS - TAU).abs() < 1e-12);
    }
}

#[test]
fn water_enters_the_hashes_only_once_set() {
    let plain = World::new();
    let mut w = World::new();
    assert_eq!(state_hash(&plain), state_hash(&w));
    assert_eq!(physics_hash(&plain), physics_hash(&w));
    apply(&mut w, &[rec(CMD_SET_WATER, [0.0, 1025.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_ne!(state_hash(&plain), state_hash(&w));
    assert_ne!(physics_hash(&plain), physics_hash(&w));
    let h0 = state_hash(&w);
    apply(&mut w, &[rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.1, 1.0, 0.0])]);
    assert_ne!(h0, state_hash(&w));
    // Same commands, same hash.
    let a = sea(1.0, &[(1.0, 0.0, 30.0, 0.1, 1.0)]);
    let b = sea(1.0, &[(1.0, 0.0, 30.0, 0.1, 1.0)]);
    assert_eq!(state_hash(&a), state_hash(&b));
    assert_eq!(physics_hash(&a), physics_hash(&b));
}

/// Phase 15.5: a phase at or below `WRAP_FROM` keeps its bits; above it the reduced phase gives the
/// sine and cosine of the unreduced one (the library's, which reduces exactly) to 1e-12.
#[test]
fn far_phases_reduce_to_the_same_sine() {
    use beam_core::maths::sin_cos;
    use beam_core::water::{wrap_phase, WRAP_FROM};
    for t in [0.0, -0.0, 1.0, -3.5, 12_345.678, WRAP_FROM, -WRAP_FROM] {
        assert_eq!(wrap_phase(t).to_bits(), (t as Real).to_bits());
    }
    assert!(wrap_phase(Real::NAN).is_nan());
    assert_eq!(wrap_phase(Real::INFINITY), Real::INFINITY);
    let mut worst: Real = 0.0;
    let mut t: Real = WRAP_FROM * 1.000_001;
    while t < 3e10 {
        for th in [t, -t, t + 0.25, t * 1.37] {
            let r = wrap_phase(th);
            assert!(r.abs() <= 3.15, "{th} -> {r}");
            let (s, c) = sin_cos(r);
            worst = worst.max((s - th.sin()).abs()).max((c - th.cos()).abs());
        }
        t *= 1.7;
    }
    println!("far phases 1e5 to 3e10 rad: worst |sin, cos error| {worst:e}");
    assert!(worst < 1e-12, "{worst}");
}

/// Phase 15.5: the core's height at 1e7 m and 1e9 m (past the old NaN at about 3,180 km) agrees
/// with the brute-force search that uses the library's sine on the unreduced phase.
#[test]
fn the_sea_is_defined_and_exact_far_from_the_origin() {
    let w = reference(0.0, 0.9);
    let mut worst: Real = 0.0;
    for d in [1e7, -1e7, 1e9, -1e9] {
        for step in [0u64, 211, 12345] {
            for (u, v) in [(0.31, -0.17), (13.7, 11.3), (-40.0, 25.0)] {
                for (x, z) in [(d + u, v), (u, d + v), (d + u, d + v)] {
                    let s = w.water.sample(x, z, 1.0, step);
                    assert!(s.height.is_finite() && s.normal.y.is_finite() && s.velocity.y.is_finite());
                    worst = worst.max((s.height - brute(&w.water, x, z, step)).abs());
                }
            }
        }
    }
    println!("far sea at 1e7 and 1e9 m: worst height error against brute force {worst:e} m");
    assert!(worst < 1e-3, "{worst} m");
}
