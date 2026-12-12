//! Plan 016, phase 16.1: the part tag (`CMD_SET_PART`), the forced self-collision switch
//! (`CMD_SET_SELF_COLLIDE`), the intra-vessel stage with filter 1, and the self-pair exclusions
//! (no ghost, no contact event). The scene is a hairpin of live beams, one vessel: part 0 is
//! nodes 0 and 1, part 1 is nodes 2 and 3, a beam 1–2 joins the parts, and node 3 is folded back
//! onto node 0, 10 cm apart with 10 cm radii, so the two parts overlap by 10 cm without any link
//! between nodes 0 and 3. Run with `--nocapture` to see the numbers.

use beam_core::collide::{CraftPair, NO_PART, PAIR_CAPSULE_CAPSULE, PAIR_SPHERE_CAPSULE, PAIR_SPHERE_SPHERE};
use beam_core::command::{apply_commands, Command, CMD_SET_PART, CMD_SET_SELF_COLLIDE, REJECTED};
use beam_core::event::EVENT_CONTACT_BEGAN;
use beam_core::real::{Real, Vec3};
use beam_core::rest::REST_EPS;
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::{BeamSpec, World};

const STIFF: BeamSpec = BeamSpec { rest: 0.0, compliance: 1e-8, damping: 0.0, yield_strain: 1e9, break_strain: 1e9 };

fn beam(w: &mut World, a: u32, b: u32) -> u32 {
    let rest = (w.pos[a as usize] - w.pos[b as usize]).length();
    w.add_beam(a, b, BeamSpec { rest, ..STIFF }).index
}

fn rec(kind: u32, a: u32, b: u32, f0: Real) -> Command {
    Command { kind, a, b, reserved: 0, f: [f0, 0.0, 0.0, 0.0, 0.0, 0.0] }
}

/// The hairpin, every node and beam flagged. `tags`: whether the part tags are sent. Nodes 0 and
/// 3 are 0.1 m apart (0.1 m deep, deeper than one step's recovery, 3.3 cm).
fn hairpin(tags: bool) -> World {
    let mut w = World::new();
    let r = 0.1;
    let n0 = w.add_node(Vec3::new(0.0, 5.0, 0.0), 1.0, r).index;
    let n1 = w.add_node(Vec3::new(1.0, 5.0, 0.0), 1.0, r).index;
    let n2 = w.add_node(Vec3::new(1.0, 5.0, 0.6), 1.0, r).index;
    let n3 = w.add_node(Vec3::new(0.0, 5.0, 0.1), 1.0, r).index;
    beam(&mut w, n0, n1);
    beam(&mut w, n1, n2);
    beam(&mut w, n2, n3);
    // A brace keeps the hairpin's shape; it joins part 0 to part 1 at nodes 1 and 3.
    beam(&mut w, n1, n3);
    assert!(w.set_collide(false, 0, &[0b1111]));
    assert!(w.set_collide(true, 0, &[0b1111]));
    if tags {
        let mut res = Vec::new();
        let cmds = [rec(CMD_SET_PART, 0, 2, 0.0), rec(CMD_SET_PART, 2, 2, 1.0)];
        assert_eq!(apply_commands(&mut w, &cmds, &mut res), 0);
    }
    w
}

fn forced(w: &mut World) {
    let mut res = Vec::new();
    assert_eq!(apply_commands(w, &[rec(CMD_SET_SELF_COLLIDE, 2, 0, 0.0)], &mut res), 0);
}

/// Forced, with the rest overlaps captured while node 3 is unfolded (16.2), then folded back: the
/// fold is damage done after activation, so the 10 cm overlap has no rest margin.
fn forced_then_folded(w: &mut World) {
    forced(w);
    let fold = w.pos[3];
    w.pos[3] = Vec3::new(0.0, 5.0, 0.6);
    w.find_craft_pairs();
    w.pos[3] = fold;
    assert_eq!(w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 3), 0.0);
}

fn listed(w: &World) -> Vec<(u32, u32, u32)> {
    w.craft_pairs().iter().map(|p: &CraftPair| (p.kind, p.a, p.b)).collect()
}

/// Off by default: tags alone list nothing and leave the hash as a world without them.
#[test]
fn tags_alone_change_nothing() {
    let mut plain = hairpin(false);
    let mut tagged = hairpin(true);
    assert_eq!(state_hash(&plain), state_hash(&tagged), "tags hashed before the mode was sent");
    plain.find_craft_pairs();
    tagged.find_craft_pairs();
    assert!(tagged.craft_pairs().is_empty());
    assert_eq!(state_hash(&plain), state_hash(&tagged));
    for _ in 0..20 {
        step_with_rule(&mut plain, SubstepRule::DEFAULT);
        step_with_rule(&mut tagged, SubstepRule::DEFAULT);
    }
    assert_eq!(state_hash(&plain), state_hash(&tagged), "tags changed the physics with the mode off");
}

/// Forced: the folded ends pair up; everything sharing a node or joined by a beam is filtered.
#[test]
fn forced_lists_disjoint_unlinked_pairs_only() {
    let mut w = hairpin(true);
    forced_then_folded(&mut w);
    let stats = w.find_craft_pairs();
    let pairs = listed(&w);
    println!("forced hairpin: {pairs:?}, {stats:?}");
    // Node 0 against node 3; node 0 against beam 2 (2–3); beam 0 (0–1) against node 3 is linked
    // through the brace 1–3, and so is everything else.
    assert_eq!(pairs, vec![(PAIR_SPHERE_SPHERE, 0, 3), (PAIR_SPHERE_CAPSULE, 0, 2)]);
    assert_eq!(stats.self_pairs, 2);
    assert!(stats.self_filtered > 0, "filter 1 dropped nothing");
    assert!(!pairs.iter().any(|p| p.0 == PAIR_CAPSULE_CAPSULE));
}

/// Repeat the same fast fold far apart. The smaller searches use the sweep
/// and dense links (including multiple words per row), the largest the
/// grid and sparse links. Check the entire contact data, including side guards.
#[test]
fn fast_folds_match_across_search_sizes() {
    let run = |copies: u32, threads: u32| {
        let mut w = World::new();
        w.threads = threads;
        for i in 0..copies {
            let n = w.node_count();
            let k = w.beam_count();
            let x = 16.0 * i as Real;
            for (dx, z) in [(0.0, 0.0), (1.0, 0.0), (1.0, 0.6), (0.0, 0.6)] {
                w.add_node(Vec3::new(x + dx, 5.0, z), 1.0, 0.1);
            }
            for (a, b) in [(0, 1), (1, 2), (2, 3)] {
                beam(&mut w, n + a, n + b);
            }
            assert!(w.set_collide(false, n, &[0b1111]));
            assert!(w.set_collide(true, k, &[0b111]));
            assert!(w.set_part(n, 2, 0) && w.set_part(n + 2, 2, 1));
        }
        forced(&mut w);
        w.find_craft_pairs();
        for i in (3..w.node_count() as usize).step_by(4) {
            w.pos[i].z = 0.1;
            w.vel[i].z = -90.0;
        }
        let stats = w.find_craft_pairs();
        assert_eq!(stats.vessel_pairs, 0);
        (stats, w.craft_pairs().to_vec())
    };
    let (one, contacts) = run(1, 1);
    assert!(one.self_filtered > 0 && one.self_pairs > 0);
    for (copies, threads) in [(25, 1), (300, 8)] {
        let (stats, actual) = run(copies, threads);
        assert_eq!(stats.kept, copies * one.kept);
        assert_eq!(stats.kept > 1024, copies == 300);
        assert!(stats.candidates >= 4 * copies);
        assert_eq!(stats.candidates, copies * one.candidates);
        assert_eq!(stats.self_filtered, copies * one.self_filtered);
        let mut expected = Vec::new();
        for i in 0..copies {
            for mut p in contacts.iter().copied() {
                p.a += i * if p.kind == PAIR_CAPSULE_CAPSULE { 3 } else { 4 };
                p.b += i * if p.kind == PAIR_SPHERE_SPHERE { 4 } else { 3 };
                p.pa.x += 16.0 * i as Real;
                p.pb.x += 16.0 * i as Real;
                expected.push(p);
            }
        }
        expected.sort_unstable_by_key(|p| (p.kind, p.a, p.b));
        assert_eq!(actual, expected);
    }
}

/// An untagged node takes no part, and one part never meets itself.
#[test]
fn untagged_and_same_part_never_pair() {
    let mut w = hairpin(false);
    forced(&mut w);
    w.find_craft_pairs();
    assert!(w.craft_pairs().is_empty(), "untagged nodes paired");
    let mut w = hairpin(false);
    let mut res = Vec::new();
    assert_eq!(apply_commands(&mut w, &[rec(CMD_SET_PART, 0, 4, 7.0)], &mut res), 0);
    forced(&mut w);
    w.find_craft_pairs();
    assert!(w.craft_pairs().is_empty(), "one part paired with itself");
    assert_eq!(w.collide.part_of(9), NO_PART);
}

/// A self pair 10 cm deep starts no ghost and no contact event, and is pushed: the ends separate
/// and the self impulse reads above zero.
#[test]
fn self_pairs_push_without_ghost_or_event() {
    let mut w = hairpin(true);
    forced_then_folded(&mut w);
    let gap0 = (w.pos[3] - w.pos[0]).length();
    let mut impulse = 0.0;
    for _ in 0..30 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert!(w.collide.ghosts.is_empty(), "a self pair started a ghost");
        assert!(w.collide.touching.is_empty(), "a self pair counted as touching vessels");
        impulse += w.self_impulse;
    }
    assert!(!w.events.iter().any(|e| e.kind == EVENT_CONTACT_BEGAN), "a self pair raised a contact event");
    let gap = (w.pos[3] - w.pos[0]).length();
    println!("hairpin: distance {gap0:.4} -> {gap:.4} m, self impulse {impulse:.4} N s");
    assert!(impulse > 0.0);
    assert!(gap > gap0 + 0.05, "the folded ends were not pushed apart");
}

/// The mode and the tags are in the hash from the mode on; the same run twice, and on four
/// threads, gives the same bits.
#[test]
fn forced_mode_is_hashed_and_deterministic() {
    let tagged = hairpin(true);
    let mut on = hairpin(true);
    forced(&mut on);
    assert_ne!(state_hash(&tagged), state_hash(&on), "the mode is not hashed");
    let mut other = hairpin(true);
    let mut res = Vec::new();
    assert_eq!(apply_commands(&mut other, &[rec(CMD_SET_PART, 3, 1, 5.0)], &mut res), 0);
    forced(&mut other);
    assert_ne!(state_hash(&other), state_hash(&on), "the tags are not hashed");
    let run = |threads: u32| {
        let mut w = hairpin(true);
        forced(&mut w);
        w.threads = threads;
        for _ in 0..40 {
            step_with_rule(&mut w, SubstepRule::DEFAULT);
        }
        state_hash(&w)
    };
    let (a, b, c) = (run(1), run(1), run(4));
    assert_eq!(a, b);
    assert_eq!(a, c, "threads changed the bits");
}

/// Bad records are rejected and change nothing.
#[test]
fn bad_records_are_rejected() {
    let mut w = hairpin(false);
    let mut res = Vec::new();
    let cmds = [
        rec(CMD_SET_PART, 0, 0, 1.0),
        rec(CMD_SET_PART, 2, 3, 1.0),
        rec(CMD_SET_PART, 0, 1, -1.0),
        rec(CMD_SET_PART, 0, 1, 0.5),
        rec(CMD_SET_PART, 0, 1, Real::NAN),
        rec(CMD_SET_SELF_COLLIDE, 4, 0, 0.0),
        rec(CMD_SET_SELF_COLLIDE, 3, 0, 0.0),
    ];
    assert_eq!(apply_commands(&mut w, &cmds, &mut res), cmds.len() as u32);
    assert!(res.iter().all(|&r| r == REJECTED));
    assert!(w.collide.self_mode.is_none());
    assert!((0..4).all(|i| w.collide.part_of(i) == NO_PART));
}

// ---- Phase 16.2: the rest-overlap margin ----

/// The hairpin as built, folded at spawn: its 10 cm overlap is a rest overlap, captured at the
/// first search with a 0.5 cm margin on top. Within the skin of its excess it is still listed
/// (a fast fold would not be missed), but nothing is pushed and it stays put.
#[test]
fn spawn_overlap_is_not_pushed() {
    let mut w = hairpin(true);
    forced(&mut w);
    let d0 = (w.pos[3] - w.pos[0]).length();
    let mut impulse = 0.0;
    for _ in 0..30 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        impulse += w.self_impulse;
    }
    let m0 = w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 3);
    let d = (w.pos[3] - w.pos[0]).length();
    println!("spawn fold: m0 {m0:.4} m, {} entries, distance {d0:.4} -> {d:.4}, impulse {impulse}", w.collide.rest_count());
    assert!((m0 - (0.1 + REST_EPS)).abs() < 1e-9, "m0 {m0}");
    assert_eq!(impulse, 0.0);
    assert!((d - d0).abs() < 1e-3, "the fold moved: {d0} -> {d}");
}

/// Two bars of two parts, 15 cm apart side by side with 10 cm radii (5 cm rest overlap), held by
/// one soft beam far from the overlap. Nodes 0 and 2 are the near ends.
fn bars() -> World {
    let mut w = World::new();
    let r = 0.1;
    let y = 50.0;
    let n0 = w.add_node(Vec3::new(0.0, y, 0.0), 1.0, r).index;
    let n1 = w.add_node(Vec3::new(1.0, y, 0.0), 1.0, r).index;
    let n2 = w.add_node(Vec3::new(0.0, y, 0.15), 1.0, r).index;
    let n3 = w.add_node(Vec3::new(-1.0, y, 0.15), 1.0, r).index;
    beam(&mut w, n0, n1);
    beam(&mut w, n2, n3);
    let rest = (w.pos[1] - w.pos[3]).length();
    w.add_beam(n1, n3, BeamSpec { rest, compliance: 1e-3, ..STIFF });
    assert!(w.set_collide(false, 0, &[0b1111]));
    let mut res = Vec::new();
    let cmds = [rec(CMD_SET_PART, 0, 2, 0.0), rec(CMD_SET_PART, 2, 2, 1.0), rec(CMD_SET_SELF_COLLIDE, 2, 0, 0.0)];
    assert_eq!(apply_commands(&mut w, &cmds, &mut res), 0);
    w.find_craft_pairs();
    w
}

/// Push on excess only: driven 6 cm deeper than its rest overlap, the near end is pushed back out
/// to about the rest overlap plus the margin, not to touching.
#[test]
fn excess_over_rest_is_pushed() {
    let mut w = bars();
    let m0 = w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 2);
    assert!((m0 - (0.05 + REST_EPS)).abs() < 1e-9, "m0 {m0}");
    w.vel[2] = Vec3::new(0.0, 0.0, -1.0);
    let (mut impulse, mut lo, mut hi) = (0.0, Real::MAX, 0.0 as Real);
    for _ in 0..20 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        impulse += w.self_impulse;
        let d = (w.pos[2] - w.pos[0]).length();
        lo = lo.min(d);
        hi = hi.max(d);
    }
    println!("excess: m0 {m0:.4}, distance min {lo:.4} max {hi:.4}, impulse {impulse:.3}");
    assert!(impulse > 0.0, "the excess was not pushed");
    let floor = 0.2 - m0;
    assert!(lo > floor - 0.02, "pushed too little: {lo} against {floor}");
    assert!(hi < 0.19, "pushed out to touching, not to the rest overlap: {hi}");
}

/// Zero on separation: once the pair opens past the margin its entry is dropped, and the same
/// overlap brought back is pushed in full.
#[test]
fn separation_drops_the_entry() {
    let mut w = bars();
    assert!(w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 2) > 0.0);
    let near = w.pos[2];
    w.pos[2] = Vec3::new(0.0, near.y, 0.2 + 2.0 * REST_EPS);
    w.find_craft_pairs();
    assert_eq!(w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 2), 0.0, "kept after separating");
    w.pos[2] = near;
    w.find_craft_pairs();
    assert_eq!(w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 2), 0.0, "captured again without a new mark");
    assert!(w.craft_pairs().iter().any(|p| (p.kind, p.a, p.b) == (PAIR_SPHERE_SPHERE, 0, 2)));
    let mut impulse = 0.0;
    for _ in 0..10 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        impulse += w.self_impulse;
    }
    assert!(impulse > 0.0, "the returned overlap was not pushed");
}

/// Turning the mode off empties the table; a deleted node takes its entries with it.
#[test]
fn off_and_delete_clear_entries() {
    let mut w = bars();
    assert!(w.collide.rest_count() > 0);
    let mut res = Vec::new();
    assert_eq!(apply_commands(&mut w, &[rec(CMD_SET_SELF_COLLIDE, 0, 0, 0.0)], &mut res), 0);
    assert_eq!(w.collide.rest_count(), 0);
    let mut w = bars();
    w.collide.clear_node(0);
    assert_eq!(w.collide.rest_margin(PAIR_SPHERE_SPHERE, 0, 2), 0.0);
}

/// Sampled joint poses: an arm on an unlimited hinge that sweeps through a node of the base at
/// half a turn gets a margin tied to the joint at activation, kept while it is far away.
#[test]
fn hinge_pose_overlap_is_captured_and_kept() {
    let mut w = World::new();
    let r = 0.1;
    let y = 50.0;
    // Base, part 0: the hinge axis a0–a1 along z at the origin, reference ra, and a post at x = −1.
    let a0 = w.add_node(Vec3::new(0.0, y, -0.3), 1.0, r).index;
    let a1 = w.add_node(Vec3::new(0.0, y, 0.3), 1.0, r).index;
    let ra = w.add_node(Vec3::new(0.0, y + 0.5, 0.0), 1.0, r).index;
    let post = w.add_node(Vec3::new(-1.0, y, 0.0), 1.0, r).index;
    for (p, q) in [(a0, a1), (a0, ra), (a1, ra), (a0, post), (a1, post), (ra, post)] {
        beam(&mut w, p, q);
    }
    // Arm, part 1: b0, b1 on the axis, and the tip at x = +1 as its reference.
    let b0 = w.add_node(Vec3::new(0.0, y, -0.3), 1.0, r).index;
    let b1 = w.add_node(Vec3::new(0.0, y, 0.3), 1.0, r).index;
    let tip = w.add_node(Vec3::new(1.0, y, 0.0), 1.0, r).index;
    for (p, q) in [(b0, b1), (b0, tip), (b1, tip)] {
        beam(&mut w, p, q);
    }
    let j = w.add_joint([a0, a1, ra, b0, b1, tip], -beam_core::maths::PI, beam_core::maths::PI).expect("hinge");
    assert!(w.set_collide(false, 0, &[0b111_1111]));
    let mut res = Vec::new();
    let cmds = [rec(CMD_SET_PART, 0, 4, 0.0), rec(CMD_SET_PART, 4, 3, 1.0), rec(CMD_SET_SELF_COLLIDE, 2, 0, 0.0)];
    assert_eq!(apply_commands(&mut w, &cmds, &mut res), 0);
    w.find_craft_pairs();
    assert_eq!(w.node_vessel(tip), w.node_vessel(post));
    let key = (PAIR_SPHERE_SPHERE, post.min(tip), post.max(tip));
    let at = w.collide.rest_find(key.0, key.1, key.2).expect("the half-turn overlap was not sampled");
    let m0 = w.collide.rest_m0[at];
    println!("hinge pose: post–tip m0 {m0:.4} m, joint {}, {} entries", w.collide.rest_joint[at], w.collide.rest_count());
    assert_eq!(w.collide.rest_joint[at], j);
    assert!(m0 > 0.2 && m0 < 0.2 + 2.0 * REST_EPS, "m0 {m0}");
    for _ in 0..5 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
    }
    assert!(w.collide.rest_find(key.0, key.1, key.2).is_ok(), "a joint's entry was dropped while far apart");
}
