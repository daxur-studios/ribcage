//! Plan 016, phase 16.3: activation. With self-collision on (`SELF_ON`, mode 1) a part collides
//! with its own craft only once it is active: a beam of it broke, the seam to a neighbour folded
//! past `FOLD_ANGLE`, or a moving joint drives it. An intact craft lists no self pair; a split
//! that leaves a vessel with one part ends its activation; at most `ACTIVE_CAP` parts per vessel
//! are active. Run with `--nocapture` to see the numbers.

use beam_core::activate::{ACTIVE_CAP, FOLD_ANGLE};
use beam_core::command::{apply_commands, Command, CMD_BREAK_BEAM, CMD_SET_PART, CMD_SET_SELF_COLLIDE};
use beam_core::joint::JOINT_SERVO;
use beam_core::maths::{sin_cos, PI};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::{BeamSpec, World};

const STIFF: BeamSpec = BeamSpec { rest: 0.0, compliance: 1e-8, damping: 0.0, yield_strain: 1e9, break_strain: 1e9 };
const NO_PARENT: u32 = u32::MAX;

fn beam(w: &mut World, a: u32, b: u32) -> u32 {
    let rest = (w.pos[a as usize] - w.pos[b as usize]).length();
    w.add_beam(a, b, BeamSpec { rest, ..STIFF }).index
}

fn rec(kind: u32, a: u32, b: u32, f0: Real) -> Command {
    Command { kind, a, b, reserved: 0, f: [f0, 0.0, 0.0, 0.0, 0.0, 0.0] }
}

fn send(w: &mut World, cmds: &[Command]) {
    let mut res = Vec::new();
    assert_eq!(apply_commands(w, cmds, &mut res), 0, "a command was refused");
}

fn tag(w: &mut World, start: u32, count: u32, part: u32) {
    send(w, &[rec(CMD_SET_PART, start, count, part as Real)]);
}

fn on(w: &mut World, mode: u32) {
    send(w, &[rec(CMD_SET_SELF_COLLIDE, mode, 0, 0.0)]);
}

fn run(w: &mut World, steps: u32) {
    for _ in 0..steps {
        step_with_rule(w, SubstepRule::DEFAULT);
    }
}

fn flag_all(w: &mut World) {
    let masks = |len: u32| -> Vec<u32> {
        (0..len.div_ceil(24)).map(|k| { let left = len - 24 * k; if left >= 24 { (1 << 24) - 1 } else { (1 << left) - 1 } }).collect()
    };
    let (n, b) = (w.node_count(), w.beam_count());
    assert!(w.set_collide(false, 0, &masks(n)));
    assert!(w.set_collide(true, 0, &masks(b)));
}

/// The hairpin of `self_collide.rs`: part 0 is nodes 0 and 1, part 1 nodes 2 and 3, joined by
/// beam 1 (1–2) and the brace, beam 3 (1–3); node 3 lies 0.1 m from node 0 (10 cm radii).
fn hairpin() -> World {
    let mut w = World::new();
    let r = 0.1;
    let n0 = w.add_node(Vec3::new(0.0, 5.0, 0.0), 1.0, r).index;
    let n1 = w.add_node(Vec3::new(1.0, 5.0, 0.0), 1.0, r).index;
    let n2 = w.add_node(Vec3::new(1.0, 5.0, 0.6), 1.0, r).index;
    let n3 = w.add_node(Vec3::new(0.0, 5.0, 0.1), 1.0, r).index;
    beam(&mut w, n0, n1);
    beam(&mut w, n1, n2);
    beam(&mut w, n2, n3);
    beam(&mut w, n1, n3);
    assert!(w.set_collide(false, 0, &[0b1111]));
    assert!(w.set_collide(true, 0, &[0b1111]));
    tag(&mut w, 0, 2, 0);
    tag(&mut w, 2, 2, 1);
    w
}

/// An intact craft with self-collision on lists no self pair and activates nothing, though its
/// two parts overlap by 10 cm (the forced mode lists them).
#[test]
fn intact_craft_lists_no_self_pairs() {
    let mut w = hairpin();
    on(&mut w, 1);
    for _ in 0..30 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert_eq!(w.collide.active_count(), 0);
        assert!(w.craft_pairs().is_empty(), "an intact craft listed self pairs");
    }
    let mut forced = hairpin();
    on(&mut forced, 2);
    forced.find_craft_pairs();
    assert!(!forced.craft_pairs().is_empty(), "the forced mode should list the overlap");
}

/// A cut beam inside part 1 (2–3) activates part 1 at the next step; its overlap with part 0 is
/// listed then, captured as a rest overlap (ignored until it separates), not pushed.
#[test]
fn a_break_activates_its_parts() {
    let mut w = hairpin();
    on(&mut w, 1);
    run(&mut w, 2);
    assert_eq!(w.collide.active_count(), 0);
    send(&mut w, &[rec(CMD_BREAK_BEAM, 2, 0, 0.0)]);
    run(&mut w, 1);
    println!("after the cut: {} active nodes, pairs {:?}", w.collide.active_count(), w.craft_pairs().len());
    assert_eq!(w.collide.active_count(), 2, "part 1 (two nodes) is active");
    assert!(!w.craft_pairs().is_empty(), "the active part is searched against part 0");
    let gap0 = (w.pos[3] - w.pos[0]).length();
    run(&mut w, 10);
    let gap = (w.pos[3] - w.pos[0]).length();
    println!("gap {gap0:.4} -> {gap:.4} m, self impulse last step {:.5}", w.self_impulse);
    assert!((gap - gap0).abs() < 0.02, "a rest overlap captured at activation was pushed ({gap0} -> {gap})");
}

/// A split ends activation: once part 1 is cut off on its own, its flags clear.
#[test]
fn a_split_to_one_part_ends_activation() {
    let mut w = hairpin();
    on(&mut w, 1);
    send(&mut w, &[rec(CMD_BREAK_BEAM, 2, 0, 0.0)]);
    run(&mut w, 1);
    assert_eq!(w.collide.active_count(), 2);
    send(&mut w, &[rec(CMD_BREAK_BEAM, 1, 0, 0.0), rec(CMD_BREAK_BEAM, 3, 0, 0.0)]);
    run(&mut w, 2);
    assert_eq!(w.collide.active_count(), 0, "a vessel of one part keeps no active flag");
}

/// The fold: a pinned plate (part 0) and a live plate (part 1) joined along one edge by two seam
/// beams, so part 1 swings down about the seam under gravity. Nothing is active while the fold
/// reads under `FOLD_ANGLE`; part 1 and part 0 activate on the pass that reads it past.
#[test]
fn a_fold_past_the_angle_activates_both_parts() {
    let mut w = World::new();
    let r = 0.05;
    let plate = |w: &mut World, x0: Real, inv: Real| -> Vec<u32> {
        let ids: Vec<u32> = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)]
            .iter()
            .map(|&(x, z)| w.add_node(Vec3::new(x0 + x, 5.0, z), inv, r).index)
            .collect();
        for a in 0..4 {
            for b in (a + 1)..4 {
                beam(w, ids[a], ids[b]);
            }
        }
        ids
    };
    let a = plate(&mut w, 0.0, 0.0);
    let b = plate(&mut w, 1.1, 1.0);
    beam(&mut w, a[1], b[0]);
    beam(&mut w, a[3], b[2]);
    flag_all(&mut w);
    tag(&mut w, 0, 4, 0);
    tag(&mut w, 4, 4, 1);
    on(&mut w, 1);
    let limit = sin_cos(FOLD_ANGLE).1;
    let mut fired = None;
    let mut last_cos: Real = 1.0;
    for s in 0..120 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        let c = w.collide.fold_min_cos;
        if w.collide.active_count() > 0 {
            fired = Some((s, last_cos, c));
            break;
        }
        assert!(c >= limit, "step {s}: the fold read {c} (past the angle) and nothing activated");
        last_cos = c;
    }
    let (s, before, at) = fired.expect("the folding plate never activated");
    let deg = |c: Real| c.min(1.0).acos() * 180.0 / PI;
    println!("fold: activated after step {s}, the pass before read {:.2} deg, the firing pass {:.2} deg", deg(before), deg(at));
    assert!(deg(at) >= 10.0 - 1e-9);
    assert_eq!(w.collide.active_count(), 8, "both plates activate");
    assert!(w.collide.fold_nodes.is_empty(), "the fired entry is dropped");
}

/// The cap: a chain of 12 triangle parts, each joined to the next by two beams, with one beam
/// inside each of 10 parts cut at once. At most `ACTIVE_CAP` parts activate, in part-tag order.
#[test]
fn at_most_the_cap_of_parts_activate() {
    let mut w = World::new();
    let mut inner = Vec::new();
    let mut prev: Option<[u32; 3]> = None;
    for p in 0..12u32 {
        let x = p as Real * 1.2;
        let n = [
            w.add_node(Vec3::new(x, 5.0, 0.0), 1.0, 0.05).index,
            w.add_node(Vec3::new(x + 1.0, 5.0, 0.0), 1.0, 0.05).index,
            w.add_node(Vec3::new(x + 0.5, 5.0, 0.8), 1.0, 0.05).index,
        ];
        beam(&mut w, n[0], n[1]);
        beam(&mut w, n[1], n[2]);
        inner.push(beam(&mut w, n[0], n[2]));
        if let Some(q) = prev {
            beam(&mut w, q[1], n[0]);
            beam(&mut w, q[2], n[0]);
        }
        prev = Some(n);
    }
    flag_all(&mut w);
    for p in 0..12 {
        tag(&mut w, 3 * p, 3, p);
    }
    on(&mut w, 1);
    run(&mut w, 1);
    let cuts: Vec<Command> = inner[1..11].iter().map(|&k| rec(CMD_BREAK_BEAM, k, 0, 0.0)).collect();
    send(&mut w, &cuts);
    run(&mut w, 1);
    println!("cap: {} active nodes after cutting 10 parts (cap {ACTIVE_CAP})", w.collide.active_count());
    assert_eq!(w.collide.active_count(), 3 * ACTIVE_CAP);
    // Parts 1 to 8 (the lowest tags cut) are the active ones.
    for p in 0..12u32 {
        let want = (1..=8).contains(&p);
        assert_eq!(w.collide.node_act(3 * p), want, "part {p}");
    }
}

/// A driven joint activates the parts of its axis nodes while it moves, for that step only; a
/// servo parked on its target activates nothing.
#[test]
fn a_moving_servo_drives_its_parts_and_a_parked_one_does_not() {
    let mut w = World::new();
    // Frame: three pinned nodes; arm: the hinge's three nodes and a box of eight, all one live part.
    // The frame's reference node is above the axis, out of the arm's sweep (a pinned node inside
    // the arm's box would be a real self contact once the arm is driven, and stall it).
    let axis = [Vec3::new(0.0, 5.0, -0.5), Vec3::new(0.0, 5.0, 0.5), Vec3::new(0.0, 4.4, 0.0)];
    let top = [axis[0], axis[1], Vec3::new(0.0, 5.6, 0.0)];
    let frame: Vec<u32> = top.iter().map(|&p| w.add_node(p, 0.0, 0.05).index).collect();
    let seg = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).expect("segment");
    let mut arm: Vec<u32> = axis.iter().map(|&p| w.add_node(p, 10.0, 0.05).index).collect();
    for k in 0..8 {
        let s = |bit: u32, v: Real| if k & bit != 0 { v } else { -v };
        arm.push(w.add_node(Vec3::new(s(1, 0.15), 4.4 + s(2, 0.5), s(4, 0.5)), 1.0, 0.05).index);
    }
    for &n in &arm {
        assert!(w.assign_node_segment(n, seg));
    }
    for x in 0..arm.len() {
        for y in (x + 1)..arm.len() {
            beam(&mut w, arm[x], arm[y]);
        }
    }
    let j = w.add_joint([frame[0], frame[1], frame[2], arm[0], arm[1], arm[2]], -PI, PI).expect("joint");
    flag_all(&mut w);
    tag(&mut w, 0, 3, 0);
    tag(&mut w, 3, 11, 1);
    on(&mut w, 1);
    assert!(w.set_joint_target(j, JOINT_SERVO, 1.0, 0.5, 200.0));
    let driven = |w: &World| w.collide.driven.iter().map(|x| x.count_ones()).sum::<u32>();
    let mut moving = 0;
    for _ in 0..60 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        moving = moving.max(driven(&w));
    }
    println!("servo moving: {moving} driven nodes, angle {:.4}", w.joint_angle[j as usize]);
    assert_eq!(moving, 14, "both parts of the moving joint (frame 3, arm 11) are driven");
    run(&mut w, 360);
    println!("servo parked: {} driven nodes, angle {:.4}", driven(&w), w.joint_angle[j as usize]);
    assert_eq!(driven(&w), 0, "a parked servo drives nothing");
    assert_eq!(w.collide.active_count(), 0, "driven parts are not stored");
}

/// The mode-1 state is hashed and deterministic: the same run twice and on four threads gives
/// one hash, and it differs from the forced mode's.
#[test]
fn activation_is_hashed_and_deterministic() {
    let go = |mode: u32, threads: u32| {
        let mut w = hairpin();
        on(&mut w, mode);
        w.threads = threads;
        run(&mut w, 5);
        send(&mut w, &[rec(CMD_BREAK_BEAM, 2, 0, 0.0)]);
        run(&mut w, 40);
        state_hash(&w)
    };
    let (a, b, c) = (go(1, 1), go(1, 1), go(1, 4));
    assert_eq!(a, b);
    assert_eq!(a, c, "threads changed the bits");
    assert_ne!(a, go(2, 1), "mode 1 hashes like the forced mode");
}
