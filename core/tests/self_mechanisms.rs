//! Plan 016, phase 16.5: a driven joint with self-collision on (`SELF_ON`, the assembler's mode).
//! A servo stalled for 10 simulated minutes against a load above its cap adds no energy, exactly
//! as in `joint.rs`, and the self-collision stage lists no pair at all: the arm's axis and
//! reference nodes sit on top of the frame's (the hinge socket), which the socket rule of
//! `World::live_links` keeps out of the search, and nothing else touches. Run with `--nocapture`
//! for the numbers.

use beam_core::command::*;
use beam_core::joint::JOINT_SERVO;
use beam_core::maths::PI;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::world::World;

const NO_PARENT: u32 = u32::MAX;
const G: Real = 9.81;
const CAP_SLACK: Real = 1e-12;

fn rec(kind: u32, a: u32, b: u32, f0: Real) -> Command {
    Command { kind, a, b, reserved: 0, f: [f0, 0.0, 0.0, 0.0, 0.0, 0.0] }
}

/// The hanging arm of `joint.rs`: frame nodes 0 to 2 pinned, arm nodes 3 to 13 one rigid body.
fn hanging_arm(w: &mut World) -> (Vec<u32>, u32) {
    let axis = [Vec3::new(0.0, 0.0, -0.5), Vec3::new(0.0, 0.0, 0.5), Vec3::new(0.0, -0.6, 0.0)];
    let frame: Vec<u32> = axis.iter().map(|&p| w.add_node(p, 0.0, 0.05).index).collect();
    let seg = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).expect("segment");
    let mut nodes: Vec<(Vec3, Real)> = axis.iter().map(|&p| (p, 0.1)).collect();
    for k in 0..8 {
        let sx = if k & 1 != 0 { 0.15 } else { -0.15 };
        let sy = if k & 2 != 0 { 0.5 } else { -0.5 };
        let sz = if k & 4 != 0 { 0.5 } else { -0.5 };
        nodes.push((Vec3::new(sx, -0.6 + sy, sz), 1.0));
    }
    let arm: Vec<u32> = nodes
        .iter()
        .map(|&(p, m)| {
            let n = w.add_node(p, 1.0 / m, 0.05).index;
            assert!(w.assign_node_segment(n, seg));
            n
        })
        .collect();
    w.make_rigid(&[seg]).expect("a part is not degenerate");
    let j = w
        .add_joint([frame[0], frame[1], frame[2], arm[0], arm[1], arm[2]], -PI, PI)
        .expect("joint");
    (arm, j)
}

fn energy(w: &World, ids: &[u32]) -> Real {
    ids.iter()
        .map(|&i| {
            let u = i as usize;
            let m = 1.0 / w.inv_mass[u];
            0.5 * m * w.vel[u].length_squared() + m * G * w.pos[u].y
        })
        .sum()
}

#[test]
fn a_stalled_servo_with_self_collision_on_gains_no_energy_and_touches_nothing() {
    let mut w = World::new();
    let (arm, j) = hanging_arm(&mut w);
    let n = w.pos.len();
    assert!(w.set_collide(false, 0, &[(1u32 << n) - 1]), "every node collides");
    let mut res = Vec::new();
    let cmds = [
        rec(CMD_SET_PART, 0, 3, 0.0),
        rec(CMD_SET_PART, 3, (n - 3) as u32, 1.0),
        rec(CMD_SET_SELF_COLLIDE, 1, 0, 0.0),
    ];
    assert_eq!(apply_commands(&mut w, &cmds, &mut res), 0, "self-collision setup accepted");
    let m: Real = arm.iter().map(|&i| 1.0 / w.inv_mass[i as usize]).sum();
    let c = w.body_centre[w.node_body[arm[0] as usize] as usize];
    let d = -c.y;
    let cap = 0.5 * m * G * d;
    assert!(w.set_joint_target(j, JOINT_SERVO, 0.5 * PI, 0.2, cap));
    let e = |w: &World| energy(w, &arm) - cap * w.joint_angle[0];
    let (mut e0, mut e_max) = (0.0, Real::NEG_INFINITY);
    let (mut worst, mut top): (Real, Real) = (0.0, 0.0);
    let (mut pairs, mut impulse): (u32, Real) = (0, 0.0);
    let (mut active, mut filtered) = (0u32, 0u32);
    for s in 0..36_000u32 {
        step(&mut w);
        worst = worst.max(w.joint_peak[0] / cap);
        pairs = pairs.max(w.craft_search_stats().self_pairs);
        impulse += w.self_impulse;
        active = active.max(w.collide.active_count());
        filtered = filtered.max(w.craft_search_stats().self_filtered);
        if s + 1 == 3600 {
            e0 = e(&w);
        }
        if s + 1 >= 3600 {
            e_max = e_max.max(e(&w));
            top = top.max(w.joint_angle[0]);
        }
    }
    println!(
        "self on, stalled servo: highest angle {top:.6}, E gained over minutes 1-10 {:+.3e} J, peak/cap {worst:.9}, \
         most active nodes {active}, most filtered {filtered}, most self pairs {pairs}, total self impulse {impulse:.3e}",
        e_max - e0
    );
    assert!(top < 0.6, "stalls short of the target: {top}");
    assert!(e_max - e0 < 1e-6, "energy gained {}", e_max - e0);
    assert!(worst <= 1.0 + CAP_SLACK, "peak/cap {worst}");
    assert!(filtered > 0, "the socket pairs were candidates and were dropped by the rule");
    assert_eq!(pairs, 0, "the hinge socket lists no self pair");
    assert_eq!(impulse, 0.0, "no self impulse");
}
