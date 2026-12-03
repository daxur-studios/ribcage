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
    forced(&mut w);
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
    forced(&mut w);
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
        rec(CMD_SET_SELF_COLLIDE, 1, 0, 0.0),
        rec(CMD_SET_SELF_COLLIDE, 3, 0, 0.0),
    ];
    assert_eq!(apply_commands(&mut w, &cmds, &mut res), cmds.len() as u32);
    assert!(res.iter().all(|&r| r == REJECTED));
    assert!(w.collide.self_mode.is_none());
    assert!((0..4).all(|i| w.collide.part_of(i) == NO_PART));
}
