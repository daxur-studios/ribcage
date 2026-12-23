//! Plan 038, phase 38.3: `CMD_RETIRE_VESSEL` takes a whole vessel out of the world.
//!
//! Expected values come from the rule. Everything of the piece goes and nothing of any other; a
//! piece that leaned on it wakes and falls, and one that did not stays parked bit for bit; the freed
//! slots carry nothing over to the piece that takes them next; and a save made between the command
//! and its step runs on to the same hashes and events. The last test does this to real craft: it
//! retires every vessel of recorded scenes (wheels, legs, chutes, tanks, hulls, joints) mid-run.

#[path = "support/parts.rs"]
#[allow(dead_code)]
mod parts;
#[path = "support/walker.rs"]
#[allow(dead_code)]
mod walker;

use beam_core::body::NO_BODY;
use beam_core::command::*;
use beam_core::event::{EVENT_PARK, EVENT_UNPARK, EVENT_VESSEL_RETIRED};
use beam_core::real::{Real, Vec3};
use beam_core::segment::NO_SEGMENT;
use beam_core::sim::{state_hash, step};
use beam_core::vessel::NO_VESSEL;
use beam_core::world::{World, BEAM_ALIVE};
use parts::{apply, cmd, collide_flags, records, rock, u32_at};

const RADIUS: Real = 0.05;

/// Eight 10 kg nodes at the corners of a `size` box standing at `at`, every pair joined.
/// Returns the first node, taking the slots the world gives (so a retired box's are used again).
fn block(w: &mut World, at: Vec3, size: Vec3) -> u32 {
    let mut adds = Vec::new();
    let mut ps = Vec::new();
    for k in 0..8 {
        let pick = |bit: u32, s: Real| if k & bit != 0 { s / 2.0 } else { -s / 2.0 };
        let y = if k & 2 != 0 { size.y + RADIUS } else { RADIUS };
        let p = at + Vec3::new(pick(1, size.x), y, pick(4, size.z));
        adds.push(cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, 0.1, RADIUS]));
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
    ns[0]
}

fn cube(w: &mut World, x: Real, y: Real) -> u32 {
    block(w, Vec3::new(x, y, 0.0), Vec3::new(0.8, 0.8, 0.8))
}

fn field() -> World {
    let mut w = World::new();
    apply(&mut w, &rock());
    apply(&mut w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[]), cmd(CMD_SET_CONTACT, 0, 0, &[0.5, 2.0])]);
    w
}

fn retire(node: u32) -> Command {
    cmd(CMD_RETIRE_VESSEL, node, 0, &[])
}

fn refused(w: &mut World, c: Command) -> bool {
    let mut r = Vec::new();
    apply_commands(w, &[c], &mut r) == 1 && r == [REJECTED]
}

/// Steps until every live node is parked; returns the steps taken.
fn settle(w: &mut World) -> u32 {
    for s in 1..=1800 {
        step(w);
        if (0..w.node_count()).all(|i| !w.node_alive(i) || w.node_parked(i)) {
            return s;
        }
    }
    panic!("the scene never parked");
}

fn of(w: &World, first: u32) -> Vec<Vec3> {
    (first..first + 8).map(|i| w.pos[i as usize]).collect()
}

fn height(w: &World, first: u32) -> Real {
    of(w, first).iter().map(|p| p.y).sum::<Real>() / 8.0
}

fn live_beams(w: &World) -> usize {
    w.beam_flags.iter().filter(|&&f| f & BEAM_ALIVE != 0).count()
}

#[test]
fn a_piece_goes_whole_and_only_what_leaned_on_it_wakes() {
    let mut w = field();
    let row: Vec<u32> = (0..5).map(|k| cube(&mut w, (k as Real - 2.0) * 2.0, 0.0)).collect();
    let top = cube(&mut w, 0.0, 0.9);
    settle(&mut w);
    let (before, up) = (w.pos.clone(), height(&w, top));
    let id = w.node_vessel(row[2]);
    let others: Vec<u32> = [0, 1, 3, 4].iter().map(|&k| w.node_vessel(row[k])).collect();
    apply(&mut w, &[retire(row[2] + 5)]);
    assert_eq!((0..8).filter(|k| w.node_alive(row[2] + k)).count(), 0);
    assert_eq!(live_beams(&w), 5 * 28);
    step(&mut w);
    let told: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_VESSEL_RETIRED).collect();
    assert_eq!(told.len(), 1);
    assert_eq!((told[0].index, told[0].step, told[0].value), (id, w.step_count, 8.0));
    let woke: Vec<u32> = w.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| e.index).collect();
    assert_eq!(woke, [top], "only the block on top wakes");
    for _ in 0..600 {
        step(&mut w);
        assert!(!w.events.iter().any(|e| e.kind == EVENT_UNPARK), "something else woke");
    }
    assert!((up - height(&w, top) - 0.9).abs() < 0.05, "the top block fell {} m", up - height(&w, top));
    assert!(w.node_parked(top), "and parked again");
    for (n, &k) in [0, 1, 3, 4].iter().enumerate() {
        for i in row[k]..row[k] + 8 {
            assert_eq!(w.pos[i as usize], before[i as usize], "a resting neighbour moved");
        }
        assert_eq!(w.node_vessel(row[k]), others[n], "a neighbour changed its id");
    }
}

/// The cube as one segment, so it may sleep rigid.
fn solid(w: &mut World, x: Real, y: Real) -> u32 {
    let n = cube(w, x, y);
    let s = apply(w, &[cmd(CMD_ADD_SEGMENT, NO_SEGMENT, 0, &[])])[0];
    let nodes: Vec<Command> = (n..n + 8).map(|i| cmd(CMD_SET_NODE_SEGMENT, i, s, &[])).collect();
    apply(w, &nodes);
    n
}

/// Sleeping pieces that touch are one rigid body (`sleep.rs`). Any of them can go; the rest are left
/// as pieces of their own, so what stood on it falls and what it stood on stays.
#[test]
fn a_piece_leaves_a_sleeping_pile() {
    let mut w = field();
    let pile: Vec<u32> = (0..3).map(|k| solid(&mut w, 0.0, k as Real * 0.9)).collect();
    settle(&mut w);
    let body = |w: &World, k: usize| w.node_body[pile[k] as usize];
    assert!(body(&w, 0) != NO_BODY && (1..3).all(|k| body(&w, k) == body(&w, 0)), "the pile sleeps as one body");
    let up = height(&w, pile[2]);
    let foot = of(&w, pile[0]);
    // One by one or in a run, the answers and the world are the same.
    let mut two = World::load(&w.save()).expect("the save loads");
    let mut run = World::load(&w.save()).expect("the save loads");
    apply(&mut w, &[retire(pile[1])]);
    assert!(body(&w, 0) != body(&w, 2), "nothing holds the top to the foot");
    // A tenth of a second on, the top is falling freely (g t²/2 is 5 cm) and has not hit the foot yet.
    for _ in 0..6 {
        step(&mut w);
    }
    let fell = up - height(&w, pile[2]);
    assert!(fell > 0.03 && fell < 0.07, "the top fell {fell} m");
    for (a, b) in of(&w, pile[0]).iter().zip(&foot) {
        assert!((*a - *b).length() < 0.01, "the foot moved {}", (*a - *b).length());
    }
    settle(&mut w);
    let fell = up - height(&w, pile[2]);
    assert!((fell - 0.9).abs() < 0.05, "the top fell {fell} m");
    apply(&mut two, &[retire(pile[1])]);
    apply(&mut two, &[retire(pile[0])]);
    apply(&mut run, &[retire(pile[1]), retire(pile[0])]);
    for s in 0..300 {
        step(&mut two);
        step(&mut run);
        assert_eq!(state_hash(&two), state_hash(&run), "step {s}");
    }
    assert!(height(&run, pile[2]) < 0.5, "the last one lies on the ground");
}

#[test]
fn a_plank_whose_ends_are_far_off_wakes_too() {
    let mut w = field();
    let foot = cube(&mut w, 0.0, 0.0);
    let plank = block(&mut w, Vec3::new(0.0, 0.9, 0.0), Vec3::new(6.0, 0.2, 0.6));
    settle(&mut w);
    let up = height(&w, plank);
    assert!(up > 0.9, "the plank rests on the block, at {up}");
    apply(&mut w, &[retire(foot)]);
    settle(&mut w);
    assert!(height(&w, plank) < 0.25, "the plank hangs at {}", height(&w, plank));
}

#[test]
fn refusals_remove_nothing() {
    let mut w = field();
    let a = cube(&mut w, 0.0, 0.0);
    let b = cube(&mut w, 3.0, 0.0);
    step(&mut w);
    apply(&mut w, &[cmd(CMD_PACK_VESSEL, b, 0, &[])]);
    let hash = state_hash(&w);
    assert!(refused(&mut w, retire(b)), "a packed vessel");
    assert!(refused(&mut w, retire(999)), "no such node");
    assert_eq!(state_hash(&w), hash);
    apply(&mut w, &[retire(a)]);
    assert!(refused(&mut w, retire(a)), "a dead node");

    let mut w = walker::flat_world();
    let k = walker::walker(&mut w, Vec3::ZERO, walker::ROBOT);
    step(&mut w);
    let hash = state_hash(&w);
    let torso = w.chars[k.ch as usize].node;
    assert!(refused(&mut w, retire(torso)), "a character");
    assert_eq!(state_hash(&w), hash, "a refusal changed the world");
    // Any other node of it is refused as well.
    let nodes = w.node_count();
    for i in 0..nodes {
        assert!(refused(&mut w, retire(i)), "a character's node {i}");
    }
    assert!((0..nodes).all(|i| w.node_alive(i)));
}

#[test]
fn the_next_piece_takes_the_slots_and_nothing_else() {
    let mut w = field();
    let keep = cube(&mut w, -4.0, 0.0);
    let old = cube(&mut w, 0.0, 0.0);
    // An engine at throttle, a coarse shape and a fuelled, tagged tank with a rupture waiting.
    let t = apply(&mut w, &[cmd(CMD_ADD_THRUSTER, old, old + 2, &[5.0])])[0];
    let tank = apply(&mut w, &[cmd(CMD_ADD_TANK, 0, 0, &[4.0, 2.0])])[0];
    apply(
        &mut w,
        &[
            cmd(CMD_SET_THROTTLE, t, 0, &[1.0]),
            cmd(CMD_ADD_COARSE_SHAPE, old, old + 7, &[1.0, 0.0]),
            cmd(CMD_ADD_TANK, tank, 2, &[old as Real, 0.5, (old + 1) as Real, 0.5]),
            cmd(CMD_SET_TANK_EXPLOSIVE, tank, 1, &[1.0, 5.0, 5.0, 50.0, 10.0, 0.5]),
        ],
    );
    for _ in 0..30 {
        step(&mut w);
    }
    let gone = w.node_vessel(old);
    apply(&mut w, &[cmd(CMD_EXPLODE, tank, 0, &[1.0])]);
    let slots = (w.node_count(), w.beam_count());
    apply(&mut w, &[retire(old)]);
    let new = cube(&mut w, 0.0, 0.0);
    assert_eq!(new, old, "the freed node slots are used again");
    assert_eq!((w.node_count(), w.beam_count()), slots, "and no new ones are made");
    // The slots were a tank's; they can be another's.
    let second = apply(&mut w, &[cmd(CMD_ADD_TANK, 0, 0, &[4.0, 2.0])])[0];
    apply(&mut w, &[cmd(CMD_ADD_TANK, second, 1, &[new as Real, 1.0])]);
    assert_eq!((w.thr_throttle[t as usize], w.fuel.fuel[tank as usize]), (0.0, 0.0));
    assert!(w.collide.shape_a.iter().all(|&i| i == u32::MAX));
    // A throttle sent to the lost engine must not hold the new piece awake.
    apply(&mut w, &[cmd(CMD_SET_THROTTLE, t, 0, &[1.0])]);
    settle(&mut w);
    let v = w.node_vessel(new);
    assert!(v != gone && v != NO_VESSEL && v != w.node_vessel(keep), "a new id, not {v}");
    assert_eq!(live_beams(&w), 2 * 28, "the waiting rupture tore nothing");
}

#[test]
fn a_save_between_the_command_and_its_step_runs_on_alike() {
    let mut w = field();
    let foot = cube(&mut w, 0.0, 0.0);
    cube(&mut w, 0.0, 0.9);
    cube(&mut w, 3.0, 0.0);
    settle(&mut w);
    apply(&mut w, &[retire(foot)]);
    let mut l = World::load(&w.save()).expect("the save loads");
    l.threads = 8;
    let mut parked = 0;
    for s in 0..400 {
        step(&mut w);
        step(&mut l);
        assert_eq!(state_hash(&l), state_hash(&w), "step {s}");
        assert_eq!(l.events, w.events, "step {s}");
        parked += w.events.iter().filter(|e| e.kind == EVENT_PARK).count();
    }
    assert_eq!(parked, 1);
}

/// Consecutive records share one pass (`World::retire_vessels`). The answers, the coming events and
/// every later hash are those of one record at a time, with a repeat, a dead node and a packed piece
/// among them.
#[test]
fn a_run_of_records_does_what_they_do_one_by_one() {
    let mut a = field();
    let at: Vec<u32> = (0..12).map(|k| cube(&mut a, (k % 4) as Real * 1.5, (k / 4) as Real * 0.9)).collect();
    let packed = cube(&mut a, -4.0, 0.0);
    settle(&mut a);
    apply(&mut a, &[cmd(CMD_PACK_VESSEL, packed, 0, &[])]);
    let mut b = World::load(&a.save()).expect("the save loads");
    let list: Vec<Command> = [at[0], at[5] + 3, at[0] + 1, packed, 9999, at[1], at[6], at[5]].map(retire).to_vec();
    let mut together = Vec::new();
    assert_eq!(apply_commands(&mut a, &list, &mut together), 4);
    assert_eq!(together, [1, 1, REJECTED, REJECTED, REJECTED, 1, 1, REJECTED]);
    let mut single = Vec::new();
    for c in &list {
        let mut r = Vec::new();
        apply_commands(&mut b, &[*c], &mut r);
        single.extend(r);
    }
    assert_eq!(together, single);
    for s in 0..300 {
        step(&mut a);
        step(&mut b);
        assert_eq!(state_hash(&a), state_hash(&b), "step {s}");
        assert_eq!(a.events, b.events, "step {s}");
        if s == 0 {
            assert_eq!(a.events.iter().filter(|e| e.kind == EVENT_VESSEL_RETIRED).count(), 4);
        }
    }
}

// ---- Recorded craft ----------------------------------------------------------------------------

const SCENES: &[(&str, &[u8])] = &[
    ("mech-unit", include_bytes!("../../test/fixtures/mech-unit.rcrd")),
    ("mech-legs", include_bytes!("../../test/fixtures/mech-legs.rcrd")),
    ("mech-catch", include_bytes!("../../test/fixtures/mech-catch.rcrd")),
    ("ctl-chute", include_bytes!("../../test/fixtures/ctl-chute.rcrd")),
    ("ctl-chute-torn", include_bytes!("../../test/fixtures/ctl-chute-torn.rcrd")),
    ("ctl-gimbal", include_bytes!("../../test/fixtures/ctl-gimbal.rcrd")),
    ("raft-breach", include_bytes!("../../test/fixtures/raft-breach.rcrd")),
    ("tower-collapse", include_bytes!("../../test/fixtures/tower-collapse.rcrd")),
    ("catch-ram-crush", include_bytes!("../../test/fixtures/catch-ram-crush.rcrd")),
    ("self-crush", include_bytes!("../../test/fixtures/self-crush.rcrd")),
    ("teleport-k8-legs-sleep", include_bytes!("../../test/fixtures/teleport-k8-legs-sleep.rcrd")),
];

fn lists(bytes: &[u8]) -> Vec<Vec<Command>> {
    let steps = u32_at(bytes, 16) as usize;
    let mut o = 40 + u32_at(bytes, 24) as usize * 8;
    (0..=steps)
        .map(|_| {
            let n = u32_at(bytes, o) as usize;
            o += 4;
            let list = records(&bytes[o..o + n * COMMAND_BYTES]);
            o += n * COMMAND_BYTES;
            list
        })
        .collect()
}

/// Two thirds through the scene its vessels go one by one, a step apart, while the recording's own
/// commands keep coming; the same craft is then built again in the slots they left, and flies the
/// scene's first steps. A twin loaded from a save after the first removal keeps the same hashes.
fn clear_and_rebuild(name: &str, bytes: &[u8]) {
    let lists = lists(bytes);
    let mut r = Vec::new();
    let mut w = World::new();
    apply_commands(&mut w, &lists[0], &mut r);
    let mut at = 1;
    while at <= 2 * (lists.len() - 1) / 3 {
        apply_commands(&mut w, &lists[at], &mut r);
        step(&mut w);
        at += 1;
    }
    let slots = w.node_count();
    let mut twin: Option<World> = None;
    let mut removed = 0;
    while let Some(i) = (0..w.node_count()).find(|&i| w.node_alive(i)) {
        let others = (0..w.node_count()).filter(|&k| w.node_alive(k)).count();
        apply(&mut w, &[retire(i)]);
        match twin.as_mut() {
            Some(l) => drop(apply(l, &[retire(i)])),
            None => twin = Some(World::load(&w.save()).unwrap_or_else(|e| panic!("{name}: {e}"))),
        }
        let left = (0..w.node_count()).filter(|&k| w.node_alive(k)).count();
        let l = twin.as_mut().unwrap();
        if let Some(list) = lists.get(at) {
            let sent: Vec<Command> = list.iter().copied().filter(|c| c.kind != CMD_ADD_NODE).collect();
            apply_commands(&mut w, &sent, &mut r);
            apply_commands(l, &sent, &mut r);
        }
        at += 1;
        step(&mut w);
        step(l);
        assert_eq!(state_hash(l), state_hash(&w), "{name}: removal {removed}");
        assert_eq!(l.events, w.events, "{name}: removal {removed}");
        let told = w.events.iter().find(|e| e.kind == EVENT_VESSEL_RETIRED).expect("the event");
        assert_eq!(told.value as usize, others - left, "{name}: the count");
        for k in 0..w.pos.len() {
            assert!(!w.node_alive(k as u32) || (w.pos[k].is_finite() && w.vel[k].is_finite()), "{name}: node {k}");
        }
        removed += 1;
        assert!(removed < 500, "{name}: the vessels never run out");
    }
    assert_eq!(live_beams(&w), 0, "{name}: beams left behind");
    assert!(w.seg_body.iter().all(|&b| b == NO_BODY), "{name}: bodies left behind");
    assert!(w.fuel.fuel.iter().all(|&f| f == 0.0) || w.fuel.nodes.iter().any(|n| n.is_empty()), "{name}: fuel left behind");
    let l = twin.as_mut().unwrap();
    // The slots serve again: as many nodes as were ever used fit without a new one.
    let nodes: Vec<Command> = lists[0].iter().copied().filter(|c| c.kind == CMD_ADD_NODE).collect();
    apply(&mut w, &nodes);
    apply(l, &nodes);
    assert_eq!(w.node_count(), slots.max(nodes.len() as u32), "{name}: new slots were made");
    for s in 0..60 {
        step(&mut w);
        step(l);
        assert_eq!(state_hash(l), state_hash(&w), "{name}: step {s} after");
    }
    println!("{name}: {removed} vessels gone, {} nodes put back", nodes.len());
}

#[test]
fn recorded_craft_go_whole_and_leave_a_sound_world() {
    std::thread::scope(|sc| {
        for &(name, bytes) in SCENES {
            sc.spawn(move || clear_and_rebuild(name, bytes));
        }
    });
}
