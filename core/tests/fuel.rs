//! Plan 021, phase 21.1: tanks, feeds and flow. A feed burns its tanks in order and the tank
//! nodes get lighter; an empty feed flames out at a known step; a burning rocket held by a clamp
//! gains no energy; a body refreshes once per step however many tanks it carries; a valve on an
//! asleep body keeps every point's velocity and the body asleep; fuel is hashed and saved.

use beam_core::command::*;
use beam_core::event::EVENT_FLAMEOUT;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

/// A node of `mass` kg, or a pinned one for a mass of zero.
fn node(x: f64, y: f64, z: f64, mass: f64) -> Command {
    let inv = if mass == 0.0 { 0.0 } else { 1.0 / mass };
    rec(CMD_ADD_NODE, 0, 0, [x, y, z, inv, 0.1, 0.0])
}

fn beam(a: u32, b: u32, rest: f64) -> Command {
    rec(CMD_ADD_BEAM, a, b, [rest, 1e-7, 5.0, 0.2, 0.5, 0.0])
}

fn thruster(tail: u32, head: u32, max: f64) -> Command {
    rec(CMD_ADD_THRUSTER, tail, head, [max, 0.0, 0.0, 0.0, 0.0, 0.0])
}

fn throttle(t: u32, v: f64) -> Command {
    rec(CMD_SET_THROTTLE, t, 0, [v, 0.0, 0.0, 0.0, 0.0, 0.0])
}

fn tank(capacity: f64, fuel: f64) -> Command {
    rec(CMD_ADD_TANK, 0, 0, [capacity, fuel, 0.0, 0.0, 0.0, 0.0])
}

/// Adds up to three `(node, share)` pairs to tank `t`.
fn tank_nodes(t: u32, nodes: &[(u32, f64)]) -> Command {
    let mut f = [0.0; 6];
    for (k, &(n, s)) in nodes.iter().enumerate() {
        f[2 * k] = n as Real;
        f[2 * k + 1] = s;
    }
    rec(CMD_ADD_TANK, t, nodes.len() as u32, f)
}

fn feed(thruster: u32, flow: f64, tanks: &[u32]) -> Command {
    let mut f = [0.0; 6];
    f[0] = flow;
    for (k, &t) in tanks.iter().enumerate() {
        f[1 + k] = t as Real;
    }
    rec(CMD_ADD_FEED, thruster, tanks.len() as u32, f)
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn apply_ok(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let r = apply(w, cmds);
    assert!(!r.contains(&REJECTED), "a record was rejected: {r:?}");
    r
}

fn mass(w: &World, n: usize) -> Real {
    1.0 / w.inv_mass[n]
}

/// A 20 kg tail and a head of 20 kg dry plus `fuel` kg, 2 m apart, thruster from tail to head,
/// one tank on the head fed at `flow` kg/s, throttle full.
fn rocket(capacity: f64, flow: f64) -> World {
    let mut w = World::new();
    apply_ok(
        &mut w,
        &[
            node(0.0, 100.0, 0.0, 20.0),
            node(2.0, 100.0, 0.0, 20.0 + capacity),
            beam(0, 1, 2.0),
            thruster(0, 1, 3000.0),
            tank(capacity, capacity),
            tank_nodes(0, &[(1, 1.0)]),
            feed(0, flow, &[0]),
            throttle(0, 1.0),
        ],
    );
    w
}

/// Steps until the first flameout; returns its step and value.
fn run_to_flameout(w: &mut World, limit: u32) -> (u64, Real) {
    for _ in 0..limit {
        step(w);
        if let Some(e) = w.events.iter().find(|e| e.kind == EVENT_FLAMEOUT) {
            return (e.step, e.value);
        }
    }
    panic!("no flameout in {limit} steps");
}

#[test]
fn a_feed_burns_to_dry_mass_and_flames_out_at_the_stated_step() {
    // 7.5 kg/s is 0.125 kg a step, exact in binary: 75 kg lasts exactly 600 steps, so step 601 is
    // the first that gets nothing.
    let mut w = rocket(75.0, 7.5);
    for s in 1..=600u64 {
        step(&mut w);
        assert!(w.events.iter().all(|e| e.kind != EVENT_FLAMEOUT), "flamed out early, step {s}");
        let want = 75.0 - 0.125 * s as Real;
        assert_eq!(w.fuel.fuel[0], want, "fuel at step {s}");
        assert!((mass(&w, 1) - (20.0 + want)).abs() < 1e-12 * 95.0, "head mass at step {s}");
    }
    assert_eq!(w.thr_throttle[0], 1.0, "the last full step still burned at full throttle");
    let (at, got) = run_to_flameout(&mut w, 1);
    assert_eq!((at, got), (601, 0.0));
    assert_eq!(w.thr_throttle[0], 0.0, "the throttle is cut after a flameout");
    let dry = mass(&w, 1);
    assert!((dry - 20.0).abs() < 1e-3 * 20.0, "dry mass {dry} not within 0.1% of 20 kg");
    // A cut engine burns nothing more and sends no second event.
    for _ in 0..30 {
        step(&mut w);
        assert!(w.events.iter().all(|e| e.kind != EVENT_FLAMEOUT));
    }
    assert_eq!(w.fuel.fuel[0], 0.0);
}

#[test]
fn a_feed_that_runs_dry_mid_step_burns_its_last_fuel_at_a_share() {
    // 10 kg/s from 100 kg: 600 steps of 1/6 kg, which rounding ends a hair early or late. The
    // step that cannot get a full draw burns the rest at a share below one, then stops.
    let mut w = rocket(100.0, 10.0);
    let (at, got) = run_to_flameout(&mut w, 700);
    assert!(at == 600 || at == 601, "flamed out at step {at}");
    assert!((0.0..1.0).contains(&got), "share {got}");
    assert_eq!(w.fuel.fuel[0], 0.0);
    assert!((mass(&w, 1) - 20.0).abs() < 1e-3 * 20.0);
    assert_eq!(w.thr_throttle[0], 0.0);
}

#[test]
fn feeds_draw_their_tanks_in_order() {
    let mut w = World::new();
    apply_ok(
        &mut w,
        &[
            node(0.0, 100.0, 0.0, 20.0),
            node(2.0, 100.0, 0.0, 30.0),
            node(4.0, 100.0, 0.0, 30.0),
            beam(0, 1, 2.0),
            beam(1, 2, 2.0),
            thruster(0, 2, 1000.0),
            tank(10.0, 10.0),
            tank_nodes(0, &[(1, 1.0)]),
            tank(10.0, 10.0),
            tank_nodes(1, &[(2, 1.0)]),
            feed(0, 7.5, &[1, 0]),
            throttle(0, 1.0),
        ],
    );
    for _ in 0..80 {
        step(&mut w);
    }
    assert_eq!(w.fuel.fuel[1], 0.0, "the first tank in the list empties first");
    assert_eq!(w.fuel.fuel[0], 10.0, "the second is untouched until then");
    for _ in 0..40 {
        step(&mut w);
    }
    assert_eq!(w.fuel.fuel[0], 5.0);
    assert_eq!((mass(&w, 1), mass(&w, 2)), (25.0, 20.0));
}

/// Kinetic energy of every movable node.
fn kinetic(w: &World) -> Real {
    let mut e = 0.0;
    for i in 0..w.pos.len() {
        if w.node_alive(i as u32) && w.inv_mass[i] != 0.0 {
            e += 0.5 * w.vel[i].dot(w.vel[i]) / w.inv_mass[i];
        }
    }
    e
}

#[test]
fn a_burning_clamped_rocket_gains_no_energy() {
    // A column held by a pinned clamp at its foot, pushing up into it at full throttle while its
    // top tank drains from 110 kg to 10 kg over five seconds. The thrust's start rings the column;
    // the ringing must die away, not grow as the top gets lighter.
    let mut w = World::new();
    apply_ok(
        &mut w,
        &[
            node(0.0, 0.0, 0.0, 0.0),
            node(0.0, 1.0, 0.0, 10.0),
            node(0.0, 2.0, 0.0, 110.0),
            beam(0, 1, 1.0),
            beam(1, 2, 1.0),
            thruster(1, 2, 2000.0),
            tank(100.0, 100.0),
            tank_nodes(0, &[(2, 1.0)]),
            feed(0, 20.0, &[0]),
            throttle(0, 1.0),
        ],
    );
    let mut first: Real = 0.0;
    let mut late: Real = 0.0;
    // The tank runs dry at step 300, and the thrust cut rings the column again; that is a new
    // load, so the check stops just before it.
    for s in 0..295 {
        step(&mut w);
        let e = kinetic(&w);
        if s < 60 {
            first = first.max(e);
        } else if s >= 235 {
            late = late.max(e);
        }
        assert!(e <= first.max(1e-9), "step {s}: kinetic energy {e:e} J above the first second's peak {first:e} J");
    }
    assert!(w.fuel.fuel[0] > 0.0 && w.fuel.fuel[0] < 2.0, "{} kg left", w.fuel.fuel[0]);
    assert!(late < first, "the ringing did not die away: {late:e} J late against {first:e} J");
}

/// Eight 2 kg nodes on a 1 m cube around `(0, 50, 0)` in one segment, made one body; two
/// thrusters along x, each fed by its own tank on two of the cube's nodes.
fn tanked_body() -> (World, u32) {
    let mut w = World::new();
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    for k in 0..8u32 {
        let x = if k & 1 != 0 { 0.5 } else { -0.5 };
        let y = if k & 2 != 0 { 50.5 } else { 49.5 };
        let z = if k & 4 != 0 { 0.5 } else { -0.5 };
        let n = w.add_node(Vec3::new(x, y, z), 1.0 / 2.0, 0.1).index;
        assert!(w.assign_node_segment(n, s));
    }
    let slot = w.make_rigid(&[s]).expect("a cube is not degenerate");
    // Each tank node is 2 kg as made: 1 kg dry and half of a 2 kg tank.
    apply_ok(
        &mut w,
        &[
            thruster(0, 1, 100.0),
            thruster(6, 7, 100.0),
            tank(2.0, 2.0),
            tank_nodes(0, &[(0, 0.5), (2, 0.5)]),
            tank(2.0, 2.0),
            tank_nodes(1, &[(4, 0.5), (6, 0.5)]),
            feed(0, 1.5, &[0]),
            feed(1, 1.5, &[1]),
            throttle(0, 1.0),
            throttle(1, 1.0),
        ],
    );
    (w, slot)
}

#[test]
fn a_body_with_two_burning_tanks_refreshes_once_a_step() {
    let (mut w, slot) = tanked_body();
    for s in 1..=40u64 {
        step(&mut w);
        assert_eq!(w.fuel.body_refreshes, s, "one refresh a step, not one a tank");
    }
    assert!(w.body_alive(slot), "the body is still the same body");
    let nodes: Real = (0..8).map(|i| mass(&w, i)).sum();
    let body = w.body_mass[slot as usize];
    assert!((body - nodes).abs() < 1e-12 * 16.0, "body {body} kg against its nodes' {nodes} kg");
    // 40 steps at 1.5 kg/s is 1 kg from each tank, half a kilogram off each tank node.
    assert!((nodes - 14.0).abs() < 1e-12 * 16.0, "{nodes} kg");
}

/// The sleep scene of `tests/sleep.rs` with a tank on four of the cube's 10 kg nodes.
fn sleeping_tank_scene() -> Vec<Command> {
    let beam = |a, b, rest| rec(CMD_ADD_BEAM, a, b, [rest, 1e-5, 20.0, 5.0, 10.0, 0.0]);
    let mut cmds = Vec::new();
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
    cmds.push(thruster(0, 1, 300.0));
    cmds.push(throttle(0, 1.0));
    cmds.push(tank(8.0, 8.0));
    cmds.push(tank_nodes(0, &[(2, 0.25), (3, 0.25), (4, 0.25)]));
    cmds.push(tank_nodes(0, &[(5, 0.25)]));
    cmds.push(rec(CMD_SET_SLEEPING, 1, 0, [0.0; 6]));
    cmds
}

#[test]
fn a_valve_on_an_asleep_tank_keeps_every_velocity_and_does_not_wake_or_rebuild() {
    let mut w = World::new();
    apply_ok(&mut w, &sleeping_tank_scene());
    let mut asleep = false;
    for _ in 0..149 {
        step(&mut w);
        if w.body_count() == 1 && w.sleep.asleep.iter().all(|&a| a != 0) {
            asleep = true;
            break;
        }
    }
    assert!(asleep, "the scene did not fall asleep into one body");
    let b = (0..w.body_slot_count()).find(|&b| w.body_alive(b)).unwrap() as usize;
    let (v, omega, centre) = (w.body_vel[b], w.body_omega[b], w.body_centre[b]);
    let asleep_before = w.sleep.asleep.clone();
    let refreshes = w.fuel.body_refreshes;
    // The valve dumps 6 of the 8 kg at once.
    apply_ok(&mut w, &[rec(CMD_SET_FUEL, 0, 0, [2.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(w.fuel.body_refreshes, refreshes + 1, "one in-place refresh");
    assert!(w.body_alive(b as u32), "the body keeps its slot (no rebuild)");
    assert_eq!(w.sleep.asleep, asleep_before, "nothing woke");
    // Every point of the body moves as before, so the momentum is the new masses times the old
    // point velocities, to rounding.
    let mut want = Vec3::ZERO;
    let mut m = 0.0;
    for i in 0..12usize {
        if w.node_body[i] as usize == b {
            let mi = mass(&w, i);
            want = want + (v + omega.cross(w.pos[i] - centre)) * mi;
            m += mi;
        }
    }
    let got = w.body_vel[b] * w.body_mass[b];
    let d = (got - want).length();
    assert!(d <= 1e-12 * m * 100.0, "momentum off by {d:e}");
    assert!((w.body_omega[b] - omega).length() == 0.0, "the spin is kept");
    assert!((w.body_mass[b] - m).abs() < 1e-12 * m);
    assert!((m - 94.0).abs() < 1e-9, "{m} kg: 100 kg less 6 kg of fuel");
}

#[test]
fn bad_tank_and_feed_records_are_rejected_and_change_nothing() {
    let mut w = rocket(10.0, 1.0);
    let h = state_hash(&w);
    let bad = [
        tank(0.0, 0.0),
        tank(10.0, 11.0),
        tank(10.0, -1.0),
        tank_nodes(5, &[(0, 1.0)]),
        tank_nodes(0, &[(1, 1.0)]),          // already in a tank
        tank_nodes(0, &[(0, 1.0), (0, 1.0)]), // listed twice
        tank_nodes(0, &[(0, 3.0)]),          // a 30 kg share of the 20 kg node: no fuel-free mass left
        tank_nodes(0, &[(9, 1.0)]),
        tank_nodes(0, &[(0, 0.0)]),
        feed(0, 1.0, &[0]), // thruster already fed
        feed(7, 1.0, &[0]),
        rec(CMD_SET_FUEL, 0, 0, [11.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_FUEL, 3, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
    ];
    for c in bad {
        assert_eq!(apply(&mut w, &[c]), vec![REJECTED], "{c:?}");
    }
    assert_eq!(state_hash(&w), h);
}

#[test]
fn fuel_is_hashed_and_saved() {
    let mut a = rocket(75.0, 7.5);
    let b = rocket(75.0, 7.5);
    assert_eq!(state_hash(&a), state_hash(&b));
    apply_ok(&mut a, &[rec(CMD_SET_FUEL, 0, 0, [70.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_ne!(state_hash(&a), state_hash(&b), "the fuel level is in the hash");
    for _ in 0..100 {
        step(&mut a);
    }
    let mut loaded = World::load(&a.save()).expect("loads");
    for _ in 0..600 {
        step(&mut a);
        step(&mut loaded);
        assert_eq!(state_hash(&a), state_hash(&loaded));
        assert_eq!(a.events, loaded.events);
    }
    assert_eq!(a.fuel.fuel[0], 0.0);
}

#[test]
fn a_world_without_fuel_hashes_as_before() {
    // The thrust test's pair, made again here: no tank, no feed, so the fuel section is absent
    // and a thruster with no feed never runs dry.
    let mut w = World::new();
    apply_ok(&mut w, &[node(0.0, 100.0, 0.0, 30.0), node(2.0, 100.0, 0.0, 70.0), beam(0, 1, 2.0), thruster(0, 1, 3000.0), throttle(0, 1.0)]);
    for _ in 0..600 {
        step(&mut w);
    }
    assert!(!w.fuel.any());
    assert_eq!(w.thr_throttle[0], 1.0);
    assert_eq!((mass(&w, 0), mass(&w, 1)), (30.0, 70.0));
}
