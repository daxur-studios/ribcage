//! Sliders (plan 014, phase 14.2, check J3). Every bound is stated where it is checked, and ER 014
//! records the measured numbers (run with `--nocapture` to see them).
//!
//! The scenes: a rail (side A, the line `a0 → a1`, pinned, one rigid body or a live lattice) and a
//! carriage (side B, `b0` and `b1` on the line, a rigid body or a live lattice), each with a box of
//! eight 1 kg corners whose centre sits off the line, so pushes along the line turn the parts.

use beam_core::command::*;
use beam_core::event::EVENT_JOINT_BROKEN;
use beam_core::joint::{JOINT_FREE, JOINT_ROTOR, JOINT_SERVO, JOINT_SLIDER};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;

const NO_PARENT: u32 = u32::MAX;
const NO_BODY: u32 = u32::MAX;
const G: Real = 9.81;
/// Height of every scene. These worlds have no ground, and at the origin coordinate rounding stays
/// below the momentum bounds (at 100 m it reached 2e-10).
const Y0: Real = 0.0;
/// The drive's and lock's force is `Δλ / h²` with `|Δλ|` clamped to `F · h²`, so it can round
/// above the cap by a few ulps and no more.
const CAP_SLACK: Real = 1e-12;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Pinned,
    Live,
    Body,
}

/// Adds a part: each `(position, mass)` a node. Returns the node ids in the order given.
fn part(w: &mut World, kind: Kind, nodes: &[(Vec3, Real)]) -> Vec<u32> {
    let seg = if kind == Kind::Pinned {
        None
    } else {
        w.add_segment(NO_PARENT, 0, 0.01, 1e-5)
    };
    let mut ids = Vec::new();
    for &(p, m) in nodes {
        let inv = if kind == Kind::Pinned { 0.0 } else { 1.0 / m };
        let n = w.add_node(p, inv, 0.05).index;
        if let Some(s) = seg {
            assert!(w.assign_node_segment(n, s));
        }
        ids.push(n);
    }
    match kind {
        Kind::Live => {
            for x in 0..ids.len() {
                for y in (x + 1)..ids.len() {
                    let rest = (nodes[x].0 - nodes[y].0).length();
                    let spec = BeamSpec {
                        rest,
                        compliance: 1e-9,
                        damping: 0.0,
                        yield_strain: 1e9,
                        break_strain: 1e9,
                    };
                    w.add_beam(ids[x], ids[y], spec);
                }
            }
        }
        Kind::Body => {
            w.make_rigid(&[seg.unwrap()]).expect("a part is not degenerate");
        }
        Kind::Pinned => {}
    }
    ids
}

/// The eight corners `centre + (±a, ±b, ±c)`, each of 1 kg.
fn corners(centre: Vec3, a: Real, b: Real, c: Real) -> Vec<(Vec3, Real)> {
    (0..8)
        .map(|k| {
            let sx = if k & 1 != 0 { a } else { -a };
            let sy = if k & 2 != 0 { b } else { -b };
            let sz = if k & 4 != 0 { c } else { -c };
            (centre + Vec3::new(sx, sy, sz), 1.0)
        })
        .collect()
}

struct Rig {
    w: World,
    rail: Vec<u32>,
    cart: Vec<u32>,
    j: u32,
}

/// A rail along `dir` (unit, x or y) through `(0, Y0, 0)`: axis nodes at `∓2` along it and a
/// reference node 0.5 m off it; unless pinned, with a box of 1 kg corners centred 0.3 m to the
/// other side. The carriage: axis nodes at `∓0.5` along the line, a reference node 0.5 m off it
/// in z, and a box centred 0.3 m off the line (side `off`). Limits `min` and `max`.
fn rig(rail: Kind, cart: Kind, dir: Vec3, min: Real, max: Real) -> Rig {
    let mut w = World::new();
    let o = Vec3::new(0.0, Y0, 0.0);
    // The side direction: perpendicular to the line, in the xy plane.
    let side = Vec3::new(-dir.y, dir.x, 0.0);
    let mut a = vec![
        (o - dir * 2.0, 0.1),
        (o + dir * 2.0, 0.1),
        (o + side * 0.5, 0.1),
    ];
    if rail != Kind::Pinned {
        let c = o - side * 0.3;
        let (ex, ey) = if dir.x != 0.0 { (1.5, 0.2) } else { (0.2, 1.5) };
        a.extend(corners(c, ex, ey, 0.3));
    }
    let mut b = vec![
        (o - dir * 0.5, 0.1),
        (o + dir * 0.5, 0.1),
        (o + Vec3::new(0.0, 0.0, 0.5), 0.1),
    ];
    b.extend(corners(o + side * 0.3, 0.25, 0.25, 0.25));
    let rail = part(&mut w, rail, &a);
    let cart = part(&mut w, cart, &b);
    let j = w
        .add_slider([rail[0], rail[1], rail[2], cart[0], cart[1], cart[2]], min, max)
        .expect("slider");
    Rig { w, rail, cart, j }
}

/// Mass, linear momentum and angular momentum about the centre of mass of the listed nodes
/// (loose ones from their own state, each rigid body once from its centre, velocity, spin and
/// inertia, which are its riders' sums).
fn momentum(w: &World, ids: &[u32]) -> (Real, Vec3, Vec3, Vec3) {
    let mut bodies: Vec<u32> = Vec::new();
    let mut loose: Vec<u32> = Vec::new();
    for &i in ids {
        let b = w.node_body[i as usize];
        if b == NO_BODY {
            loose.push(i);
        } else if !bodies.contains(&b) {
            bodies.push(b);
        }
    }
    let (mut m, mut mx, mut p) = (0.0, Vec3::ZERO, Vec3::ZERO);
    for &i in &loose {
        let mi = 1.0 / w.inv_mass[i as usize];
        m += mi;
        mx = mx + w.pos[i as usize] * mi;
        p = p + w.vel[i as usize] * mi;
    }
    for &b in &bodies {
        let mb = w.body_mass[b as usize];
        m += mb;
        mx = mx + w.body_centre[b as usize] * mb;
        p = p + w.body_vel[b as usize] * mb;
    }
    let c = mx / m;
    let mut l = Vec3::ZERO;
    for &i in &loose {
        let mi = 1.0 / w.inv_mass[i as usize];
        l = l + (w.pos[i as usize] - c).cross(w.vel[i as usize] * mi);
    }
    for &b in &bodies {
        let u = b as usize;
        l = l + (w.body_centre[u] - c).cross(w.body_vel[u] * w.body_mass[u]);
        l = l + w.body_world_inertia(b).mul_vec(w.body_omega[u]);
    }
    (m, p, l, c)
}

/// Kinetic plus gravity energy of the listed nodes, from the same state as [`momentum`].
fn energy(w: &World, ids: &[u32]) -> Real {
    let mut bodies: Vec<u32> = Vec::new();
    let mut e = 0.0;
    for &i in ids {
        let u = i as usize;
        if w.inv_mass[u] == 0.0 {
            continue;
        }
        let b = w.node_body[u];
        if b == NO_BODY {
            let m = 1.0 / w.inv_mass[u];
            e += 0.5 * m * w.vel[u].length_squared() + m * G * w.pos[u].y;
        } else if !bodies.contains(&b) {
            bodies.push(b);
            let s = b as usize;
            let m = w.body_mass[s];
            let om = w.body_omega[s];
            e += 0.5 * m * w.body_vel[s].length_squared()
                + 0.5 * om.dot(w.body_world_inertia(b).mul_vec(om))
                + m * G * w.body_centre[s].y;
        }
    }
    e
}

fn mass_of(w: &World, ids: &[u32]) -> Real {
    momentum(w, ids).0
}

/// Sets every listed movable node's velocity, and each rigid body's, to `v` (no spin).
fn push(w: &mut World, ids: &[u32], v: Vec3) {
    for &i in ids {
        let u = i as usize;
        if w.inv_mass[u] == 0.0 {
            continue;
        }
        w.vel[u] = v;
        let b = w.node_body[u];
        if b != NO_BODY {
            w.body_vel[b as usize] = v;
        }
    }
}

/// The carriage's x along the line, recorded once per step.
fn run(r: &mut Rig, steps: usize) -> Vec<Real> {
    (0..steps)
        .map(|_| {
            step(&mut r.w);
            r.w.joint_angle[r.j as usize]
        })
        .collect()
}

/// Times (in steps) at which `x − level` crosses zero upward, linearly interpolated.
fn up_crossings(xs: &[Real], level: Real) -> Vec<Real> {
    let mut t = Vec::new();
    for k in 1..xs.len() {
        let (a, b) = (xs[k - 1] - level, xs[k] - level);
        if a < 0.0 && b >= 0.0 {
            t.push((k - 1) as Real + a / (a - b));
        }
    }
    t
}

const K: Real = 1000.0;

/// J3, frequency: an 8.3 kg carriage (a body or a live lattice) on a pinned horizontal rail, an
/// undamped 1 kN/m spring whose rest is 0.1 m from the build pose, released from the build pose.
/// Bound: the period from the up-crossings over 10 s is within 2% of `2π / sqrt(k / m)`.
#[test]
fn slider_spring_rings_at_sqrt_k_over_m() {
    for cart in [Kind::Body, Kind::Live] {
        let mut r = rig(Kind::Pinned, cart, Vec3::new(1.0, 0.0, 0.0), Real::NEG_INFINITY, Real::INFINITY);
        assert!(r.w.set_slider_spring(r.j, K, 0.0, 0.1));
        let m = mass_of(&r.w, &r.cart);
        let xs = run(&mut r, 600);
        let ups = up_crossings(&xs, 0.1);
        assert!(ups.len() >= 10, "{cart:?}: {} crossings", ups.len());
        let period = (ups[ups.len() - 1] - ups[0]) / (ups.len() - 1) as Real * STEP_SECONDS;
        let expect = 2.0 * std::f64::consts::PI as Real / (K / m).sqrt();
        let err = (period - expect).abs() / expect;
        let amp = xs.iter().fold(0.0 as Real, |a, &x| a.max((x - 0.1).abs()));
        println!("{cart:?} cart {m} kg: period {period:.6} s, sqrt(k/m) gives {expect:.6} s, error {err:.3e}; amplitude {amp:.5} m");
        assert!(err < 0.02, "{cart:?}: period error {err}");
    }
}

/// J3, energy: the frequency scene with a body carriage, ten minutes of steps. Energy is the
/// carriage's kinetic and gravity energy plus the spring's `½ k (x − rest)²`, less the gravity
/// energy it starts with, so it is the ringing's own (5 J at the start). Bounds: the largest energy
/// in each minute is no more than 1e-9 of the start's above the previous minute's (no gain of more
/// than 1e-9 per minute), and the last minute's is below the first's.
///
/// The spring is XPBD solved to convergence each substep, an implicit step, so it loses energy at
/// `ω² h` (amplitude at `ω² h / 2`, 0.25 /s at this carriage's four substeps), as the engine's
/// beams do: the ringing is gone well inside the ten minutes. ER 014 records it.
#[test]
fn slider_spring_gains_no_energy_over_ten_minutes() {
    let mut r = rig(Kind::Pinned, Kind::Body, Vec3::new(1.0, 0.0, 0.0), Real::NEG_INFINITY, Real::INFINITY);
    assert!(r.w.set_slider_spring(r.j, K, 0.0, 0.1));
    let total = |r: &Rig| {
        let x = r.w.joint_angle[r.j as usize];
        energy(&r.w, &r.cart) + 0.5 * K * (x - 0.1) * (x - 0.1)
    };
    let base = energy(&r.w, &r.cart);
    let start = total(&r) - base;
    let mut peaks = vec![Real::NEG_INFINITY; 10];
    for k in 0..36_000usize {
        step(&mut r.w);
        let e = total(&r) - base;
        let minute = k / 3600;
        peaks[minute] = peaks[minute].max(e);
    }
    let worst = (1..10)
        .map(|k| (peaks[k] - peaks[k - 1]) / start)
        .fold(Real::NEG_INFINITY, Real::max);
    println!("10 min: ringing energy at the start {start:.6} J, first minute's peak {:.6e} J, last minute's {:.6e} J; worst minute-on-minute change {worst:+.3e} of the start", peaks[0], peaks[9]);
    assert!(worst <= 1e-9, "a minute gained {worst} of the energy");
    assert!(peaks[9] < peaks[0], "ten minutes gained energy");
}

/// One free pair for [`slider_between_free_bodies_keeps_momentum`]: the carriage sent along the
/// line at 1 m/s and the rail back so the pair's momentum starts at zero, `loaded` with a spring,
/// a damper, a servo and ±0.6 m limits (hit within the run) or with none of them. Two seconds in
/// free fall at the substep rule `rule`. Returns the worst linear error (of `M g t`), the worst
/// angular error (of `|L0|`) and `|L0|`.
fn free_pair(ka: Kind, kb: Kind, loaded: bool, rule: SubstepRule) -> (Real, Real, Real) {
    let lim = if loaded { 0.6 } else { Real::INFINITY };
    let mut r = rig(ka, kb, Vec3::new(1.0, 0.0, 0.0), -lim, lim);
    if loaded {
        assert!(r.w.set_slider_spring(r.j, 2000.0, 30.0, 0.15));
        assert!(r.w.set_joint_target(r.j, JOINT_SERVO, 0.3, 0.5, 300.0));
    }
    let (mb, ma) = (mass_of(&r.w, &r.cart), mass_of(&r.w, &r.rail));
    push(&mut r.w, &r.cart.clone(), Vec3::new(1.0, 0.0, 0.0));
    push(&mut r.w, &r.rail.clone(), Vec3::new(-mb / ma, 0.0, 0.0));
    let all: Vec<u32> = r.rail.iter().chain(r.cart.iter()).copied().collect();
    let (m, p0, l0, _) = momentum(&r.w, &all);
    assert!(p0.length() < 1e-12 * m, "start momentum {p0:?}");
    let mut worst_p: Real = 0.0;
    let mut worst_l: Real = 0.0;
    for k in 1..=120 {
        step_with_rule(&mut r.w, rule);
        let (_, p, l, _) = momentum(&r.w, &all);
        let t = k as Real * STEP_SECONDS;
        let fall = Vec3::new(0.0, -G * m * t, 0.0);
        worst_p = worst_p.max((p - fall).length() / (G * m * t));
        worst_l = worst_l.max((l - l0).length() / l0.length());
    }
    (worst_p, worst_l, l0.length())
}

/// J3, momentum: two free parts (each a body or a live lattice) joined by a slider; the box
/// centres sit off the line, so the pair starts with angular momentum about its centre of mass
/// and every push along the line turns both parts.
///
/// Bounds, two bodies: linear momentum stays `−M g t` to 1e-12 of `M g t`, loaded or not (every
/// push is a pair), and sliding free (no spring, damper, drive or limit) the angular momentum stays
/// its start to 1e-11 of `|L0|` (the twist couple and the line pushes cancel to rounding). With a
/// live lattice in the pair the rounding is the lattice's own: its stiff beams at 32 substeps drift
/// one lattice alone, with no slider, by 5e-11 of `M g t` in two seconds, so 1e-10 linear and 1e-8
/// angular (free slide).
///
/// Loaded, angular momentum is kept only to the step, as for the engine's beams and contacts: a
/// push off a part's centre turns it and its spin is derived from positions, so it is truncation,
/// bounded at 1e-3 of `|L0|`, and on the live pairs it falls at least threefold at a quarter of the
/// substep (the body pair stays at the minimum four substeps either way). A 2 kN/m beam between the
/// same parts in place of the slider drifts the same way. The plan's 1e-12 for angular momentum
/// holds for the free slide of two bodies only; ER 014 records it.
#[test]
fn slider_between_free_bodies_keeps_momentum() {
    let quarter = SubstepRule { c: SubstepRule::DEFAULT.c / 4.0, max: 4 * SubstepRule::DEFAULT.max };
    for (ka, kb) in [(Kind::Body, Kind::Body), (Kind::Body, Kind::Live), (Kind::Live, Kind::Body), (Kind::Live, Kind::Live)] {
        let (fp, fl, l0) = free_pair(ka, kb, false, SubstepRule::DEFAULT);
        let (lp, ll, _) = free_pair(ka, kb, true, SubstepRule::DEFAULT);
        println!("{ka:?}-{kb:?}: |L0| {l0:.4} kg·m²/s; free slide linear {fp:.3e}, angular {fl:.3e}; loaded linear {lp:.3e}, angular {ll:.3e}");
        let bodies = ka == Kind::Body && kb == Kind::Body;
        let (lin, ang) = if bodies { (1e-12, 1e-11) } else { (1e-10, 1e-8) };
        assert!(fp < lin && lp < lin, "{ka:?}-{kb:?}: linear {fp} free, {lp} loaded");
        assert!(fl < ang, "{ka:?}-{kb:?}: free slide angular {fl}");
        assert!(ll < 1e-3, "{ka:?}-{kb:?}: loaded angular {ll}");
        if !bodies {
            let (_, lq, _) = free_pair(ka, kb, true, quarter);
            println!("  loaded angular at a quarter of the substep {lq:.3e}");
            assert!(lq < ll / 3.0, "{ka:?}-{kb:?}: the angular drift falls with the substep");
        }
    }
}

/// J3, limit: the carriage at 5 m/s along a pinned rail into its 0.2 m travel limit, no spring.
/// Bounds: its energy never rises above its start by more than 1e-9 of it, it stops at the limit
/// (never more than 1 mm past), and it does not bounce back faster than it came.
#[test]
fn limit_hit_at_five_metres_a_second_gains_no_energy() {
    for cart in [Kind::Body, Kind::Live] {
        let mut r = rig(Kind::Pinned, cart, Vec3::new(1.0, 0.0, 0.0), -0.2, 0.2);
        push(&mut r.w, &r.cart.clone(), Vec3::new(5.0, 0.0, 0.0));
        let e0 = energy(&r.w, &r.cart);
        let ke0 = 0.5 * mass_of(&r.w, &r.cart) * 25.0;
        let mut worst: Real = Real::NEG_INFINITY;
        let mut past: Real = 0.0;
        for _ in 0..120 {
            step(&mut r.w);
            worst = worst.max(energy(&r.w, &r.cart) - e0);
            past = past.max(r.w.joint_angle[r.j as usize] - 0.2);
        }
        let ke = energy(&r.w, &r.cart) - (e0 - ke0);
        println!("{cart:?}: 5 m/s into the limit, worst energy rise {:+.3e} of the start's kinetic, kinetic after {ke:.4} J of {ke0:.4} J, worst overshoot {past:.3e} m", worst / ke0);
        assert!(worst <= 1e-9 * ke0, "{cart:?}: energy rose by {worst} J");
        assert!(past < 1e-3, "{cart:?}: overshoot {past} m");
    }
}

/// The frequency scene with damper `c`, ten seconds: the rate at which the peaks of `x − rest`
/// fall, from the first to the last.
fn decay_rate(cart: Kind, c: Real) -> (Real, Real) {
    let mut r = rig(Kind::Pinned, cart, Vec3::new(1.0, 0.0, 0.0), Real::NEG_INFINITY, Real::INFINITY);
    assert!(r.w.set_slider_spring(r.j, K, c, 0.1));
    let m = mass_of(&r.w, &r.cart);
    let xs = run(&mut r, 600);
    let peaks: Vec<(usize, Real)> = (1..xs.len() - 1)
        .filter(|&k| xs[k] > xs[k - 1] && xs[k] >= xs[k + 1] && xs[k] > 0.1)
        .map(|k| (k, xs[k] - 0.1))
        .collect();
    assert!(peaks.len() >= 4, "{} peaks", peaks.len());
    let (k0, a0) = peaks[0];
    let (k1, a1) = peaks[peaks.len() - 1];
    ((a0 / a1).ln() / ((k1 - k0) as Real * STEP_SECONDS), m)
}

/// The damper: the frequency scene with a 20 N·s/m damper, a body and a live carriage. Bound: the
/// peaks fall at `c / 2m` within 5% above the undamped spring's own (implicit) decay.
#[test]
fn slider_damper_decays_at_c_over_two_m() {
    let c = 20.0;
    for cart in [Kind::Body, Kind::Live] {
        let (own, _) = decay_rate(cart, 0.0);
        let (rate, m) = decay_rate(cart, c);
        let expect = c / (2.0 * m);
        let err = (rate - own - expect).abs() / expect;
        println!("{cart:?} damper: decay {rate:.5} /s, the spring's own {own:.5} /s, c/2m {expect:.5} /s, error {err:.3e}");
        assert!(err < 0.05, "{cart:?}: decay rate error {err}");
    }
}

/// The servo on a vertical rail: a body carriage (81 N of weight) driven up to 0.3 m at 0.5 m/s
/// with a 200 N cap gets there at its rate and holds; with a 50 N cap it cannot lift and slides
/// to its lower limit. Bounds: at 0.3 s within 1e-2 m of 0.15 m; from 1.2 s within 1e-3 m of
/// 0.3; the force never above the cap; the weak drive ends at the limit within 1 mm.
#[test]
fn slider_servo_drives_to_a_position_within_its_force_cap() {
    let mut r = rig(Kind::Pinned, Kind::Body, Vec3::new(0.0, 1.0, 0.0), -0.5, 0.5);
    assert!(r.w.set_joint_target(r.j, JOINT_SERVO, 0.3, 0.5, 200.0));
    let mut peak: Real = 0.0;
    let mut xs = Vec::new();
    for _ in 0..120 {
        step(&mut r.w);
        peak = peak.max(r.w.joint_peak[r.j as usize]);
        xs.push(r.w.joint_angle[r.j as usize]);
    }
    let mid = xs[17];
    let hold = xs[72..].iter().map(|&x| (x - 0.3).abs()).fold(0.0, Real::max);
    let force = r.w.joint_torque[r.j as usize];
    println!("servo: x at 0.3 s {mid:.5} m, worst hold error {hold:.3e} m, holding force {force:.3} N (weight {:.3} N), peak {peak:.3} N", mass_of(&r.w, &r.cart) * G);
    assert!((mid - 0.15).abs() < 1e-2, "at 0.3 s: {mid}");
    assert!(hold < 1e-3, "hold {hold}");
    assert!(peak <= 200.0 * (1.0 + CAP_SLACK), "peak {peak}");

    let mut r = rig(Kind::Pinned, Kind::Body, Vec3::new(0.0, 1.0, 0.0), -0.5, 0.5);
    assert!(r.w.set_joint_target(r.j, JOINT_SERVO, 0.3, 0.5, 50.0));
    let xs = run(&mut r, 120);
    let end = xs[xs.len() - 1];
    println!("weak servo: ends at {end:.5} m (limit -0.5)");
    assert!((end + 0.5).abs() < 1e-3, "weak drive ends at {end}");
}

fn broken(w: &World) -> Vec<(u32, Real)> {
    w.events
        .iter()
        .filter(|e| e.kind == EVENT_JOINT_BROKEN)
        .map(|e| (e.index, e.value))
        .collect()
}

/// The 14.1 lock on a slider: a body carriage on a vertical rail, its 81 N weight on the lock.
/// Bounds: locked at 0.1 m (moved there by the servo) with a 1 kN break force it holds within
/// 1e-4 m for ten seconds with no event; with a 50 N break force it lets go in its first step with
/// one `EVENT_JOINT_BROKEN` (the joint, 50 N), goes free, and falls to its limit.
#[test]
fn slider_lock_holds_and_breaks() {
    let mut r = rig(Kind::Pinned, Kind::Body, Vec3::new(0.0, 1.0, 0.0), -0.5, 0.5);
    assert!(r.w.set_joint_target(r.j, JOINT_SERVO, 0.1, 0.5, 500.0));
    run(&mut r, 60);
    assert!(r.w.set_joint_lock(r.j, true, 1e3));
    let lock = r.w.joint_lock_angle[r.j as usize];
    assert!((lock - 0.1).abs() < 1e-3, "lock position {lock}");
    let mut worst: Real = 0.0;
    for _ in 0..600 {
        step(&mut r.w);
        assert!(broken(&r.w).is_empty());
        worst = worst.max((r.w.joint_angle[r.j as usize] - lock).abs());
    }
    let held = r.w.joint_torque[r.j as usize];
    println!("lock: at {lock:.5} m, worst deviation {worst:.3e} m over 10 s, force {held:.3} N");
    assert!(worst < 1e-4, "deviation {worst}");

    assert!(r.w.set_joint_lock(r.j, true, 50.0));
    step(&mut r.w);
    assert_eq!(broken(&r.w), vec![(r.j, 50.0)]);
    let u = r.j as usize;
    assert!(!r.w.joint_locked[u] && r.w.joint_broken[u] && r.w.joint_mode[u] == JOINT_FREE);
    let xs = run(&mut r, 120);
    assert!(broken(&r.w).is_empty());
    let end = xs[xs.len() - 1];
    println!("lock broken at 50 N: falls to {end:.5} m");
    assert!((end + 0.5).abs() < 1e-3, "after the break it ends at {end}");
}

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command {
        kind,
        a,
        b,
        reserved: 0,
        f,
    }
}

/// The commands: `CMD_ADD_SLIDER` adds one (and refuses what `add_slider` refuses),
/// `CMD_SET_SLIDER_SPRING` sets its spring (not a hinge's), and a slider takes no rotor.
#[test]
fn slider_commands_accept_and_reject() {
    let mut w = World::new();
    let o = Vec3::new(0.0, Y0, 0.0);
    let a = part(
        &mut w,
        Kind::Pinned,
        &[(o + Vec3::new(-2.0, 0.0, 0.0), 1.0), (o + Vec3::new(2.0, 0.0, 0.0), 1.0), (o + Vec3::new(0.0, 0.5, 0.0), 1.0)],
    );
    let mut nb = vec![
        (o + Vec3::new(-0.5, 0.0, 0.0), 0.1),
        (o + Vec3::new(0.5, 0.0, 0.0), 0.1),
        (o + Vec3::new(0.0, 0.0, 0.5), 0.1),
        (o + Vec3::new(0.0, 1e-3, 0.5), 0.1), // off the line
    ];
    nb.extend(corners(o + Vec3::new(0.0, 0.3, 0.0), 0.25, 0.25, 0.25));
    let b = part(&mut w, Kind::Body, &nb);
    let f = |b1: u32, min: Real, max: Real| [a[1] as Real, b1 as Real, a[2] as Real, b[2] as Real, min, max];
    let before = state_hash(&w);
    let bad = [
        rec(CMD_ADD_SLIDER, a[0], b[0], f(b[3], -1.0, 1.0)),          // b1 off the line
        rec(CMD_ADD_SLIDER, a[0], b[0], f(b[1], 0.1, 1.0)),           // min above zero
        rec(CMD_ADD_SLIDER, a[0], b[0], f(b[1], -1.0, -0.1)),         // max below zero
        rec(CMD_ADD_SLIDER, a[0], b[0], f(b[1], Real::NAN, 1.0)),     // NaN limit
        rec(CMD_ADD_SLIDER, a[0], b[0], [a[1] as Real + 0.5, b[1] as Real, a[2] as Real, b[2] as Real, -1.0, 1.0]),
        rec(CMD_ADD_SLIDER, a[0], a[1], f(b[1], -1.0, 1.0)),          // sides share a node
        rec(CMD_SET_SLIDER_SPRING, 0, 0, [K, 0.0, 0.0, 0.0, 0.0, 0.0]), // no such joint
    ];
    let mut res = Vec::new();
    apply_commands(&mut w, &bad, &mut res);
    assert!(res.iter().all(|&x| x == REJECTED), "{res:?}");
    assert_eq!(state_hash(&w), before, "a rejected record changed the world");

    let good = [
        rec(CMD_ADD_SLIDER, a[0], b[0], f(b[1], Real::NEG_INFINITY, Real::INFINITY)),
        rec(CMD_SET_SLIDER_SPRING, 0, 0, [K, 5.0, 0.1, 0.0, 0.0, 0.0]),
    ];
    apply_commands(&mut w, &good, &mut res);
    assert_eq!(res, vec![0, 1]);
    assert_eq!(w.joint_kind[0], JOINT_SLIDER);
    assert_eq!((w.joint_stiffness[0], w.joint_damping[0], w.joint_spring_rest[0]), (K, 5.0, 0.1));
    let after = state_hash(&w);
    assert_ne!(after, before, "a slider is in the hash");
    let bad = [
        rec(CMD_SET_SLIDER_SPRING, 0, 0, [-1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_SLIDER_SPRING, 0, 0, [K, -1.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_SLIDER_SPRING, 0, 0, [Real::INFINITY, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_JOINT_TARGET, 0, JOINT_ROTOR, [1.0, 0.0, 10.0, 0.0, 0.0, 0.0]),
    ];
    apply_commands(&mut w, &bad, &mut res);
    assert!(res.iter().all(|&x| x == REJECTED), "{res:?}");
    assert_eq!(state_hash(&w), after);
    // A servo target in metres may lie outside ±π.
    assert!(w.set_joint_target(0, JOINT_SERVO, 5.0, 1.0, 10.0));
    // A hinge takes no spring.
    let h = w.add_joint([a[0], a[1], a[2], b[0], b[1], b[2]], -1.0, 1.0).expect("hinge");
    assert!(!w.set_slider_spring(h, K, 0.0, 0.0));
}

/// Sliders are deterministic (two runs of the free pair, one hash), and adding one is what adds
/// the slider hash section: a world with a hinge and no slider hashes without it (the golden
/// hashes in the other suites hold that).
#[test]
fn sliders_are_deterministic() {
    let run = || {
        let mut r = rig(Kind::Body, Kind::Live, Vec3::new(1.0, 0.0, 0.0), -0.6, 0.6);
        assert!(r.w.set_slider_spring(r.j, 2000.0, 30.0, 0.15));
        assert!(r.w.set_joint_target(r.j, JOINT_SERVO, 0.3, 0.5, 300.0));
        for _ in 0..60 {
            step(&mut r.w);
        }
        state_hash(&r.w)
    };
    assert_eq!(run(), run());
}
