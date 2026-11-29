//! Plan 013, phase 13.5b: break groups. A part hangs from three pinned nodes on three beams, two
//! weak and one strong. Loaded, the weak two break; without a group the part is left on the
//! strong one, a strand, and with a group whose share is a half the strong one breaks in the
//! same step. What is left on two nodes (a hinge) lets go whatever the share; a four-corner part
//! that loses one corner does not. The commands' rejections, slot reuse and the hash are checked too.

use beam_core::command::{apply_commands, Command, CMD_ADD_BREAK_GROUP, CMD_ADD_GROUP_BEAMS, REJECTED};
use beam_core::event::EVENT_BREAK;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{BeamSpec, World, BEAM_BROKEN, NO_GROUP};

const OMEGA: Real = 60.0;
const C: Real = 1.0 / (OMEGA * OMEGA);
/// Downward pull on each part node: a 0.0556 strain on each of three hanging beams, past the weak
/// beams' 0.02 break, and 0.167 on the strong one alone, under its break of 10.
const PULL: Real = 200.0;

fn cmd(kind: u32, a: u32, b: u32, f: &[Real]) -> Command {
    let mut ff = [0.0; 6];
    ff[..f.len()].copy_from_slice(f);
    Command { kind, a, b, reserved: 0, f: ff }
}

/// Pinned nodes 0, 1, 2 at y = 0; part nodes 3, 4, 5 one metre below, 1 kg each, tied by three
/// strong beams (0, 1, 2). Hanging beams 3 (weak), 4 (strong), 5 (weak).
fn scene() -> World {
    let mut w = World::new();
    for x in [-1.0, 0.0, 1.0] {
        w.add_node(Vec3::new(x, 0.0, 0.0), 0.0, 0.1);
    }
    for x in [-1.0, 0.0, 1.0] {
        w.add_node(Vec3::new(x, -1.0, 0.0), 1.0, 0.1);
    }
    let strong = |rest: Real| BeamSpec { rest, compliance: C * 0.01, damping: 2.0 * OMEGA, yield_strain: 1e9, break_strain: 10.0 };
    w.add_beam(3, 4, strong(1.0));
    w.add_beam(4, 5, strong(1.0));
    w.add_beam(3, 5, strong(2.0));
    let hang = |break_strain: Real| BeamSpec { rest: 1.0, compliance: C, damping: 2.0 * OMEGA, yield_strain: 1e9, break_strain };
    w.add_beam(0, 3, hang(0.02));
    w.add_beam(1, 4, hang(10.0));
    w.add_beam(2, 5, hang(0.02));
    w
}

fn group(w: &mut World, share: Real, beams: &[Real]) -> Vec<u32> {
    let mut r = Vec::new();
    let cmds = [cmd(CMD_ADD_BREAK_GROUP, 0, 0, &[share]), cmd(CMD_ADD_GROUP_BEAMS, w.group_share.len() as u32, beams.len() as u32, beams)];
    apply_commands(w, &cmds, &mut r);
    r
}

/// Runs 120 steps under the pull; returns every break event as (step, beam).
fn run(w: &mut World) -> Vec<(u64, u32)> {
    let mut out = Vec::new();
    for _ in 0..120 {
        for i in 3..6 {
            w.add_force(i, Vec3::new(0.0, -PULL, 0.0));
        }
        step(w);
        out.extend(w.events.iter().filter(|e| e.kind == EVENT_BREAK).map(|e| (e.step, e.index)));
    }
    out
}

fn broken(w: &World, k: usize) -> bool {
    w.beam_flags[k] & BEAM_BROKEN != 0
}

#[test]
fn without_a_group_the_part_is_left_on_a_strand() {
    let mut w = scene();
    let breaks = run(&mut w);
    assert_eq!(breaks.iter().map(|b| b.1).collect::<Vec<_>>(), vec![3, 5]);
    assert!(!broken(&w, 4), "the strong beam holds the part");
    assert!(w.pos[4].y > -1.5, "the part hangs, it does not fall: y {}", w.pos[4].y);
}

#[test]
fn a_group_at_a_half_lets_the_part_go_in_the_step_its_share_breaks() {
    let mut w = scene();
    assert_eq!(group(&mut w, 0.5, &[3.0, 4.0, 5.0]), vec![0, 1]);
    let breaks = run(&mut w);
    assert_eq!(breaks.len(), 3, "{breaks:?}");
    // The weak two break under load (island order), then the group breaks the strong one.
    assert_eq!(breaks.iter().map(|b| b.1).collect::<Vec<_>>(), vec![3, 5, 4]);
    assert!(breaks.iter().all(|b| b.0 == breaks[0].0), "one step: {breaks:?}");
    assert!(w.pos[4].y < -3.0, "the part falls: y {}", w.pos[4].y);
}

/// Four pinned corners (0 to 3) and a square part of 1 kg nodes (4 to 7) one metre below, braced
/// by beams 0 to 5 (four sides, two diagonals). Hanging beams 6 (weak) and 7, 8, 9 (strong), one
/// per corner.
fn square() -> World {
    let mut w = World::new();
    let corners: [(Real, Real); 4] = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)];
    for (x, z) in corners {
        w.add_node(Vec3::new(x, 0.0, z), 0.0, 0.1);
    }
    for (x, z) in corners {
        w.add_node(Vec3::new(x, -1.0, z), 1.0, 0.1);
    }
    let strong = |rest: Real| BeamSpec { rest, compliance: C * 0.01, damping: 2.0 * OMEGA, yield_strain: 1e9, break_strain: 10.0 };
    for (a, b) in [(4, 5), (5, 6), (6, 7), (7, 4)] {
        w.add_beam(a, b, strong(2.0));
    }
    w.add_beam(4, 6, strong(Real::sqrt(8.0)));
    w.add_beam(5, 7, strong(Real::sqrt(8.0)));
    let hang = |break_strain: Real| BeamSpec { rest: 1.0, compliance: C, damping: 2.0 * OMEGA, yield_strain: 1e9, break_strain };
    w.add_beam(0, 4, hang(0.02));
    for i in 1..4 {
        w.add_beam(i, i + 4, hang(10.0));
    }
    w
}

#[test]
fn one_break_of_four_is_under_a_half_and_leaves_three_corners_so_nothing_lets_go() {
    let mut w = square();
    group(&mut w, 0.5, &[6.0, 7.0, 8.0, 9.0]);
    let mut breaks = Vec::new();
    for _ in 0..120 {
        for i in 4..8 {
            w.add_force(i, Vec3::new(0.0, -PULL, 0.0));
        }
        step(&mut w);
        breaks.extend(w.events.iter().filter(|e| e.kind == EVENT_BREAK).map(|e| e.index));
    }
    assert_eq!(breaks, vec![6]);
    assert!((7..10).all(|k| !broken(&w, k)));
}

#[test]
fn what_is_left_on_two_nodes_is_a_hinge_and_lets_go_whatever_the_share() {
    // Only beam 3 is weak; with it gone, beams 4 and 5 hold the part on nodes 4 and 5: a hinge.
    let mut w = scene();
    w.break_strain[5] = 10.0;
    group(&mut w, 1.0, &[3.0, 4.0, 5.0]);
    let breaks = run(&mut w);
    assert_eq!(breaks.iter().map(|b| b.1).collect::<Vec<_>>(), vec![3, 4, 5]);
    assert!(breaks.iter().all(|b| b.0 == breaks[0].0), "one step: {breaks:?}");
    assert!(w.pos[4].y < -3.0, "the part falls: y {}", w.pos[4].y);
}

#[test]
fn bad_records_are_rejected_and_change_nothing() {
    let mut w = scene();
    let mut r = Vec::new();
    for share in [0.0, -0.5, 1.5, Real::NAN, Real::INFINITY] {
        apply_commands(&mut w, &[cmd(CMD_ADD_BREAK_GROUP, 0, 0, &[share])], &mut r);
        assert_eq!(r, vec![REJECTED], "share {share}");
    }
    assert!(w.group_share.is_empty());
    apply_commands(&mut w, &[cmd(CMD_ADD_BREAK_GROUP, 0, 0, &[0.5])], &mut r);
    assert_eq!(r, vec![0]);
    let bad: [(u32, u32, &[Real]); 8] = [
        (1, 1, &[3.0]),             // no such group
        (0, 0, &[]),                // none
        (0, 7, &[3.0; 6]),          // more than six
        (0, 1, &[3.5]),             // not whole
        (0, 1, &[6.0]),             // past the end
        (0, 2, &[3.0, 3.0]),        // twice
        (0, 2, &[4.0, -1.0]),       // negative, after a good one
        (0, 2, &[4.0, Real::NAN]),  // not finite
    ];
    for (g, n, f) in bad {
        apply_commands(&mut w, &[cmd(CMD_ADD_GROUP_BEAMS, g, n, f)], &mut r);
        assert_eq!(r, vec![REJECTED], "group {g}, {n} beams {f:?}");
    }
    assert!(w.beam_group.iter().all(|&g| g == NO_GROUP) && w.group_beams[0].is_empty());
    // A broken beam, and a beam already in a group.
    w.beam_flags[3] |= BEAM_BROKEN;
    apply_commands(&mut w, &[cmd(CMD_ADD_GROUP_BEAMS, 0, 1, &[3.0])], &mut r);
    assert_eq!(r, vec![REJECTED]);
    apply_commands(&mut w, &[cmd(CMD_ADD_GROUP_BEAMS, 0, 2, &[5.0, 4.0]), cmd(CMD_ADD_GROUP_BEAMS, 0, 1, &[4.0])], &mut r);
    assert_eq!(r, vec![1, REJECTED]);
    assert_eq!(w.group_beams[0], vec![4, 5], "members kept ascending");
}

#[test]
fn a_deleted_member_leaves_the_group_and_its_reused_slot_is_not_in_it() {
    let mut w = scene();
    group(&mut w, 0.5, &[3.0, 4.0, 5.0]);
    w.delete_beam(4);
    assert_eq!(w.beam_group[4], NO_GROUP);
    let k = w.add_beam(1, 4, BeamSpec { rest: 1.0, compliance: C, damping: 2.0 * OMEGA, yield_strain: 1e9, break_strain: 10.0 }).index;
    assert_eq!(k, 4, "the slot is reused");
    assert_eq!(w.beam_group[4], NO_GROUP);
    // Two live members, both weak: they break, and the new strong beam is left alone.
    let breaks = run(&mut w);
    assert_eq!(breaks.iter().map(|b| b.1).collect::<Vec<_>>(), vec![3, 5]);
    assert!(!broken(&w, 4));
}

#[test]
fn groups_join_the_hash_only_once_one_exists_and_runs_repeat() {
    let plain = state_hash(&scene());
    let mut w = scene();
    apply_commands(&mut w, &[], &mut Vec::new());
    assert_eq!(state_hash(&w), plain, "no group, no hash section");
    group(&mut w, 0.5, &[3.0, 4.0, 5.0]);
    let grouped = state_hash(&w);
    assert_ne!(grouped, plain);
    let mut other = scene();
    group(&mut other, 0.75, &[3.0, 4.0, 5.0]);
    assert_ne!(state_hash(&other), grouped, "the share is hashed");
    let mut a = scene();
    let mut b = scene();
    group(&mut a, 0.5, &[3.0, 4.0, 5.0]);
    group(&mut b, 0.5, &[3.0, 4.0, 5.0]);
    assert_eq!(run(&mut a), run(&mut b));
    assert_eq!(state_hash(&a), state_hash(&b));
}
