//! Plan 038, phase 38.10: a loose piece kept whole until something could hurt it.
//!
//! The expected result is always the same scene with the setting off: a push that bends nothing
//! there must leave the kept piece one body, and a hit that bends or breaks beams there must bend or
//! break them here too, whatever does the hitting (the ground, another craft, a rigid solid, a
//! blast). Then the usual contract: it rests again, and threads, saves and the switch change nothing.

#[path = "support/parts.rs"]
#[allow(dead_code)]
mod parts;

use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use parts::{apply, cmd, collide_flags, rock};

const RADIUS: Real = 0.05;
const NONE: u32 = u32::MAX;

fn park(w: &mut World, whole: bool) {
    apply(w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[15.0, 0.04, whole as u32 as Real])]);
}

fn ground(whole: bool) -> World {
    let mut w = World::new();
    apply(&mut w, &rock());
    apply(&mut w, &[cmd(CMD_SET_CONTACT, 0, 0, &[0.5, 2.0])]);
    park(&mut w, whole);
    w
}

/// A 0.8 m crate of eight 20 kg corners, every pair joined, in a segment of its own, its feet at
/// height `y`. Returns its nodes.
fn crate_at(w: &mut World, x: Real, y: Real) -> Vec<u32> {
    crate_of(w, x, y, 0.002)
}

/// The same with beams that yield at `strain`, each taking a blast over 0.1 m of width.
fn crate_of(w: &mut World, x: Real, y: Real, strain: Real) -> Vec<u32> {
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
            beams.push(cmd(CMD_ADD_BEAM, ns[i], ns[j], &[(ps[j] - ps[i]).length(), 1e-7, strain, 2.0 * strain, 2.0]));
        }
    }
    let ks = apply(w, &beams);
    let s = apply(w, &[cmd(CMD_ADD_SEGMENT, NONE, 0, &[0.0, 0.0])])[0];
    let mut rest: Vec<_> = ns.iter().map(|&n| cmd(CMD_SET_NODE_SEGMENT, n, s, &[])).collect();
    for &i in &ns {
        rest.extend(collide_flags(false, i, 1));
    }
    for &k in &ks {
        rest.push(cmd(CMD_SET_BEAM_BLAST_WIDTH, k, 0, &[0.1]));
        rest.extend(collide_flags(true, k, 1));
    }
    apply(w, &rest);
    ns
}

fn all_parked(w: &World) -> bool {
    (0..w.node_count()).all(|i| !w.node_alive(i) || w.node_parked(i))
}

fn settle(w: &mut World) -> u32 {
    for s in 1..=900 {
        step(w);
        if all_parked(w) {
            // One more: a piece that parked before it slept falls asleep where it is.
            step(w);
            return s;
        }
    }
    panic!("never parked");
}

fn kept(w: &World) -> usize {
    w.whole.kept.iter().filter(|&&k| k != 0).count()
}

/// How many beams a scene bent or broke: a changed rest length or the broken flag.
fn hurt(w: &World, rest: &[Real]) -> usize {
    (0..rest.len()).filter(|&k| w.beam_flags[k] & beam_core::world::BEAM_BROKEN != 0 || w.rest[k] != rest[k]).count()
}

/// Pushes every node of a craft so that it leaves at `v`, in one step.
fn throw(w: &mut World, ns: &[u32], v: Vec3) {
    let f = v * (60.0 * 20.0);
    apply(w, &ns.iter().map(|&n| cmd(CMD_ADD_FORCE, n, 0, &[f.x, f.y, f.z])).collect::<Vec<_>>());
}

/// What one hit did: beams hurt, and whether the first crate was ever kept whole.
fn run(whole: bool, strain: Real, hit: impl Fn(&mut World, &[u32])) -> (usize, bool) {
    let mut w = ground(whole);
    let ns = crate_of(&mut w, 0.0, 0.0, strain);
    settle(&mut w);
    let rest = w.rest.clone();
    hit(&mut w, &ns);
    let mut was = false;
    for _ in 0..180 {
        step(&mut w);
        was |= w.whole.kept.first() == Some(&1);
    }
    (hurt(&w, &rest), was)
}

/// Runs a hit at each strength with the setting off and on. Every strength that hurts the live
/// crate must hurt the kept one, at about as many beams; the weakest must hurt neither and leave
/// the kept one whole; the strongest must hurt.
fn same_damage(what: &str, strain: Real, strengths: &[Real], hit: impl Fn(&mut World, &[u32], Real)) {
    let rows: Vec<_> = strengths.iter().map(|&v| (v, run(false, strain, |w, n| hit(w, n, v)).0, run(true, strain, |w, n| hit(w, n, v)))).collect();
    println!("{what}: (strength, live hurt, (kept hurt, kept)) {rows:?}");
    let (first, last) = (rows[0], rows[rows.len() - 1]);
    assert_eq!((first.1, first.2), (0, (0, true)), "{what}: a gentle one");
    assert!(last.1 > 0, "{what}: the strongest hurt nothing live");
    for (v, live, (now, _)) in rows {
        assert_eq!(live > 0, now > 0, "{what} at {v}: live hurt {live} beams, kept {now}");
        assert!(now * 2 >= live, "{what} at {v}: live hurt {live} beams, kept only {now}");
    }
}

#[test]
fn it_breaks_on_the_ground_as_a_live_one_does() {
    same_damage("fall", 0.002, &[0.4, 1.0, 2.0, 4.0, 6.0, 9.0], |w, ns, v| throw(w, ns, Vec3::new(0.0, v, 0.0)));
}

#[test]
fn it_breaks_under_another_craft_as_a_live_one_does() {
    same_damage("thrown crate", 0.001, &[0.38, 1.5, 3.0], |w, _, v| {
        let other = crate_at(w, -0.91, 0.01);
        throw(w, &other, Vec3::new(v, 0.2, 0.0));
    });
}

#[test]
fn it_breaks_in_a_blast_as_a_live_one_does() {
    same_damage("blast", 0.0002, &[0.15, 0.3, 1.0, 3.0, 10.0, 30.0, 100.0], |w, _, kg| {
        apply(w, &[cmd(CMD_BLAST, NONE, 0, &[-1.6, 0.4, 0.3, kg, 30.0])]);
    });
}

#[test]
fn one_pushed_node_wakes_it_live_only_when_the_push_could_bend_it() {
    let push = |n: Real| {
        run(true, 0.002, |w, ns| {
            apply(w, &[cmd(CMD_ADD_FORCE, ns[6], 0, &[n, 0.0, 0.0])]);
        })
    };
    // Its weakest beam yields at 0.002 · 0.8 / 1e-7 = 16 kN.
    assert_eq!(push(3.0e3), (0, true));
    let (hurt, _) = push(2.0e5);
    assert!(hurt > 0, "200 kN on one corner bent nothing");
}

#[test]
fn a_shoved_stack_moves_piece_by_piece_and_rests_again() {
    let mut w = ground(true);
    let low = crate_at(&mut w, 0.0, 0.0);
    let top = crate_at(&mut w, 0.0, 0.92);
    settle(&mut w);
    let from = w.pos[low[0] as usize].x;
    throw(&mut w, &top, Vec3::new(1.2, 0.0, 0.0));
    step(&mut w);
    assert!(kept(&w) > 0, "nothing was kept whole");
    let took = settle(&mut w);
    let (a, b) = (w.pos[low[0] as usize].x - from, w.pos[top[0] as usize].x - from);
    assert!(b > a + 0.005, "the top crate stuck to the lower one: {a} and {b}");
    assert!(took < 300, "rested only after {took} steps");
    assert!(w.vel.iter().all(|v| *v == Vec3::ZERO));
}

#[test]
fn threads_and_a_save_change_nothing() {
    let scene = |threads: u32, save: bool| {
        let mut w = ground(true);
        w.threads = threads;
        let ns: Vec<_> = (0..6).map(|k| crate_at(&mut w, k as Real * 1.1, 0.0)).collect();
        settle(&mut w);
        apply(&mut w, &[cmd(CMD_BLAST, NONE, 0, &[-3.0, 0.4, 0.3, 0.5, 30.0])]);
        throw(&mut w, &ns[5], Vec3::new(-1.0, 1.0, 0.0));
        for _ in 0..12 {
            step(&mut w);
        }
        assert!(kept(&w) > 0, "nothing kept at the save");
        if save {
            let bytes = w.save();
            w = World::load(&bytes).unwrap();
            w.threads = threads;
        }
        for _ in 0..240 {
            step(&mut w);
        }
        state_hash(&w)
    };
    let one = scene(1, false);
    assert_eq!(one, scene(1, true), "saved and loaded");
    assert_eq!(one, scene(2, false), "two threads");
    assert_eq!(one, scene(4, true), "four threads, saved and loaded");
}

#[test]
fn switching_it_off_lets_every_kept_piece_go_live() {
    let mut w = ground(true);
    let ns = crate_at(&mut w, 0.0, 0.0);
    settle(&mut w);
    throw(&mut w, &ns, Vec3::new(0.0, 0.5, 0.0));
    step(&mut w);
    assert_eq!(kept(&w), 1);
    park(&mut w, false);
    step(&mut w);
    assert_eq!(kept(&w), 0);
    assert_eq!(w.seg_body[0], NONE);
    // Only 0 and 1, and only with parking.
    let mut res = Vec::new();
    apply_commands(&mut w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[0.0, 0.0, 0.5]), cmd(CMD_SET_SLEEPING, 1, 0, &[0.0, 0.0, 1.0])], &mut res);
    assert_eq!(res, vec![REJECTED, REJECTED]);
}
