//! Plan 021, phase 21.3: a decoupler fired by command. Two pieces joined by a seam of eight beams
//! in one break group fall free; firing the group splits them into two vessels whose masses sum
//! to the whole, the push adds no momentum to the pair and exactly its impulse to each piece, the
//! staged event carries the impulse, and bad fires are refused with nothing changed.

use beam_core::command::*;
use beam_core::event::{EVENT_SPLIT, EVENT_STAGED};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn node(x: f64, y: f64, z: f64, mass: f64) -> Command {
    rec(CMD_ADD_NODE, 0, 0, [x, y, z, 1.0 / mass, 0.1, 0.0])
}

fn beam(w: &World, a: u32, b: u32) -> Command {
    let rest = (w.pos[b as usize] - w.pos[a as usize]).length();
    rec(CMD_ADD_BEAM, a, b, [rest, 1e-6, 5.0, 0.2, 0.5, 0.0])
}

fn fire(group: u32, impulse: f64, d: [f64; 3]) -> Command {
    rec(CMD_FIRE_DECOUPLER, group, 0, [impulse, d[0], d[1], d[2], 0.0, 0.0])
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

/// Lower piece: a square ring at y = 0 (nodes 0..4, 30 kg each) and an apex below (node 4,
/// 50 kg), segment 0. Upper piece: a square ring at y = 0.4 (nodes 5..9, 20 kg each) and an apex
/// above (node 9, 40 kg), segment 1. No ground: they fall free, near the origin so that rounding
/// of positions stays far below the 1e-12 the momentum is checked to. The seam: each lower ring node to the upper one above it and the next one
/// round, eight beams in break group 0. Unequal masses, so the two pieces take different speeds.
fn pair() -> World {
    let mut w = World::new();
    let ring = [(1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0)];
    let mut cmds = Vec::new();
    for &(x, z) in &ring {
        cmds.push(node(x, 0.0, z, 30.0));
    }
    cmds.push(node(0.0, -1.0, 0.0, 50.0));
    for &(x, z) in &ring {
        cmds.push(node(x, 0.4, z, 20.0));
    }
    cmds.push(node(0.0, 1.4, 0.0, 40.0));
    cmds.push(rec(CMD_ADD_SEGMENT, u32::MAX, 0, [0.0; 6]));
    cmds.push(rec(CMD_ADD_SEGMENT, 0, 0, [0.01, 1e-5, 0.0, 0.0, 0.0, 0.0]));
    for n in 0..10 {
        cmds.push(rec(CMD_SET_NODE_SEGMENT, n, if n < 5 { 0 } else { 1 }, [0.0; 6]));
    }
    apply_ok(&mut w, &cmds);
    let mut beams = Vec::new();
    for base in [0u32, 5] {
        for k in 0..4 {
            beams.push(beam(&w, base + k, base + (k + 1) % 4));
            beams.push(beam(&w, base + k, base + 4));
        }
        beams.push(beam(&w, base, base + 2));
        beams.push(beam(&w, base + 1, base + 3));
    }
    apply_ok(&mut w, &beams);
    let first_seam = w.beam_count();
    let mut seam = Vec::new();
    for k in 0..4 {
        seam.push(beam(&w, k, 5 + k));
        seam.push(beam(&w, k, 5 + (k + 1) % 4));
    }
    apply_ok(&mut w, &seam);
    let s: Vec<Real> = (first_seam..first_seam + 8).map(|k| k as Real).collect();
    apply_ok(
        &mut w,
        &[
            rec(CMD_ADD_BREAK_GROUP, 0, 0, [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_ADD_GROUP_BEAMS, 0, 4, [s[0], s[1], s[2], s[3], 0.0, 0.0]),
            rec(CMD_ADD_GROUP_BEAMS, 0, 4, [s[4], s[5], s[6], s[7], 0.0, 0.0]),
        ],
    );
    w
}

/// The two pieces' momenta, by the vessel of node 0 and of node 5.
fn piece_momenta(w: &World) -> (Vec3, Vec3) {
    (w.vessel_momentum(w.node_vessel(0)).0, w.vessel_momentum(w.node_vessel(5)).0)
}

fn kinetic(w: &World) -> Real {
    (0..w.node_count() as usize).map(|i| 0.5 / w.inv_mass[i] * w.vel[i].dot(w.vel[i])).sum()
}

const J: Real = 150.0;

/// Steps `before` steps joined, fires with impulse `j` along +y, steps once more.
fn fired(j: Real, before: u32) -> World {
    let mut w = pair();
    for _ in 0..before {
        step(&mut w);
    }
    apply_ok(&mut w, &[fire(0, j, [0.0, 2.0, 0.0])]);
    step(&mut w);
    w
}

#[test]
fn a_fire_splits_the_pair_into_two_vessels_whose_masses_sum_to_the_whole() {
    let mut w = pair();
    for _ in 0..30 {
        step(&mut w);
    }
    let whole = w.vessel_mass(0);
    apply_ok(&mut w, &[fire(0, J, [0.0, 1.0, 0.0])]);
    step(&mut w);
    assert!(w.events.iter().any(|e| e.kind == EVENT_SPLIT), "no split event");
    let (a, b) = (w.node_vessel(0), w.node_vessel(5));
    assert_ne!(a, b, "the pieces are still one vessel");
    for i in 0..10 {
        assert_eq!(w.node_vessel(i), if i < 5 { a } else { b }, "node {i}");
    }
    let sum = w.vessel_mass(a) + w.vessel_mass(b);
    let ulp = whole * Real::EPSILON;
    assert!((sum - whole).abs() <= 3.0 * ulp, "masses {sum} against {whole}");
    let staged: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_STAGED).collect();
    assert_eq!(staged.len(), 1);
    assert_eq!((staged[0].index, staged[0].step, staged[0].value), (0, 31, J));
    assert_eq!(w.events[0].kind, EVENT_STAGED, "the staged event leads the step's events");
}

#[test]
fn the_push_adds_no_momentum_to_the_pair_and_its_impulse_to_each_piece() {
    // The same fall fired with no push is the control: every other force is the same.
    let pushed = fired(J, 30);
    let still = fired(0.0, 30);
    let (pa, pb) = piece_momenta(&pushed);
    let (qa, qb) = piece_momenta(&still);
    let total = (pa + pb) - (qa + qb);
    assert!(total.length() <= 1e-12 * J, "the push added momentum {total:?}");
    let up = Vec3::new(0.0, J, 0.0);
    assert!(((pb - qb) - up).length() <= 1e-12 * J, "upper piece got {:?}", pb - qb);
    assert!(((pa - qa) + up).length() <= 1e-12 * J, "lower piece got {:?}", pa - qa);
    // The energy it adds is the impulse pair's on two free pieces, within 2% while they still ring.
    let (ma, mb) = (170.0, 120.0);
    let want = 0.5 * J * J * (1.0 / ma + 1.0 / mb);
    let got = kinetic(&pushed) - kinetic(&still);
    eprintln!("pair momentum off by {:.3e} of J; energy added {got:.4} J, the pair's {want:.4} J", total.length() / J);
    assert!((got - want).abs() <= 0.02 * want, "energy added {got} J, the pair's {want} J");
}

#[test]
fn a_fire_with_no_push_still_splits_and_logs_zero() {
    let w = fired(0.0, 10);
    assert_ne!(w.node_vessel(0), w.node_vessel(5));
    let e = w.events.iter().find(|e| e.kind == EVENT_STAGED).expect("a staged event");
    assert_eq!(e.value, 0.0);
}

#[test]
fn bad_fires_are_refused_with_nothing_changed() {
    let mut w = pair();
    step(&mut w);
    let h = state_hash(&w);
    let bad = [
        fire(1, J, [0.0, 1.0, 0.0]),
        fire(0, -1.0, [0.0, 1.0, 0.0]),
        fire(0, J, [0.0, 0.0, 0.0]),
        fire(0, Real::NAN, [0.0, 1.0, 0.0]),
        fire(0, J, [0.0, Real::INFINITY, 0.0]),
        // Sideways: every seam beam's ends are level along x for the verticals, so refused.
        fire(0, J, [1.0, 0.0, 0.0]),
    ];
    for c in bad {
        assert_eq!(apply(&mut w, &[c]), vec![REJECTED], "{c:?}");
    }
    assert_eq!(state_hash(&w), h, "a refused fire changed the world");
    assert!(w.fuel.staged.is_empty());
    // Fired once, the group has nothing left to fire.
    apply_ok(&mut w, &[fire(0, J, [0.0, 1.0, 0.0])]);
    assert_eq!(apply(&mut w, &[fire(0, J, [0.0, 1.0, 0.0])]), vec![REJECTED]);
}

#[test]
fn a_fired_run_replays_to_one_hash() {
    let a = fired(J, 20);
    let b = fired(J, 20);
    assert_eq!(state_hash(&a), state_hash(&b));
    let mut a = a;
    let mut b = b;
    for _ in 0..60 {
        step(&mut a);
        step(&mut b);
    }
    assert_eq!(state_hash(&a), state_hash(&b));
    assert_ne!(state_hash(&fired(J, 20)), state_hash(&fired(0.0, 20)), "the push left no mark");
}
