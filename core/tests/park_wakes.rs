//! Plan 038, phase 38.1: a resting piece stays parked unless something reaches it.
//!
//! Expected values come from the rule. Pieces park on soft ground, and wake when the ground right
//! beside one of their nodes is pressed down and not when it is pressed anywhere else. Moving the
//! deform grid wakes what stands where the grid's window comes or goes. A command that names one
//! craft wakes that craft alone, and building something wakes nothing it does not touch.

#[path = "support/parts.rs"]
#[allow(dead_code)]
mod parts;

use beam_core::command::*;
use beam_core::event::EVENT_UNPARK;
use beam_core::park::WAKE_GROUND;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use parts::{apply, cmd, collide_flags, rock};

const RADIUS: Real = 0.05;
const PARK: (u32, u32) = (CMD_SET_SLEEPING, 2);

/// A 0.8 m cube of eight 20 kg nodes at the corners, every pair joined, its feet at height `y`.
/// Returns its first node and first beam.
fn cube(w: &mut World, x: Real, y: Real) -> (u32, u32) {
    let mut adds = Vec::new();
    let mut ps = Vec::new();
    for k in 0..8 {
        let pick = |bit: u32| if k & bit != 0 { 0.4 } else { -0.4 };
        let p = Vec3::new(x + pick(1), y + RADIUS + if k & 2 != 0 { 0.8 } else { 0.0 }, pick(4));
        adds.push(cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, 0.05, RADIUS]));
        ps.push(p);
    }
    let ns = apply(w, &adds);
    let mut beams = Vec::new();
    for i in 0..8 {
        for j in i + 1..8 {
            beams.push(cmd(CMD_ADD_BEAM, ns[i], ns[j], &[(ps[j] - ps[i]).length(), 1e-7, 0.002, 1.0, 2.0]));
        }
    }
    let ks = apply(w, &beams);
    let mut flags = Vec::new();
    for &i in &ns {
        flags.extend(collide_flags(false, i, 1));
    }
    for &k in &ks {
        flags.extend(collide_flags(true, k, 1));
    }
    apply(w, &flags);
    (ns[0], ks[0])
}

/// Flat rock, or sand all over with the 32 m deform grid from (-16, -16).
fn ground(sand: bool) -> World {
    let mut w = World::new();
    if sand {
        apply(
            &mut w,
            &[
                cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, 0.8]),
                cmd(CMD_SET_SURFACE, 1, 0, &[5.0e6, 2.0e4, 0.55, 50.0e3, 0.5]),
                cmd(CMD_SURFACE_CELLS, 0, 1, &[1.0]),
                cmd(CMD_SET_DEFORM_GRID, 0, 0, &[-16.0, -16.0]),
            ],
        );
    } else {
        apply(&mut w, &rock());
    }
    apply(&mut w, &[cmd(PARK.0, PARK.1, 0, &[]), cmd(CMD_SET_CONTACT, 0, 0, &[0.5, 2.0])]);
    w
}

fn settle(w: &mut World) -> u32 {
    for s in 1..=1800 {
        step(w);
        if (0..w.node_count()).all(|i| !w.node_alive(i) || w.node_parked(i)) {
            return s;
        }
    }
    let awake: Vec<_> = (0..w.node_count()).filter(|&i| w.node_alive(i) && !w.node_parked(i)).map(|i| (i, w.park.still[i as usize], w.pos[i as usize])).collect();
    panic!("never parked: {awake:?}");
}

/// The first nodes of the parked pieces that woke over `steps` steps, with the reasons.
fn woken(w: &mut World, steps: usize) -> Vec<(u32, Real)> {
    let mut out = Vec::new();
    for _ in 0..steps {
        step(w);
        out.extend(w.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| (e.index, e.value)));
    }
    out
}

#[test]
fn pieces_park_on_soft_ground_and_wake_when_it_is_pressed_beside_them() {
    let mut w = ground(true);
    let cubes: Vec<u32> = [-6.0, 0.0, 6.0, 40.0].iter().map(|&x| cube(&mut w, x, 0.0).0).collect();
    let took = settle(&mut w);
    assert!(took < 600, "settled only after {took} steps");
    assert!(w.pos[cubes[1] as usize].y < RADIUS, "the sand did not give");
    let quiet = state_hash(&w);
    assert!(woken(&mut w, 60).is_empty(), "something woke by itself");
    assert_ne!(quiet, state_hash(&w), "the step count is hashed");
    // A 200 kg ball lands 0.15 m from a foot of the middle cube, and one far from every cube.
    apply(&mut w, &[cmd(CMD_ADD_NODE, 0, 0, &[0.55, 0.1, 0.4, 0.005, RADIUS]), cmd(CMD_ADD_NODE, 0, 0, &[-10.0, 0.1, 5.0, 0.005, RADIUS])]);
    let woke = woken(&mut w, 120);
    assert!(!woke.is_empty(), "the sand sank beside the middle cube and it slept on");
    assert!(woke.iter().all(|&e| e == (cubes[1], WAKE_GROUND as Real)), "{woke:?}");
    // The balls slide about in the pits they made; the cubes rest again.
    woken(&mut w, 600);
    assert!(cubes.iter().all(|&c| (c..c + 8).all(|i| w.node_parked(i))), "a cube never rested again");
}

#[test]
fn a_save_between_the_press_and_the_wake_runs_on_the_same() {
    let mut w = ground(true);
    let c = cube(&mut w, 0.0, 0.0).0;
    settle(&mut w);
    apply(&mut w, &[cmd(CMD_ADD_NODE, 0, 0, &[0.55, 0.06, 0.4, 0.005, RADIUS])]);
    for _ in 0..200 {
        step(&mut w);
        if !w.park.pending.is_empty() {
            assert!(w.node_parked(c));
            let mut twin = World::load(&w.save()).expect("the save loads");
            for _ in 0..120 {
                step(&mut w);
                step(&mut twin);
                assert_eq!(state_hash(&w), state_hash(&twin));
            }
            return;
        }
    }
    panic!("the press never asked for a wake");
}

#[test]
fn moving_the_grid_wakes_only_what_its_window_comes_to_or_leaves() {
    let mut w = ground(true);
    // The window runs from -16 to 15.75 m, and 2 m farther east after the move.
    let cubes: Vec<u32> = [-15.0, 0.0, 17.0, 40.0].iter().map(|&x| cube(&mut w, x, 0.0).0).collect();
    settle(&mut w);
    apply(&mut w, &[cmd(CMD_MOVE_DEFORM_GRID, 0, 0, &[8.0, 0.0])]);
    let woke: Vec<u32> = woken(&mut w, 1).iter().map(|e| e.0).collect();
    assert_eq!(woke, [cubes[0], cubes[2]]);
    settle(&mut w);
}

#[test]
fn a_command_wakes_the_craft_it_names_and_no_other() {
    let mut w = ground(false);
    let (a, _) = cube(&mut w, -4.0, 0.0);
    let (b, beam) = cube(&mut w, 0.0, 0.0);
    let (c, _) = cube(&mut w, 4.0, 0.0);
    // A plate on the middle cube, facing up, folded.
    let e = apply(&mut w, &[cmd(CMD_ADD_AERO_ELEMENT, 3, 0, &[0.5, 0.0, 0.0])])[0];
    apply(&mut w, &[cmd(CMD_ADD_AERO_NODE, e, b + 2, &[1.0]), cmd(CMD_SET_AERO_FRAME, e, b + 2, &[(b + 3) as Real, (b + 2) as Real, (b + 6) as Real])]);
    settle(&mut w);
    for (what, command) in [
        ("a wing command", cmd(CMD_SET_AERO_DEFLECTION, e, 0, &[0.5])),
        ("a joined beam", cmd(CMD_ADD_BEAM, b, b + 7, &[1.386, 1e-7, 0.002, 1.0, 2.0])),
        ("a broken beam", cmd(CMD_BREAK_BEAM, beam, 0, &[])),
        ("a deleted beam", cmd(CMD_DELETE_BEAM, beam + 1, 0, &[])),
    ] {
        apply(&mut w, &[command]);
        let woke: Vec<u32> = woken(&mut w, 1).iter().map(|e| e.0).collect();
        assert_eq!(woke, [b], "{what}");
        settle(&mut w);
    }
    // A new cube is built off to the side and one on top of the last: only what is landed on wakes.
    cube(&mut w, 8.0, 0.0);
    assert!(woken(&mut w, 120).is_empty(), "building beside them woke something");
    cube(&mut w, 4.0, 1.1);
    let woke: Vec<u32> = woken(&mut w, 120).iter().map(|e| e.0).collect();
    assert!(!woke.is_empty() && woke.iter().all(|&i| i == c), "{woke:?}, not {c}");
    settle(&mut w);
    assert!(w.node_parked(a));
}

/// Rock in 4 m cells, 9 points by 9 from (-16, -16), all at height 0.
fn cells() -> World {
    let mut w = World::new();
    apply(&mut w, &[cmd(CMD_SET_TERRAIN, 9, 9, &[-16.0, -16.0, 4.0, 0.8]), cmd(PARK.0, PARK.1, 0, &[]), cmd(CMD_SET_CONTACT, 0, 0, &[0.5, 2.0])]);
    w
}

/// Sets the height at point (`i`, `j`) of [`cells`].
fn height(i: u32, j: u32, y: Real) -> beam_core::command::Command {
    cmd(CMD_TERRAIN_HEIGHTS, i + 9 * j, 1, &[y])
}

#[test]
fn a_changed_height_wakes_only_what_stands_over_it() {
    let mut w = cells();
    // In the cells from x = -12, 0 and 8 m, and 24 m past the last point, where the edge goes on.
    let c: Vec<u32> = [-10.0, 2.0, 10.0, 40.0].iter().map(|&x| cube(&mut w, x, 0.0).0).collect();
    settle(&mut w);
    let woke = |w: &mut World, set: &[beam_core::command::Command]| {
        apply(w, set);
        let woke = woken(w, 1);
        assert!(woke.iter().all(|e| e.1 == WAKE_GROUND as Real), "{woke:?}");
        settle(w);
        woke.iter().map(|e| e.0).collect::<Vec<_>>()
    };
    assert!(woke(&mut w, &[height(4, 4, 0.0), height(5, 4, 0.0)]).is_empty(), "the same heights again");
    assert!(woke(&mut w, &[height(0, 0, 3.0), height(6, 8, -2.0)]).is_empty(), "points beside no cube");
    assert_eq!(woke(&mut w, &[height(4, 4, -0.5), height(5, 4, -0.5), height(4, 3, -0.5), height(5, 3, -0.5), height(4, 5, -0.5), height(5, 5, -0.5)]), [c[1]]);
    assert!((w.pos[c[1] as usize].y - RADIUS + 0.5).abs() < 0.02, "it did not come down with the ground: {}", w.pos[c[1] as usize].y);
    // A point under the first and one under the third, in one batch: nothing between them wakes.
    assert_eq!(woke(&mut w, &[height(1, 4, 0.1), height(7, 4, 0.1)]), [c[0], c[2]]);
    assert_eq!(woke(&mut w, &[height(8, 4, -0.2)]), [c[3]], "the last point holds up the ground past it");
}

#[test]
fn ground_changed_under_the_middle_of_a_long_beam_wakes_it() {
    let mut w = cells();
    // Ends in the cells from x = -12 and 8 m; only points under its middle change.
    let ps = [Vec3::new(-10.0, RADIUS, 1.0), Vec3::new(10.0, RADIUS, 1.0), Vec3::new(-10.0, RADIUS, 1.5)];
    let ns = apply(&mut w, &ps.map(|p| cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, 0.05, RADIUS])));
    let beams = [(0, 1), (0, 2), (1, 2)].map(|(i, j): (usize, usize)| cmd(CMD_ADD_BEAM, ns[i], ns[j], &[(ps[j] - ps[i]).length(), 1e-7, 0.002, 1.0, 2.0]));
    apply(&mut w, &beams);
    settle(&mut w);
    apply(&mut w, &[height(4, 4, 0.01)]);
    assert_eq!(woken(&mut w, 1), [(ns[0], WAKE_GROUND as Real)]);
}

#[test]
fn a_deleted_node_wakes_its_craft_and_what_leaned_on_it() {
    let mut w = ground(false);
    let (low, _) = cube(&mut w, 0.0, 0.0);
    let (top, _) = cube(&mut w, 0.05, 0.92);
    let (far, _) = cube(&mut w, 4.0, 0.0);
    settle(&mut w);
    // One corner: the pile wakes, and its cubes settle on what is left.
    apply(&mut w, &[cmd(CMD_DELETE_NODE, low, 0, &[])]);
    let woke: Vec<u32> = woken(&mut w, 1).iter().map(|e| e.0).collect();
    assert_eq!(woke, [low + 1, top]);
    settle(&mut w);
    // The rest of the lower cube, in one batch: the upper one must not stay hanging where it was.
    apply(&mut w, &(1..8).map(|k| cmd(CMD_DELETE_NODE, low + k, 0, &[])).collect::<Vec<_>>());
    let woke: Vec<u32> = woken(&mut w, 1).iter().map(|e| e.0).collect();
    assert_eq!(woke, [top]);
    settle(&mut w);
    let feet = (top..top + 8).map(|i| w.pos[i as usize].y).fold(Real::INFINITY, Real::min);
    assert!((feet - RADIUS).abs() < 0.01, "its lowest corner is at {feet} m");
    assert!(w.node_parked(far));
}

#[test]
fn a_save_between_the_change_and_the_wake_runs_on_the_same() {
    let mut w = cells();
    let (a, _) = cube(&mut w, 2.0, 0.0);
    let (b, _) = cube(&mut w, -10.0, 0.0);
    settle(&mut w);
    apply(&mut w, &[height(4, 4, -0.3), cmd(CMD_DELETE_NODE, b, 0, &[])]);
    assert!(w.node_parked(a) && w.node_parked(b + 1));
    let mut twin = World::load(&w.save()).expect("the save loads");
    for s in 0..240 {
        step(&mut w);
        step(&mut twin);
        assert_eq!(state_hash(&w), state_hash(&twin), "step {s}");
        assert!(s > 0 || !w.node_parked(a) && !w.node_parked(b + 1));
    }
}

#[test]
fn a_new_piece_in_an_old_slot_earns_its_own_rest() {
    let mut w = ground(false);
    let a = cube(&mut w, 0.0, 0.0).0;
    for _ in 0..50 {
        step(&mut w);
    }
    assert!(!w.node_parked(a) && w.park.still[a as usize] > 0, "still counting");
    for i in a..a + 8 {
        apply(&mut w, &[cmd(CMD_DELETE_NODE, i, 0, &[])]);
    }
    let b = cube(&mut w, 0.0, 0.0).0;
    assert_eq!(a, b, "the slot is used again");
    assert!((b..b + 8).all(|i| w.park.still[i as usize] == 0));
}

/// A cube on rock carried sideways by `mm` millimetres a step: the step it parked on, within 600.
fn carried(mm: Real, mut also: impl FnMut(&mut World, u32)) -> Option<usize> {
    let mut w = ground(false);
    let (a, _) = cube(&mut w, 0.0, 0.0);
    also(&mut w, a);
    for s in 1..=600 {
        for p in &mut w.pos {
            p.x += mm * 1e-3;
        }
        step(&mut w);
        if w.node_parked(a) {
            return Some(s);
        }
    }
    None
}

#[test]
fn a_piece_creeping_slowly_rests_after_five_seconds_and_a_faster_one_never() {
    let none = |_: &mut World, _: u32| {};
    // 10 mm/s: past the plain rule's 1 mm/s, under the slow rest's 20.
    let at = carried(1.0 / 6.0, none).expect("never rested");
    assert!((300..=420).contains(&at), "rested at step {at}");
    // 36 mm/s.
    assert_eq!(carried(0.6, none), None);
}

#[test]
fn a_piece_driven_somewhere_never_rests_slowly() {
    // A flap hinged on the cube's edge, held by its limits, its motor on and turning nothing: the
    // creep may be what the motor is for.
    let flap = |w: &mut World, a: u32, speed: Real| {
        let ps: Vec<Vec3> = (0..3).map(|k| w.pos[(a + k) as usize]).collect();
        let b = apply(w, &ps.iter().map(|p| cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, 0.05, RADIUS])).collect::<Vec<_>>());
        let beam = |i: usize, j: usize| cmd(CMD_ADD_BEAM, b[i], b[j], &[(ps[j] - ps[i]).length(), 1e-7, 0.002, 1.0, 2.0]);
        apply(w, &[beam(0, 1), beam(0, 2), beam(1, 2)]);
        let j = apply(w, &[cmd(CMD_ADD_JOINT, a, b[0], &[(a + 1) as Real, b[1] as Real, (a + 2) as Real, b[2] as Real, 0.0, 0.0])]);
        apply(w, &[cmd(CMD_SET_JOINT_TARGET, j[0], 2, &[speed, 0.0, 1.0])]);
    };
    assert!(carried(1.0 / 6.0, |w, a| flap(w, a, 0.0)).is_some(), "a braked piece rests");
    assert_eq!(carried(1.0 / 6.0, |w, a| flap(w, a, 1.0)), None, "a driven one does not");
}

#[test]
fn a_resting_pile_keeps_its_contacts_without_searching_again() {
    // Two cubes one on the other, twice, and a ball rolling into the first pile. One world forgets
    // what it kept before every step; both must list the same pairs and move the same.
    let make = || {
        let mut w = ground(false);
        for x in [0.0, 6.0] {
            cube(&mut w, x, 0.0);
            cube(&mut w, x + 0.1, 0.92);
        }
        w
    };
    let (mut kept, mut full) = (make(), make());
    let (mut rested, mut searched) = (false, false);
    for s in 0..900 {
        if s == 500 {
            for w in [&mut kept, &mut full] {
                let ball = apply(w, &[cmd(CMD_ADD_NODE, 0, 0, &[-1.5, 0.1, 0.05, 0.01, 0.1])])[0];
                apply(w, &collide_flags(false, ball, 1));
                apply(w, &[cmd(CMD_ADD_FORCE, ball, 0, &[100.0 * 60.0 * 8.0, 0.0, 0.0])]);
            }
        }
        full.forget_search();
        step(&mut kept);
        step(&mut full);
        assert_eq!(kept.craft_pairs(), full.craft_pairs(), "step {s}");
        assert_eq!(state_hash(&kept), state_hash(&full), "step {s}");
        let parked = (0..kept.node_count()).all(|i| kept.node_parked(i));
        if parked && s > 0 && kept.craft_search_stats().candidates == 0 && !kept.craft_pairs().is_empty() {
            rested = true;
        }
        searched |= rested && kept.craft_search_stats().candidates > 0;
    }
    assert!(rested, "a pile at rest was still searched");
    assert!(searched, "the ball reached nothing");
}

/// The same for the parts of one craft, with every part colliding: two cubes one on the other, tied
/// by a beam, twice. A ball hits the first; the second is never searched against itself again.
#[test]
fn a_resting_craft_keeps_its_own_contacts_without_searching_again() {
    let make = || {
        let mut w = ground(false);
        for (k, x) in [0.0, 6.0].into_iter().enumerate() {
            let (low, _) = cube(&mut w, x, 0.0);
            let (top, _) = cube(&mut w, x + 0.1, 0.92);
            let far = (w.pos[top as usize] - w.pos[low as usize]).length();
            let part = 2.0 * k as Real;
            apply(&mut w, &[
                cmd(CMD_ADD_BEAM, low, top, &[far, 1e-4, 0.002, 1.0, 2.0]),
                cmd(CMD_SET_PART, low, 8, &[part]),
                cmd(CMD_SET_PART, top, 8, &[part + 1.0]),
            ]);
        }
        apply(&mut w, &[cmd(CMD_SET_SELF_COLLIDE, 2, 0, &[])]);
        w
    };
    let (mut kept, mut full) = (make(), make());
    let (mut rested, mut hit) = (0, false);
    for s in 0..1500 {
        if s == 700 {
            for w in [&mut kept, &mut full] {
                let ball = apply(w, &[cmd(CMD_ADD_NODE, 0, 0, &[-1.5, 0.1, 0.05, 0.01, 0.1])])[0];
                apply(w, &collide_flags(false, ball, 1));
                apply(w, &[cmd(CMD_ADD_FORCE, ball, 0, &[100.0 * 60.0 * 8.0, 0.0, 0.0])]);
            }
        }
        full.forget_search();
        step(&mut kept);
        step(&mut full);
        assert_eq!(kept.craft_pairs(), full.craft_pairs(), "step {s}");
        assert_eq!(state_hash(&kept), state_hash(&full), "step {s}");
        let (few, all) = (kept.craft_search_stats(), full.craft_search_stats());
        assert_eq!(few.self_pairs, all.self_pairs);
        rested += (all.self_pairs > 0 && few.kept < all.kept) as u32;
        hit |= rested > 0 && kept.node_parked(16) && !kept.node_parked(0);
    }
    assert!(rested > 60, "a craft at rest was still searched against itself");
    assert!(hit, "the ball never woke the first craft alone");
}

/// A blast wakes the pieces it would shift and no others. The rule says a resting piece it leaves
/// asleep would have slid under a millimetre: the same field with no parking says how far each went.
/// A light part on a heavy piece takes its push however far off, so it cannot hide behind the mass.
#[test]
fn a_blast_wakes_only_the_pieces_it_would_shift() {
    let far = 46.0;
    let field = |park: bool, blast: bool| {
        let mut w = ground(false);
        let mut cubes: Vec<u32> = (0..20).map(|k| cube(&mut w, 4.0 + 2.0 * k as Real, 0.0).0).collect();
        // The last cube, past them all, carries a 100 g mast.
        let last = cube(&mut w, far, 0.0).0;
        let mast = apply(&mut w, &[cmd(CMD_ADD_NODE, 0, 0, &[far, 1.2, 0.0, 10.0, RADIUS])])[0];
        let beams: Vec<_> = (0..8)
            .filter(|k| k & 2 != 0)
            .map(|k| cmd(CMD_ADD_BEAM, last + k, mast, &[(w.pos[mast as usize] - w.pos[(last + k) as usize]).length(), 1e-7, 0.002, 1.0, 2.0]))
            .collect();
        apply(&mut w, &beams);
        cubes.push(last);
        settle(&mut w);
        if !park {
            apply(&mut w, &[cmd(CMD_SET_SLEEPING, 0, 0, &[])]);
        }
        let from = w.pos.clone();
        if blast {
            w.blast(Vec3::new(0.0, 0.3, 0.0), 50.0, 60.0, u32::MAX).expect("the blast is taken");
        }
        let mut woke = woken(&mut w, 60);
        woke.retain(|e| cubes.contains(&e.0));
        let went: Vec<Real> = cubes.iter().map(|&c| w.pos[c as usize].x - from[c as usize].x).collect();
        (cubes, woke, went)
    };
    let (cubes, woke, went) = field(true, true);
    let (still, blown) = (field(false, false).2, field(false, true).2);
    let slept: Vec<usize> = (0..20).filter(|&k| woke.iter().all(|e| e.0 != cubes[k])).collect();
    println!("asleep from {:?} m; blown {:?} mm", slept.first().map(|&k| 4 + 2 * k), (0..20).map(|k| ((blown[k] - still[k]) * 1e4).round() / 10.0).collect::<Vec<_>>());
    assert!((3..18).contains(&slept.len()), "{slept:?} slept on");
    assert!(slept.windows(2).all(|p| p[1] == p[0] + 1) && slept.last() == Some(&19), "the near ones wake, the far ones do not: {slept:?}");
    for &k in &slept {
        assert_eq!(went[k], 0.0, "a parked cube moved");
        let slid = blown[k] - still[k];
        assert!(slid.abs() < 0.001, "the cube at {} m slept through a push of {slid} m", 4 + 2 * k);
    }
    assert!(woke.iter().any(|&e| e == (cubes[20], beam_core::blast::WAKE_BLAST as Real)), "the mast took no push: {woke:?}");
}

/// The loose pieces' settings (plan 038, phase 38.6): still steps, and the slide a blast must beat.
fn loose(settle: Real, nudge: Real) -> beam_core::command::Command {
    cmd(CMD_SET_SLEEPING, 2, 0, &[settle, nudge])
}

/// A loose cube parks once it has lain still for the steps it was given; one with an engine is a
/// craft and waits the usual second. Both land alike, so the difference is the wait alone.
#[test]
fn only_a_loose_piece_settles_sooner() {
    let parks_at = |steps: Real, engine: bool| {
        let mut w = ground(false);
        apply(&mut w, &[loose(steps, 0.0)]);
        let first = cube(&mut w, 0.0, 0.02).0;
        if engine {
            apply(&mut w, &[cmd(CMD_ADD_THRUSTER, first, first + 2, &[10.0])]);
        }
        settle(&mut w)
    };
    let usual = parks_at(0.0, false);
    assert_eq!(parks_at(15.0, false) + 45, usual, "15 still steps, not 60");
    assert_eq!(parks_at(15.0, true), parks_at(0.0, true), "a craft keeps the usual wait");
}

/// With a 5 mm nudge a blast leaves more cubes asleep, none of which it would have slid that far,
/// and each cube takes all of its push or none: one that woke goes where it goes with no setting.
#[test]
fn a_blast_leaves_a_barely_nudged_piece_asleep() {
    let run = |nudge: Real, awake: bool| {
        let mut w = ground(false);
        apply(&mut w, &[loose(0.0, nudge)]);
        let cubes: Vec<u32> = (0..20).map(|k| cube(&mut w, 4.0 + 2.0 * k as Real, 0.0).0).collect();
        settle(&mut w);
        if awake {
            apply(&mut w, &[cmd(CMD_SET_SLEEPING, 0, 0, &[])]);
        }
        let from = w.pos.clone();
        w.blast(Vec3::new(0.0, 0.3, 0.0), 50.0, 60.0, u32::MAX).expect("the blast is taken");
        let woke = woken(&mut w, 60);
        cubes.iter().map(|&c| (woke.iter().any(|e| e.0 == c), w.pos[c as usize].x - from[c as usize].x)).collect::<Vec<_>>()
    };
    let (usual, set, live) = (run(0.0, false), run(0.005, false), run(0.0, true));
    let asleep = |r: &[(bool, Real)]| r.iter().filter(|x| !x.0).count();
    println!("asleep {} then {}; blown {:?} mm", asleep(&usual), asleep(&set), live.iter().map(|x| (x.1 * 1e4).round() / 10.0).collect::<Vec<_>>());
    assert!(asleep(&set) > asleep(&usual) + 2 && set[0].0, "the setting left {} asleep, {} without it", asleep(&set), asleep(&usual));
    for k in 0..20 {
        if set[k].0 {
            assert_eq!(set[k].1, usual[k].1, "cube {k} woke and took another push");
        } else {
            assert_eq!(set[k].1, 0.0, "a parked cube moved");
            assert!(live[k].1.abs() < 0.005, "cube {k} slept through a slide of {} m", live[k].1);
        }
    }
}

/// The settings are state: a save taken as the blast passes carries them, and the loaded world goes
/// on bit for bit. Out of range, or without parking, they are refused and change nothing.
#[test]
fn the_loose_settings_are_saved_and_checked() {
    let mut w = ground(false);
    apply(&mut w, &[loose(15.0, 0.02)]);
    for k in 0..12 {
        cube(&mut w, 4.0 + 3.0 * k as Real, 0.0);
    }
    settle(&mut w);
    w.blast(Vec3::new(0.0, 0.3, 0.0), 50.0, 60.0, u32::MAX).expect("the blast is taken");
    step(&mut w);
    let mut back = World::load(&w.save()).expect("it loads");
    assert_eq!(state_hash(&back), state_hash(&w));
    for s in 0..200 {
        step(&mut w);
        step(&mut back);
        assert_eq!(state_hash(&back), state_hash(&w), "{s} steps after the load");
    }
    let before = state_hash(&w);
    let mut res = Vec::new();
    let bad = [loose(5.0, 0.0), loose(61.0, 0.0), loose(15.5, 0.0), loose(Real::NAN, 0.0), loose(0.0, -0.01), loose(0.0, 0.2), loose(0.0, Real::NAN), cmd(CMD_SET_SLEEPING, 1, 0, &[15.0])];
    beam_core::command::apply_commands(&mut w, &bad, &mut res);
    assert!(res.iter().all(|&r| r == u32::MAX), "{res:?}");
    assert_eq!(state_hash(&w), before);
}
