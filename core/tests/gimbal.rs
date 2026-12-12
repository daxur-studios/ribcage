//! Phase 23.1: the gimbal. Two nozzle angles turn a thruster's push in the engine's own frame,
//! held within a limit and moved at most a slew rate per second; bad records are rejected; the
//! state is hashed and saved once a gimbal exists, and a world without one hashes as before.

use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

const G: Real = 9.81;
const DT: Real = 1.0 / 60.0;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn node(x: f64, y: f64, z: f64, mass: f64) -> Command {
    rec(CMD_ADD_NODE, 0, 0, [x, y, z, 1.0 / mass, 0.1, 0.0])
}

fn beam(a: u32, b: u32, rest: f64) -> Command {
    rec(CMD_ADD_BEAM, a, b, [rest, 1e-7, 5.0, 0.2, 0.5, 0.0])
}

fn setup(t: u32, limit: f64, rate: f64, r: f64) -> Command {
    rec(CMD_SET_GIMBAL, t, 1, [limit, rate, r, 0.0, 0.0, 0.0])
}

fn target(t: u32, p: f64, q: f64) -> Command {
    rec(CMD_SET_GIMBAL, t, 0, [p, q, 0.0, 0.0, 0.0, 0.0])
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn momentum(w: &World) -> Vec3 {
    let mut p = Vec3::ZERO;
    for i in 0..w.node_count() as usize {
        if w.node_alive(i as u32) && w.inv_mass[i] != 0.0 {
            p = p + w.vel[i] * (1.0 / w.inv_mass[i]);
        }
    }
    p
}

/// Tail at the origin side, head 2 m along +x, reference node 1 m along +z from the tail: the
/// engine frame is z = +x (world), x = +z (world), y = z × x = −y (world). 101 kg in all.
fn engine(max: f64) -> World {
    let mut w = World::new();
    let r = apply(
        &mut w,
        &[
            node(0.0, 100.0, 0.0, 30.0),
            node(2.0, 100.0, 0.0, 70.0),
            node(0.0, 100.0, 1.0, 1.0),
            beam(0, 1, 2.0),
            beam(0, 2, 1.0),
            beam(1, 2, (5.0 as Real).sqrt()),
            rec(CMD_ADD_THRUSTER, 0, 1, [max, 0.0, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    assert_eq!(r[6], 0, "the thruster is number 0");
    w
}

/// The push of the first step, from the momentum it gives (gravity taken out).
fn first_push(w: &mut World) -> Vec3 {
    step(w);
    let p = momentum(w) * (1.0 / DT);
    Vec3::new(p.x, p.y + 101.0 * G, p.z)
}

#[test]
fn the_push_turns_by_the_angles_in_the_engine_frame() {
    let max = 4000.0;
    // q about the frame's y tilts the push toward the frame's x (world +z).
    let mut w = engine(max);
    let r = apply(&mut w, &[setup(0, 0.3, 100.0, 2.0), target(0, 0.0, 0.2), rec(CMD_SET_THROTTLE, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(r, vec![1, 1, 1]);
    let f = first_push(&mut w);
    assert!((f.length() - max).abs() < 1e-6 * max, "|f| = {}", f.length());
    assert!((f.z / f.x - (0.2 as Real).tan()).abs() < 1e-9, "f = {f:?}");
    assert!(f.y.abs() < 1e-6, "f = {f:?}");
    // p about the frame's x tilts it toward −y of the frame (world +y).
    let mut w = engine(max);
    apply(&mut w, &[setup(0, 0.3, 100.0, 2.0), target(0, 0.25, 0.0), rec(CMD_SET_THROTTLE, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    let f = first_push(&mut w);
    assert!((f.y / f.x - (0.25 as Real).tan()).abs() < 1e-9, "f = {f:?}");
    assert!(f.z.abs() < 1e-6, "f = {f:?}");
}

#[test]
fn targets_are_held_within_the_limit() {
    let mut w = engine(4000.0);
    apply(&mut w, &[setup(0, 0.1, 100.0, 2.0), target(0, -1.0, 1.0), rec(CMD_SET_THROTTLE, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    step(&mut w);
    assert_eq!(w.thr_gim_angle[0], [-0.1, 0.1]);
}

#[test]
fn angles_move_at_the_slew_rate() {
    let mut w = engine(4000.0);
    // 0.6 rad/s is 0.01 rad a step: 0.3 is reached in 30 steps, and not before.
    apply(&mut w, &[setup(0, 0.5, 0.6, 2.0), target(0, 0.3, -0.3)]);
    for _ in 0..10 {
        step(&mut w);
    }
    let [p, q] = w.thr_gim_angle[0];
    assert!((p - 0.1).abs() < 1e-12 && (q + 0.1).abs() < 1e-12, "after 10 steps {p} {q}");
    for _ in 0..19 {
        step(&mut w);
    }
    assert!(w.thr_gim_angle[0][0] < 0.3);
    step(&mut w);
    let [p, q] = w.thr_gim_angle[0];
    assert!((p - 0.3).abs() < 1e-12 && (q + 0.3).abs() < 1e-12, "after 30 steps {p} {q}");
    // It turns with the throttle at zero too: the nozzle moves whether or not it fires.
    assert_eq!(momentum(&w).x, 0.0);
}

#[test]
fn bad_records_are_rejected() {
    let mut w = engine(4000.0);
    let r = apply(
        &mut w,
        &[
            target(0, 0.1, 0.0),          // no gimbal yet
            setup(1, 0.1, 1.0, 2.0),      // no thruster 1
            setup(0, 0.6, 1.0, 2.0),      // limit over 0.5
            setup(0, 0.1, 0.0, 2.0),      // no rate
            setup(0, 0.1, 1.0, 0.0),      // the tail
            setup(0, 0.1, 1.0, 1.0),      // the head
            setup(0, 0.1, 1.0, 9.0),      // no node 9
            setup(0, 0.1, 1.0, 2.5),      // not a whole number
            rec(CMD_SET_GIMBAL, 0, 2, [0.1, 1.0, 2.0, 0.0, 0.0, 0.0]),
            setup(0, 0.1, 1.0, 2.0),
            target(0, Real::NAN, 0.0),
        ],
    );
    let mut want = vec![REJECTED; 11];
    want[9] = 1;
    assert_eq!(r, want);
    assert_eq!(w.thr_gim_target[0], [0.0, 0.0]);
}

#[test]
fn a_deleted_reference_pushes_straight() {
    let max = 4000.0;
    let mut w = engine(max);
    apply(&mut w, &[setup(0, 0.3, 100.0, 2.0), target(0, 0.0, 0.2), rec(CMD_DELETE_NODE, 2, 0, [0.0; 6]), rec(CMD_SET_THROTTLE, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    let f = first_push(&mut w);
    assert!(f.z.abs() < 1e-9 && (f.x - max).abs() < 1e-6 * max, "f = {f:?}");
}

#[test]
fn gimbals_are_hashed_and_saved() {
    let mut plain = engine(4000.0);
    let before = state_hash(&plain);
    let mut w = engine(4000.0);
    apply(&mut w, &[setup(0, 0.3, 1.0, 2.0)]);
    assert_ne!(state_hash(&w), before, "a gimbal is in the hash");
    apply(&mut w, &[target(0, 0.2, -0.1), rec(CMD_SET_THROTTLE, 0, 0, [0.5, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    for _ in 0..20 {
        step(&mut w);
        step(&mut plain);
    }
    let mut back = World::load(&w.save()).expect("the save loads");
    for _ in 0..20 {
        step(&mut w);
        step(&mut back);
    }
    assert_eq!(state_hash(&back), state_hash(&w), "a loaded world steps on to the same hash");
    assert_eq!(back.thr_gim_angle[0], w.thr_gim_angle[0]);
}
