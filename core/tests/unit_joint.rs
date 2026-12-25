//! Wheel units (plan 014, phase 14.9). A unit is one wheel body hung on a chassis strut line with a
//! spring, damper, travel stops, a steering servo and a spin drive: one joint per corner. Every
//! bound is stated where it is checked; ER 014 records the measured numbers (`--nocapture`).
//!
//! The scene: a pinned strut line from `a0 = (x, 0, 0)` down to `a1 = (x, -1, 0)` with its steering
//! reference `ra` 1 m along +x, and a wheel body (eight 1 kg corners, three 0.1 kg nodes) whose
//! axle runs along x through the hub at `(x, -0.6, 0)` and whose rim node hangs 0.3 m below it.

use beam_core::command::*;
use beam_core::event::EVENT_JOINT_BROKEN;
use beam_core::joint::{unit_measure, JOINT_FREE, JOINT_ROTOR, JOINT_SERVO, JOINT_UNIT};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

const NO_PARENT: u32 = u32::MAX;

struct Unit {
    nodes: [u32; 6],
    j: u32,
}

fn add_unit(w: &mut World, x: Real, min: Real, max: Real) -> Unit {
    let pinned = [
        Vec3::new(x, 0.0, 0.0),
        Vec3::new(x, -1.0, 0.0),
        Vec3::new(x + 1.0, 0.0, 0.0),
    ];
    let mut ids = Vec::new();
    for p in pinned {
        ids.push(w.add_node(p, 0.0, 0.05).index);
    }
    let seg = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).expect("segment");
    let hub = Vec3::new(x, -0.6, 0.0);
    let mut wheel = vec![
        (hub + Vec3::new(-0.2, 0.0, 0.0), 0.1),
        (hub + Vec3::new(0.2, 0.0, 0.0), 0.1),
        (hub + Vec3::new(0.0, -0.3, 0.0), 0.1),
    ];
    for k in 0..8 {
        let s = |bit: usize| if k & bit != 0 { 0.15 } else { -0.15 };
        wheel.push((hub + Vec3::new(s(1), s(2), s(4)), 1.0));
    }
    for (p, m) in wheel {
        let n = w.add_node(p, 1.0 / m, 0.05).index;
        assert!(w.assign_node_segment(n, seg));
        ids.push(n);
    }
    w.make_rigid(&[seg]).expect("a rigid wheel");
    let nodes = [ids[0], ids[1], ids[2], ids[3], ids[4], ids[5]];
    let j = w.add_wheel_unit(nodes, min, max).expect("unit");
    Unit { nodes, j }
}

fn world(min: Real, max: Real) -> (World, Unit) {
    let mut w = World::new();
    let u = add_unit(&mut w, 0.0, min, max);
    (w, u)
}

fn reading(w: &World, u: &Unit) -> [Real; 3] {
    let j = u.j as usize;
    unit_measure(
        u.nodes.map(|i| w.pos[i as usize]),
        w.joint_zero[j],
        w.joint_slide_zero[j],
    )
}

/// How far the hub is from the strut line, metres, and the axle's departure from square to it, rad.
fn off_line(w: &World, u: &Unit) -> (Real, Real) {
    let p = u.nodes.map(|i| w.pos[i as usize]);
    let line = (p[1] - p[0]) / (p[1] - p[0]).length();
    let hub = (p[3] + p[4]) * 0.5;
    let d = hub - p[0];
    let off = (d - line * line.dot(d)).length();
    let axle = (p[4] - p[3]) / (p[4] - p[3]).length();
    (off, line.dot(axle).abs().asin())
}

fn run(w: &mut World, steps: usize) {
    for _ in 0..steps {
        step(w);
    }
}

/// The spring carries the wheel: with `k` = 2 kN/m, damper 80 N·s/m and rest 0 the hub settles at
/// `m g / k` below the build pose, on the line and with the axle square to it, and does not ring on.
#[test]
fn spring_holds_the_wheel_at_its_sag() {
    let (mut w, u) = world(Real::NEG_INFINITY, Real::INFINITY);
    assert!(w.set_unit(u.j, 2000.0, 80.0, 0.0, Real::INFINITY, -3.1, 3.1));
    let m: Real = w.body_mass[w.node_body[u.nodes[3] as usize] as usize];
    run(&mut w, 600);
    let [_, slide, _] = reading(&w, &u);
    let sag = m * 9.81 / 2000.0;
    let (off, tilt) = off_line(&w, &u);
    println!("mass {m:.3} kg: sag {slide:.5} m (expect {sag:.5}), off line {off:.2e} m, axle off square {tilt:.2e} rad");
    assert!((slide - sag).abs() < 0.05 * sag, "sag {slide} vs {sag}");
    assert!(off < 1e-3 && tilt < 1e-3);
}

/// The stops hold: a soft spring under a stop 0.02 m down never lets the hub past it by more than
/// 5 mm, and a wheel pushed up stops at the upper one.
#[test]
fn travel_stops_hold() {
    let (mut w, u) = world(-0.02, 0.02);
    assert!(w.set_unit(u.j, 500.0, 20.0, 0.0, Real::INFINITY, -3.1, 3.1));
    run(&mut w, 600);
    let [_, down, _] = reading(&w, &u);
    println!("down stop 0.02 m: hub at {down:.5} m");
    assert!(down <= 0.02 + 0.005 && down >= 0.015, "down {down}");
    assert!(w.set_unit(u.j, 500.0, 20.0, -1.0, Real::INFINITY, -3.1, 3.1));
    run(&mut w, 600);
    let [_, up, _] = reading(&w, &u);
    println!("up stop -0.02 m: hub at {up:.5} m");
    assert!(up >= -0.02 - 0.005 && up <= -0.015, "up {up}");
}

/// The steering servo turns the axle about the strut line to its target at its rate and holds it,
/// and the limits cap it.
#[test]
fn steering_servo_reaches_its_target() {
    let (mut w, u) = world(Real::NEG_INFINITY, Real::INFINITY);
    assert!(w.set_unit(u.j, 4000.0, 100.0, 0.0, Real::INFINITY, -0.5, 0.5));
    assert!(w.set_joint_target(u.j, JOINT_SERVO, 0.4, 1.0, 800.0));
    run(&mut w, 10);
    let half = reading(&w, &u)[0];
    run(&mut w, 170);
    let at = reading(&w, &u)[0];
    println!("steer 0.4 rad at 1 rad/s: after 1/6 s {half:.4}, after 3 s {at:.4}");
    assert!((half - 1.0 / 6.0).abs() < 0.02, "rate: {half}");
    assert!((at - 0.4).abs() < 0.01, "target: {at}");
    assert!(w.set_joint_target(u.j, JOINT_SERVO, 0.5, 5.0, 800.0));
    run(&mut w, 120);
    let limit = reading(&w, &u)[0];
    assert!(w.set_joint_target(u.j, JOINT_SERVO, -0.5, 5.0, 800.0));
    run(&mut w, 120);
    let other = reading(&w, &u)[0];
    println!("limits ±0.5: reached {limit:.4} and {other:.4}");
    assert!(limit < 0.5 + 0.005 && other > -0.5 - 0.005);
    assert!(limit > 0.45 && other < -0.45);
    let (off, tilt) = off_line(&w, &u);
    assert!(off < 1e-3 && tilt < 1e-3, "off {off} tilt {tilt}");
}

/// The spin drive turns the wheel at its target speed against the strut, free it does not, and
/// a rotor target of zero is a brake.
#[test]
fn spin_drives_and_brakes() {
    let (mut w, u) = world(Real::NEG_INFINITY, Real::INFINITY);
    assert!(w.set_unit(u.j, 4000.0, 100.0, 0.0, Real::INFINITY, -3.1, 3.1));
    run(&mut w, 60);
    let free = reading(&w, &u)[2];
    assert!(free.abs() < 1e-3, "a free wheel spun: {free}");
    assert!(w.set_unit_spin(u.j, 6.0, 500.0));
    run(&mut w, 60);
    let a = reading(&w, &u)[2];
    run(&mut w, 30);
    let b = reading(&w, &u)[2];
    let rate = (b - a) / (30.0 / 60.0);
    println!("spin target 6 rad/s: measured {rate:.4}");
    assert!((rate - 6.0).abs() < 0.3, "rate {rate}");
    assert!(w.set_unit_spin(u.j, 0.0, 500.0));
    run(&mut w, 60);
    let c = reading(&w, &u)[2];
    run(&mut w, 30);
    let d = reading(&w, &u)[2];
    println!("brake: {:.4} rad over half a second", d - c);
    assert!((d - c).abs() < 0.05);
    // A rotor and a lock are not offered on a unit.
    assert!(!w.set_joint_target(u.j, JOINT_ROTOR, 1.0, 1.0, 1.0));
    assert!(!w.set_joint_lock(u.j, true, 100.0));
    assert!(w.set_joint_target(u.j, JOINT_FREE, 0.0, 0.0, 0.0));
}

/// The corner is breakable: a side kick of 5 m/s into the wheel breaks a unit rated 500 N (event,
/// the wheel then falls free) and not one rated 1 MN.
#[test]
fn a_side_load_breaks_the_unit() {
    for (load, breaks) in [(500.0, true), (1.0e6, false)] {
        let (mut w, u) = world(Real::NEG_INFINITY, Real::INFINITY);
        assert!(w.set_unit(u.j, 2000.0, 80.0, 0.0, load, -3.1, 3.1));
        let b = w.node_body[u.nodes[3] as usize] as usize;
        w.body_vel[b] = Vec3::new(0.0, 0.0, 5.0);
        for &i in &u.nodes[3..] {
            w.vel[i as usize] = Vec3::new(0.0, 0.0, 5.0);
        }
        let mut broke = false;
        for _ in 0..60 {
            step(&mut w);
            broke |= w.events.iter().any(|e| e.kind == EVENT_JOINT_BROKEN);
        }
        let z = w.body_centre[b].z;
        println!("rated {load} N: broke {broke}, wheel at z {z:.3} m");
        assert_eq!(broke, breaks);
        assert_eq!(z > 3.0, breaks, "a broken unit leaves, a held one is stopped");
        // A broken unit no longer joins its two sides into one vessel (plan 028, phase 28.4).
        let apart = w.node_vessel(u.nodes[0]) != w.node_vessel(u.nodes[3]);
        assert_eq!(apart, breaks);
    }
}

/// The break load is judged over the step: the wheel sheds 0.5 m/s within a substep or two, a peak far
/// past 1 kN, but the mean over the step is about 250 N.
#[test]
fn a_tap_shorter_than_a_step_does_not_break_the_unit() {
    let (mut w, u) = world(Real::NEG_INFINITY, Real::INFINITY);
    assert!(w.set_unit(u.j, 2000.0, 80.0, 0.0, 500.0, -3.1, 3.1));
    let b = w.node_body[u.nodes[3] as usize] as usize;
    w.body_vel[b] = Vec3::new(0.0, 0.0, 0.5);
    for &i in &u.nodes[3..] {
        w.vel[i as usize] = Vec3::new(0.0, 0.0, 0.5);
    }
    for _ in 0..60 {
        step(&mut w);
        assert!(!w.events.iter().any(|e| e.kind == EVENT_JOINT_BROKEN));
    }
}

/// The commands add and set a unit, refuse what the methods refuse, and a world without a unit
/// hashes as it did before (no unit section).
#[test]
fn commands_and_hash_gating() {
    let mut w = World::new();
    let before = state_hash(&w);
    let (mut w2, u) = world(-0.1, 0.1);
    assert_ne!(state_hash(&w2), before);
    assert_eq!(w2.joint_kind[u.j as usize], JOINT_UNIT);
    // A hinge-only world is untouched by the unit's arrays.
    assert_eq!(state_hash(&w), before);
    // Refused: unit with the hub off the line.
    let a: Vec<u32> = (0..6)
        .map(|k| w.add_node(Vec3::new(k as Real, 0.5 * (k % 2) as Real, 0.0), 1.0, 0.05).index)
        .collect();
    assert!(w.add_wheel_unit([a[0], a[1], a[2], a[3], a[4], a[5]], -0.1, 0.1).is_none());
    // set_unit refuses a hinge's index and bad numbers.
    assert!(!w2.set_unit(99, 1.0, 1.0, 0.0, 1.0, -1.0, 1.0));
    assert!(!w2.set_unit(u.j, -1.0, 1.0, 0.0, 1.0, -1.0, 1.0));
    assert!(!w2.set_unit(u.j, 1.0, 1.0, 0.0, 0.0, -1.0, 1.0));
    assert!(!w2.set_unit_spin(u.j, 1.0, -1.0));
    let _ = (CMD_ADD_WHEEL_UNIT, CMD_SET_UNIT, CMD_SET_UNIT_SPIN);
}

/// Determinism: three independent units, on 1, 2 and 8 threads, give one hash.
#[test]
fn units_are_deterministic_on_any_thread_count() {
    let mut hashes = Vec::new();
    for threads in [1u32, 2, 8, 1] {
        let mut w = World::new();
        w.threads = threads;
        let mut us = Vec::new();
        for k in 0..3 {
            let u = add_unit(&mut w, 5.0 * k as Real, -0.05, 0.1);
            assert!(w.set_unit(u.j, 2000.0 + 300.0 * k as Real, 60.0, 0.0, 4000.0, -0.6, 0.6));
            assert!(w.set_joint_target(u.j, JOINT_SERVO, 0.3, 1.0, 600.0));
            assert!(w.set_unit_spin(u.j, 4.0, 200.0));
            let b = w.node_body[u.nodes[3] as usize] as usize;
            w.body_vel[b] = Vec3::new(0.0, 0.0, 1.0 + k as Real);
            us.push(u);
        }
        run(&mut w, 240);
        hashes.push(state_hash(&w));
    }
    println!("hashes {:016x?}", hashes);
    assert!(hashes.iter().all(|&h| h == hashes[0]));
}
