//! Breaking pins (plan 028, phase 28.4): a hinge with a pin-force threshold comes apart when the
//! mean pin force of a step passes it, and the two sides become separate vessels.
//!
//! The scene: two 4 kg rigid arm pieces in a line along x, joined by a hinge about z, falling
//! freely. Equal and opposite pulls on their far ends then put exactly that force through the pins.

use beam_core::command::*;
use beam_core::event::EVENT_JOINT_BROKEN;
use beam_core::maths::PI;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

const NO_PARENT: u32 = u32::MAX;

struct Arm {
    j: u32,
    /// The far end node of each piece.
    ends: [u32; 2],
}

fn arm(w: &mut World, z: Real) -> Arm {
    let at = Vec3::new(0.0, 100.0, z);
    let mut hinge = [[0u32; 3]; 2];
    let mut ends = [0u32; 2];
    for (side, x) in [-1.0 as Real, 1.0].into_iter().enumerate() {
        let seg = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).expect("segment");
        let places = [
            Vec3::new(0.0, 0.0, -0.1),
            Vec3::new(0.0, 0.0, 0.1),
            Vec3::new(0.5 * x, 0.1, 0.0),
            Vec3::new(x, 0.0, 0.0),
        ];
        let ids = places.map(|p| {
            let n = w.add_node(at + p, 1.0, 0.02).index;
            assert!(w.assign_node_segment(n, seg));
            n
        });
        w.make_rigid(&[seg]).expect("a rigid piece");
        hinge[side] = [ids[0], ids[1], ids[2]];
        ends[side] = ids[3];
    }
    let [a, b] = hinge;
    let j = w
        .add_joint([a[0], a[1], a[2], b[0], b[1], b[2]], -PI, PI)
        .expect("joint");
    Arm { j, ends }
}

/// One step with the two ends pulled apart at `force`. Returns the broken events it sent.
fn pull(w: &mut World, arms: &[(&Arm, Real)]) -> Vec<(u32, Real)> {
    for &(a, force) in arms {
        w.add_force(a.ends[0], Vec3::new(-force, 0.0, 0.0));
        w.add_force(a.ends[1], Vec3::new(force, 0.0, 0.0));
    }
    step(w);
    w.events
        .iter()
        .filter(|e| e.kind == EVENT_JOINT_BROKEN)
        .map(|e| (e.index, e.value))
        .collect()
}

fn gap(w: &World, a: &Arm) -> Real {
    (w.pos[a.ends[1] as usize] - w.pos[a.ends[0] as usize]).length()
}

fn one_vessel(w: &World, a: &Arm) -> bool {
    w.node_vessel(a.ends[0]) == w.node_vessel(a.ends[1])
}

#[test]
fn a_pull_under_the_threshold_holds() {
    let mut w = World::new();
    let a = arm(&mut w, 0.0);
    assert!(w.set_joint_pin_break(a.j, 2000.0));
    for _ in 0..180 {
        assert!(pull(&mut w, &[(&a, 1500.0)]).is_empty());
    }
    println!("1,500 N against 2,000 N: ends {:.4} m apart (built 2)", gap(&w, &a));
    assert!(!w.joint_dead[a.j as usize] && one_vessel(&w, &a));
    // Still one arm: the pieces may flex a little about the hinge, never come apart.
    assert!((gap(&w, &a) - 2.0).abs() < 0.05);
}

#[test]
fn a_pull_over_the_threshold_splits_the_arm() {
    let mut w = World::new();
    let a = arm(&mut w, 0.0);
    assert!(w.set_joint_pin_break(a.j, 2000.0));
    assert_eq!(pull(&mut w, &[(&a, 2500.0)]), vec![(a.j, 2000.0)]);
    assert!(w.joint_dead[a.j as usize]);
    assert!(!one_vessel(&w, &a), "the pieces are separate vessels");
    for _ in 0..60 {
        assert!(pull(&mut w, &[(&a, 2500.0)]).is_empty(), "it breaks once");
    }
    println!("2,500 N against 2,000 N: ends {:.1} m apart after a second", gap(&w, &a));
    assert!(gap(&w, &a) > 100.0);
}

#[test]
fn no_threshold_never_breaks() {
    let mut w = World::new();
    let a = arm(&mut w, 0.0);
    for _ in 0..60 {
        assert!(pull(&mut w, &[(&a, 1e5)]).is_empty());
    }
    assert!(!w.joint_dead[a.j as usize] && one_vessel(&w, &a));
}

fn rec(a: u32, force: Real) -> Command {
    Command {
        kind: CMD_SET_JOINT_PIN_BREAK,
        a,
        b: 0,
        reserved: 0,
        f: [force, 0.0, 0.0, 0.0, 0.0, 0.0],
    }
}

#[test]
fn command_and_hash_gating() {
    let mut w = World::new();
    let a = arm(&mut w, 0.0);
    let before = state_hash(&w);
    let mut r = Vec::new();
    let bad = [rec(1, 100.0), rec(0, 0.0), rec(0, -5.0), rec(0, Real::NAN)];
    apply_commands(&mut w, &bad, &mut r);
    assert!(r.iter().all(|&x| x == REJECTED), "{r:?}");
    assert_eq!(state_hash(&w), before, "a rejected record changed the world");
    apply_commands(&mut w, &[rec(a.j, 2000.0)], &mut r);
    assert_eq!(r, vec![1]);
    assert_ne!(state_hash(&w), before, "a threshold is in the hash");
}

#[test]
fn one_hash_on_every_thread_count_and_after_a_load() {
    let run = |threads: u32, reload: bool| {
        let mut w = World::new();
        w.threads = threads;
        let arms: Vec<Arm> = (0..12).map(|k| arm(&mut w, 2.0 * k as Real)).collect();
        for a in &arms {
            assert!(w.set_joint_pin_break(a.j, 2000.0));
        }
        for t in 0..120 {
            if reload && t == 60 {
                w = World::load(&w.save()).expect("the save loads");
                w.threads = threads;
            }
            // Pulls climb with the step, each arm at its own pace, so some break early, some late
            // and the first one never.
            let pulls: Vec<(&Arm, Real)> = arms
                .iter()
                .enumerate()
                .map(|(k, a)| (a, 25.0 * k as Real * (t as Real / 10.0)))
                .collect();
            pull(&mut w, &pulls);
        }
        let dead = arms.iter().filter(|a| w.joint_dead[a.j as usize]).count();
        (state_hash(&w), dead)
    };
    let one = run(1, false);
    println!("{} of 12 arms broke, hash {:016x}", one.1, one.0);
    assert!(one.1 > 0 && one.1 < 12);
    assert_eq!(run(2, false), one);
    assert_eq!(run(8, false), one);
    assert_eq!(run(2, true), one);
}

/// The same arm and pull as `test/character.test.ts` builds through the WebAssembly commands.
const BREAK_HASH: u64 = 0xf55c_6f09_210f_3e1b;

#[test]
fn the_break_has_the_pinned_hash() {
    let mut w = World::new();
    let a = arm(&mut w, 0.0);
    assert!(w.set_joint_pin_break(a.j, 2000.0));
    for _ in 0..30 {
        pull(&mut w, &[(&a, 2500.0)]);
    }
    let h = state_hash(&w);
    println!("break hash {h:#018x}");
    assert_eq!(h, BREAK_HASH);
}
