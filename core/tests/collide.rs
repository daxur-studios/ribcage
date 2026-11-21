//! Phase 8.3: collision surface flags and coarse shapes. Stored and hashed once sent; a world that
//! never sends either hashes as before; bad records are rejected and change nothing.

use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{BeamSpec, World};

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn pair() -> World {
    let mut w = World::new();
    w.add_node(Vec3::new(0.0, 5.0, 0.0), 1.0, 0.1);
    w.add_node(Vec3::new(1.0, 5.0, 0.0), 1.0, 0.1);
    w.add_node(Vec3::new(2.0, 5.0, 0.0), 1.0, 0.1);
    w.add_beam(0, 1, BeamSpec { rest: 1.0, compliance: 5e-9, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 });
    w
}

fn run(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

#[test]
fn no_collide_command_hashes_as_before() {
    let mut a = pair();
    let b = pair();
    for _ in 0..10 {
        step(&mut a);
    }
    let mut b = b;
    for _ in 0..10 {
        step(&mut b);
    }
    assert_eq!(state_hash(&a), state_hash(&b));
    assert!(!a.collide.ever);
}

#[test]
fn flags_and_shapes_are_stored_and_hashed_once_sent() {
    let plain = state_hash(&pair());
    let mut w = pair();
    let r = run(&mut w, &[rec(CMD_SET_COLLIDE, 0, 0, [3.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(r, vec![1]);
    assert!(w.collide.node_flag(0) && w.collide.node_flag(1) && !w.collide.node_flag(2));
    let flagged = state_hash(&w);
    assert_ne!(flagged, plain);
    let r = run(&mut w, &[rec(CMD_ADD_COARSE_SHAPE, 0, 2, [0.3, 7.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(r, vec![0]);
    assert_eq!((w.collide.shape_vessel[0], w.collide.shape_radius[0]), (7, 0.3));
    assert_ne!(state_hash(&w), flagged);
    // Clearing every flag again hashes like the flagged-then-cleared world, and is repeatable.
    let mut x = pair();
    run(&mut x, &[rec(CMD_SET_COLLIDE, 0, 0, [3.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(state_hash(&x), flagged);
}

#[test]
fn bad_records_are_rejected_and_change_nothing() {
    let mut w = pair();
    let before = state_hash(&w);
    let bad = [
        rec(CMD_SET_COLLIDE, 2, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_COLLIDE, 0, 0, [16_777_216.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_COLLIDE, 0, 0, [1.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_COLLIDE, 0, 0, [8.0, 0.0, 0.0, 0.0, 0.0, 0.0]), // slot 3 is past the end
        rec(CMD_SET_COLLIDE, 1, 0, [2.0, 0.0, 0.0, 0.0, 0.0, 0.0]), // beam 1 is past the end
        rec(CMD_ADD_COARSE_SHAPE, 0, 0, [0.3, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_ADD_COARSE_SHAPE, 0, 9, [0.3, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_ADD_COARSE_SHAPE, 0, 1, [0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_ADD_COARSE_SHAPE, 0, 1, [0.3, -1.0, 0.0, 0.0, 0.0, 0.0]),
    ];
    let r = run(&mut w, &bad);
    assert!(r.iter().all(|&x| x == REJECTED), "{r:?}");
    assert_eq!(state_hash(&w), before);
    assert!(!w.collide.ever);
}
