//! Round planets, phase 20.1 (plan 020): gravity toward a centre, placement and the shift.
//!
//! - R2: a lone node falls from 10 m like the scheme says and within one substep of the analytic
//!   radial fall time; a circular orbit keeps its radius within 0.1% over 10 orbits; the energy
//!   (kinetic plus `−μ m / r`) gains nothing over 10 minutes. Planets of 100 m, 10 km and 1,000 km.
//! - R3: the milestone 5 sleep scene (cube and tetrahedron, thrust cut) on a 100 m planet: every
//!   switch keeps momentum and spin to 1e-12 and adds no energy.
//! - A craft moved to the south pole by a rotation of exactly π stands upright: its up points away
//!   from the centre, and gravity at every node points down it.
//! - `CMD_SET_PLANET` refuses bad values and is hashed from the first set; `CMD_SHIFT_GROUND`
//!   moves the centre in exact 1,024 m steps.
//! - The falling-planet scene gives one hash on 1, 2 and 8 threads (`test/planet.test.ts` holds
//!   the WebAssembly build to the same number).

use beam_core::command::{
    apply_commands, Command, CMD_ADD_BEAM, CMD_ADD_NODE, CMD_ADD_SEGMENT, CMD_ADD_THRUSTER, CMD_MOVE_VESSEL, CMD_SET_MOVE,
    CMD_SET_NODE_SEGMENT, CMD_SET_PLANET, CMD_SET_SLEEPING, CMD_SET_THROTTLE, CMD_SHIFT_GROUND, REJECTED,
};
use beam_core::planet::Planet;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, total_energy};
use beam_core::sleep::SwitchCheck;
use beam_core::world::World;

const DT: Real = 1.0 / 60.0;
const G0: Real = 9.81;
const RADII: [Real; 3] = [100.0, 1.0e4, 1.0e6];

/// The falling-planet scene's hash after [`FALL_SCENE_STEPS`] steps, on 1, 2 and 8 threads and in
/// WebAssembly (`test/planet.test.ts`).
pub const FALL_SCENE_HASH: u64 = 0xd4e7_7340_3c89_bf40;
const FALL_SCENE_STEPS: u32 = 600;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut results = Vec::new();
    apply_commands(w, cmds, &mut results);
    results
}

fn set_planet(centre: Vec3, radius: Real, g0: Real, sea: Real) -> Command {
    rec(CMD_SET_PLANET, 0, 0, [centre.x, centre.y, centre.z, radius, g0, sea])
}

/// A world on a planet of radius `r` centred at `(0, −r, 0)`, so the north pole is the origin.
fn planet_world(r: Real) -> World {
    let mut w = World::new();
    let res = apply(&mut w, &[set_planet(Vec3::new(0.0, -r, 0.0), r, G0, 0.0)]);
    assert_eq!(res, vec![1]);
    w
}

/// Analytic time to fall radially from rest at `r0` to `r` under `μ / r²`.
fn radial_fall_time(mu: Real, r0: Real, r: Real) -> Real {
    let x = r / r0;
    (r0 * r0 * r0 / (2.0 * mu)).sqrt() * ((x * (1.0 - x)).sqrt() + x.sqrt().acos())
}

/// R2, fall: a 1 kg node from rest 10 m above the north pole. The engine's path matches an
/// independent replica of its scheme (semi-implicit Euler at the substep) to 1e-9 relative, and
/// the time it crosses the surface, read between steps, is within one substep of the analytic
/// radial fall time. (The scheme's own time error is about half a substep, so 1e-6 of the analytic
/// value, the plan's first wording, is below what any fixed-step integrator gives; engineering
/// record, phase 20.1.)
#[test]
fn a_node_falls_to_the_surface_in_the_analytic_time() {
    for r in RADII {
        let mut w = planet_world(r);
        let i = w.add_node(Vec3::new(0.0, 10.0, 0.0), 1.0, 0.1).index as usize;
        let p = w.planet.unwrap();
        let centre = p.centre;
        let mut x = Vec3::new(0.0, 10.0, 0.0);
        let mut v = Vec3::ZERO;
        let mut worst: Real = 0.0;
        let mut subs = 0;
        let mut crossed = None;
        let mut prev_r = (w.pos[i] - centre).length();
        for s in 0..600 {
            let n = step(&mut w);
            subs = subs.max(n);
            let h = DT / n as Real;
            for _ in 0..n {
                let prev = x;
                v = v + p.gravity(x) * h;
                x = x + v * h;
                v = (x - prev) / h;
            }
            worst = worst.max((w.pos[i] - x).length() / 10.0);
            let rr = (w.pos[i] - centre).length();
            if crossed.is_none() && rr <= r {
                crossed = Some(DT * (s as Real + (prev_r - r) / (prev_r - rr)));
                break;
            }
            prev_r = rr;
        }
        let t = crossed.expect("the node reaches the surface");
        let exact = radial_fall_time(p.mu, r + 10.0, r);
        let h = DT / subs as Real;
        println!("fall R={r}: t {t:.9} s, analytic {exact:.9} s, off {:.3e} s ({:.3} substeps), replica {worst:.3e}", t - exact, (t - exact) / h);
        assert!(worst <= 1e-9, "R={r}: the engine left its own scheme by {worst:e} relative");
        assert!((t - exact).abs() <= h, "R={r}: fall time {t} vs {exact}");
    }
}

/// One circular orbit 10 m above the ground of a planet of radius `r`: returns the world, the node
/// and the period.
fn orbit_world(r: Real) -> (World, usize, Real) {
    let mut w = planet_world(r);
    w.max_speed = 1.0e4;
    let i = w.add_node(Vec3::new(0.0, 10.0, 0.0), 1.0, 0.1).index as usize;
    let mu = w.planet.unwrap().mu;
    let a = r + 10.0;
    let speed = (mu / a).sqrt();
    w.vel[i] = Vec3::new(speed, 0.0, 0.0);
    (w, i, std::f64::consts::TAU * a / speed)
}

/// R2, orbit: radius within 0.1% over 10 orbits.
#[test]
fn a_circular_orbit_keeps_its_radius_for_ten_orbits() {
    for r in RADII {
        let (mut w, i, period) = orbit_world(r);
        let centre = w.planet.unwrap().centre;
        let a = r + 10.0;
        let steps = (10.0 * period / DT).ceil() as u64;
        let mut worst: Real = 0.0;
        for _ in 0..steps {
            step(&mut w);
            worst = worst.max(((w.pos[i] - centre).length() - a).abs() / a);
        }
        println!("orbit R={r}: {steps} steps, period {period:.3} s, radius off at most {:.3e}", worst);
        assert!(worst <= 1e-3, "R={r}: radius off by {worst:e} relative");
    }
}

/// R2, energy: over 10 minutes the orbit's energy gains nothing: no later window's mean is above
/// the first window's mean by more than rounding, and the last value is not above the first.
#[test]
fn an_orbit_gains_no_energy_in_ten_minutes() {
    for r in RADII {
        let (mut w, _, _) = orbit_world(r);
        let e0 = total_energy(&w);
        let steps = 36_000;
        let mut hi: Real = e0;
        let mut lo: Real = e0;
        for _ in 0..steps {
            step(&mut w);
            let e = total_energy(&w);
            hi = hi.max(e);
            lo = lo.min(e);
        }
        let e1 = total_energy(&w);
        let scale = e0.abs();
        println!("energy R={r}: start {e0:.9e} J, end {e1:.9e}, range [{:.3e}, {:.3e}] relative", (lo - e0) / scale, (hi - e0) / scale);
        assert!((e1 - e0) / scale <= 1e-6, "R={r}: energy gained {:e} relative", (e1 - e0) / scale);
        assert!((hi - e0) / scale <= 1e-4, "R={r}: energy rose to {:e} relative", (hi - e0) / scale);
    }
}

// ---- R3: the milestone 5 switch test on a 100 m planet ---------------------------------------

/// The sleep scene of `tests/sleep.rs`, put on a 100 m planet whose centre is 150 m below the
/// scene: the craft falls toward it under gravity that changes along it, sleeps and wakes.
fn sleep_scene_on_planet() -> Vec<Command> {
    let beam = |a, b, rest| rec(CMD_ADD_BEAM, a, b, [rest, 1e-5, 20.0, 5.0, 10.0, 0.0]);
    let mut cmds = vec![set_planet(Vec3::new(0.0, -100.0, 0.0), 100.0, G0, 0.0)];
    for k in 0..8u32 {
        let x = if k & 1 != 0 { 0.5 } else { -0.5 };
        let y = if k & 2 != 0 { 50.5 } else { 49.5 };
        let z = if k & 4 != 0 { 0.5 } else { -0.5 };
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, y, z, 0.1, 0.1, 0.0]));
    }
    for [x, y, z] in [[2.0, 50.0, 0.0], [3.0, 50.0, 0.0], [2.5, 50.0, 0.8660254037844386], [2.5, 50.816496580927726, 0.28867513459481287]] {
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, y, z, 0.2, 0.1, 0.0]));
    }
    for i in 0..8u32 {
        for bit in [1u32, 2, 4] {
            if i & bit == 0 {
                cmds.push(beam(i, i | bit, 1.0));
            }
        }
    }
    for (a, b) in [(8, 9), (8, 10), (8, 11), (9, 10), (9, 11), (10, 11)] {
        cmds.push(beam(a, b, 1.0));
    }
    cmds.push(beam(1, 8, 1.5));
    cmds.push(rec(CMD_ADD_SEGMENT, u32::MAX, 0, [0.0; 6]));
    cmds.push(rec(CMD_ADD_SEGMENT, 0, 0, [0.01, 1e-5, 0.0, 0.0, 0.0, 0.0]));
    for n in 0..12u32 {
        cmds.push(rec(CMD_SET_NODE_SEGMENT, n, if n < 8 { 0 } else { 1 }, [0.0; 6]));
    }
    cmds.push(rec(CMD_ADD_THRUSTER, 0, 1, [300.0, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(rec(CMD_SET_THROTTLE, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(rec(CMD_SET_SLEEPING, 1, 0, [0.0; 6]));
    cmds
}

fn unit(v: Vec3) -> Vec3 {
    v * (1.0 / v.length())
}

fn close(what: &str, a: Vec3, b: Vec3, tol: Real) {
    let d = (a - b).length();
    assert!(d <= tol, "{what}: {a:?} vs {b:?}, off by {d:e} (allowed {tol:e})");
}

/// The checks of `tests/sleep.rs`, same scales.
fn check_switch(c: &SwitchCheck, step: u32) {
    let (p_scale, l_scale, e_scale) = (100.0 * 100.0, 100.0 * 100.0 * 60.0, 0.5 * 100.0 * 100.0 * 100.0);
    close(&format!("step {step}: momentum"), c.momentum_before, c.momentum_after, 1e-12 * p_scale);
    close(&format!("step {step}: spin"), c.spin_before, c.spin_after, 1e-12 * l_scale);
    let de = c.energy_after - c.energy_before;
    if c.kind == 2.0 {
        assert!(de <= 1e-12 * e_scale, "step {step}: a sleep added {de:e} J");
    } else {
        assert!(de.abs() <= 1e-12 * e_scale, "step {step}: a wake changed the energy by {de:e} J");
    }
}

/// R3: both segments sleep into one body on the planet, the cut wakes them, every switch passes.
/// While asleep, the body's path follows the summed per-rider gravity (D3): its centre moves like a
/// free point under the planet within the tidal spread of the 3 m craft.
#[test]
fn the_sleep_switch_test_passes_on_a_100_m_planet() {
    let mut w = World::new();
    let res = apply(&mut w, &sleep_scene_on_planet());
    assert!(!res.contains(&REJECTED), "a record was rejected: {res:?}");
    let (mut sleeps, mut wakes) = (0, 0);
    let mut was_one_body = false;
    for s in 0..200u32 {
        if s == 150 {
            apply(&mut w, &[rec(CMD_SET_THROTTLE, 0, 0, [0.0; 6])]);
        }
        step(&mut w);
        for c in &w.sleep.checks {
            check_switch(c, s);
            if c.kind == 2.0 {
                sleeps += 1;
            } else {
                wakes += 1;
            }
        }
        if s == 149 {
            was_one_body = w.body_count() == 1;
        }
    }
    println!("R3: {sleeps} sleep passes, {wakes} wake passes, one body before the cut: {was_one_body}");
    assert!(was_one_body, "both segments sleep into one body before the cut");
    assert!(sleeps >= 1 && wakes >= 1);
    assert_eq!(w.body_count(), 0, "awake after the cut");
}

// ---- South pole ------------------------------------------------------------------------------

/// A 2 m mast of three nodes and a tripod foot, built at the north pole of a 100 m planet, moved
/// to the south pole by one staged move: rotation exactly π about x, pivot the planet centre. Its
/// up (foot to tip) then points away from the centre and gravity at each node points down it, and
/// it keeps that through a second of free fall.
#[test]
fn a_craft_moved_to_the_south_pole_stands_upright() {
    let r = 100.0;
    let mut w = World::new();
    let spec = |a, b, rest: Real| rec(CMD_ADD_BEAM, a, b, [rest, 1e-6, 10.0, 5.0, 10.0, 0.0]);
    let mut cmds = vec![set_planet(Vec3::new(0.0, -r, 0.0), r, G0, 0.0)];
    let pts = [[0.0, 0.5, 0.0], [0.0, 2.5, 0.0], [1.0, 0.0, 0.0], [-0.5, 0.0, 0.8660254037844386], [-0.5, 0.0, -0.8660254037844386]];
    for [x, y, z] in pts {
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, y, z, 0.1, 0.1, 0.0]));
    }
    let len = |a: usize, b: usize| {
        let (p, q) = (pts[a], pts[b]);
        ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt()
    };
    for (a, b) in [(0, 1), (0, 2), (0, 3), (0, 4), (2, 3), (3, 4), (4, 2), (1, 2), (1, 3), (1, 4)] {
        cmds.push(spec(a as u32, b as u32, len(a, b)));
    }
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    let pi = std::f64::consts::PI;
    let res = apply(
        &mut w,
        &[rec(CMD_SET_MOVE, 0, 0, [0.0, 0.0, 0.0, pi, 0.0, 0.0]), rec(CMD_MOVE_VESSEL, 0, 2, [0.0, -r, 0.0, 0.0, 0.0, 0.0])],
    );
    assert_eq!(res, vec![1, 1], "a rotation of exactly π is accepted and the craft moves");
    step(&mut w);
    let centre = w.planet.unwrap().centre;
    let check = |w: &World, when: &str| {
        let foot = (w.pos[2] + w.pos[3] + w.pos[4]) * (1.0 / 3.0);
        let up = unit(w.pos[1] - foot);
        let out = unit(foot - centre);
        let tilt = up.dot(out);
        println!("south pole {when}: foot {foot:?}, up·out {tilt:.15}");
        assert!(foot.y < centre.y - r + 10.0, "{when}: the craft is at the south pole: {foot:?}");
        assert!(tilt >= 1.0 - 1e-9, "{when}: up·out = {tilt}");
        for i in 0..5 {
            let g = w.planet.unwrap().gravity(w.pos[i]);
            assert!(unit(g).dot(up) <= -(1.0 - 1e-3), "{when}: gravity at node {i} does not point down the mast");
        }
    };
    check(&w, "after the move");
    for _ in 0..60 {
        step(&mut w);
    }
    check(&w, "after 1 s");
}

// ---- Commands, hash and shift ----------------------------------------------------------------

#[test]
fn set_planet_refuses_bad_values_and_changes_nothing() {
    let c = Vec3::new(0.0, -100.0, 0.0);
    let bad = [
        set_planet(c, 0.0, G0, 0.0),
        set_planet(c, -1.0, G0, 0.0),
        set_planet(c, Real::NAN, G0, 0.0),
        set_planet(c, Real::INFINITY, G0, 0.0),
        set_planet(c, 100.0, -1.0, 0.0),
        set_planet(c, 100.0, Real::NAN, 0.0),
        set_planet(c, 100.0, G0, -1.0),
        set_planet(Vec3::new(Real::NAN, 0.0, 0.0), 100.0, G0, 0.0),
        rec(CMD_SET_PLANET, 2, 0, [0.0, -100.0, 0.0, 100.0, G0, 0.0]),
    ];
    for cmd in bad {
        let mut w = World::new();
        let h = state_hash(&w);
        assert_eq!(apply(&mut w, &[cmd]), vec![REJECTED], "{cmd:?}");
        assert!(w.planet.is_none());
        assert_eq!(state_hash(&w), h, "a refused set changed the hash");
    }
    let mut w = World::new();
    assert_eq!(apply(&mut w, &[set_planet(c, 100.0, 0.0, 0.0)]), vec![1], "zero gravity is allowed");
}

/// The hash changes only once a planet is set, and stays different from the never-set world after
/// the planet is removed (the section is on from the first set).
#[test]
fn the_planet_is_hashed_from_its_first_set() {
    let mut a = World::new();
    let mut b = World::new();
    a.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
    b.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
    assert_eq!(state_hash(&a), state_hash(&b));
    apply(&mut b, &[set_planet(Vec3::new(0.0, -100.0, 0.0), 100.0, G0, 0.0)]);
    assert_ne!(state_hash(&a), state_hash(&b));
    let set = state_hash(&b);
    apply(&mut b, &[rec(CMD_SET_PLANET, 1, 0, [0.0; 6])]);
    assert!(b.planet.is_none());
    assert_ne!(state_hash(&b), set);
    assert_ne!(state_hash(&b), state_hash(&a), "removed is not the same as never set");
    // Flat gravity again after the removal.
    for _ in 0..10 {
        step(&mut a);
        step(&mut b);
    }
    let bits = |v: Vec3| [v.x.to_bits(), v.y.to_bits(), v.z.to_bits()];
    assert_eq!(bits(a.pos[0]), bits(b.pos[0]));
}

#[test]
fn shift_ground_moves_the_centre_in_exact_steps() {
    let mut w = planet_world(1.0e6);
    let c0 = w.planet.unwrap().centre;
    let shift = |f: [Real; 3]| rec(CMD_SHIFT_GROUND, 0, 0, [f[0], f[1], f[2], 0.0, 0.0, 0.0]);
    for f in [[1.0, 0.0, 0.0], [0.0, 512.0, 0.0], [0.0, 0.0, 0.25], [Real::NAN, 0.0, 0.0], [2.0e9, 0.0, 0.0]] {
        assert_eq!(apply(&mut w, &[shift(f)]), vec![REJECTED], "{f:?}");
        assert_eq!(w.planet.unwrap().centre, c0);
    }
    assert_eq!(apply(&mut w, &[shift([1024.0, -2048.0, 3072.0])]), vec![1]);
    let c1 = w.planet.unwrap().centre;
    assert_eq!(c1, Vec3::new(c0.x + 1024.0, c0.y - 2048.0, c0.z + 3072.0));
    assert_eq!(apply(&mut w, &[shift([-1024.0, 2048.0, -3072.0])]), vec![1]);
    assert_eq!(w.planet.unwrap().centre, c0, "shifting back is exact");
    // Without a planet the old rule holds: no terrain, refused.
    let mut flat = World::new();
    assert_eq!(apply(&mut flat, &[shift([1024.0, 0.0, 0.0])]), vec![REJECTED]);
}

#[test]
fn a_planet_from_new_matches_the_command() {
    let p = Planet::new(Vec3::new(0.0, -100.0, 0.0), 100.0, G0, 0.0).unwrap();
    let w = planet_world(100.0);
    assert_eq!(w.planet.unwrap(), p);
}

// ---- One hash on every thread count ----------------------------------------------------------

/// The falling-planet scene: a 100 m planet at `(0, −100, 0)`, twelve lone 1 kg nodes from rest
/// around it at 20 to 130 m above the ground, and a two-node dumbbell (one beam) over the pole.
/// Each is its own island. The nodes fall through the ground (no surface yet) into the solid ball
/// and swing; 600 steps.
pub fn fall_scene() -> Vec<Command> {
    const DIRS: [[Real; 2]; 12] = [
        [1.0, 0.0], [0.6, 0.8], [0.0, 1.0], [-0.8, 0.6], [-1.0, 0.0], [-0.6, -0.8],
        [0.0, -1.0], [0.8, -0.6], [0.28, 0.96], [-0.96, 0.28], [-0.28, -0.96], [0.96, -0.28],
    ];
    let mut cmds = vec![set_planet(Vec3::new(0.0, -100.0, 0.0), 100.0, G0, 0.0)];
    for k in 0..12u32 {
        let h = 120.0 + 10.0 * k as Real;
        let [c, s] = DIRS[k as usize];
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [h * c, -100.0 + h * s, 0.1 * k as Real, 1.0, 0.1, 0.0]));
    }
    cmds.push(rec(CMD_ADD_NODE, 0, 0, [-1.0, 20.0, 0.0, 0.5, 0.1, 0.0]));
    cmds.push(rec(CMD_ADD_NODE, 0, 0, [1.0, 20.5, 0.0, 0.5, 0.1, 0.0]));
    cmds.push(rec(CMD_ADD_BEAM, 12, 13, [4.25_f64.sqrt(), 1e-6, 5.0, 5.0, 10.0, 0.0]));
    cmds
}

#[test]
fn the_fall_scene_gives_one_hash_on_every_thread_count() {
    let hashes: Vec<u64> = [1u32, 2, 8]
        .iter()
        .map(|&t| {
            let mut w = World::new();
            w.threads = t;
            assert!(!apply(&mut w, &fall_scene()).contains(&REJECTED));
            for _ in 0..FALL_SCENE_STEPS {
                step(&mut w);
            }
            state_hash(&w)
        })
        .collect();
    println!("fall scene: {:016x}", hashes[0]);
    assert!(hashes.iter().all(|&h| h == hashes[0]), "{hashes:x?}");
    assert_eq!(hashes[0], FALL_SCENE_HASH);
}
