//! Damage (plan 028, phase 28.5): hinges that are hurt by the load they carry or by a hard
//! landing, a torn limb, and a cat that is never hurt.

#[path = "support/walker.rs"]
mod walker_support;

use beam_core::event::{EVENT_HARD_LANDING, EVENT_JOINT_BROKEN, EVENT_JOINT_HURT, EVENT_LIMB_LOST};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::event::EVENT_CHARACTER_FELL;
use beam_core::world::World;
use walker_support::*;

/// How a style is hurt: the hinge's pin force in newtons, limits widening, servo share kept.
#[derive(Clone, Copy)]
struct Profile {
    arm_force: Real,
    leg_force: Real,
    tear: Real,
    landing: Real,
    hurt_speed: Real,
}

fn dress(w: &mut World, k: &Walker, p: Profile) {
    for leg in 0..2 {
        for j in [k.hips[leg], k.knees[leg], k.ankles[leg]] {
            assert!(w.set_joint_hurt(j, p.leg_force, 0.5, 0.0));
        }
    }
    for arm in 0..2 {
        for j in [k.shoulders[arm], k.elbows[arm]] {
            assert!(w.set_joint_hurt(j, p.arm_force, 0.8, 0.2));
            if p.tear.is_finite() {
                assert!(w.set_joint_pin_break(j, p.tear));
            }
        }
    }
    assert!(w.set_character_damage(k.ch, p.landing, p.hurt_speed));
}

const HUMAN_P: Profile = Profile { arm_force: 700.0, leg_force: Real::INFINITY, tear: Real::INFINITY, landing: 4.0, hurt_speed: 6.0 };
const ROBOT_P: Profile = Profile { arm_force: 2000.0, leg_force: Real::INFINITY, tear: 4000.0, landing: 4.0, hurt_speed: 12.0 };

/// Events seen over a run: hurt, limb lost, hard landing, broken, with the hurt joints' numbers.
#[derive(Default)]
struct Tally {
    hurt: Vec<u32>,
    lost: usize,
    landings: Vec<Real>,
    broken: usize,
}

fn run(w: &mut World, steps: u32, t: &mut Tally) {
    for _ in 0..steps {
        step(w);
        for e in &w.events {
            match e.kind {
                EVENT_JOINT_HURT => t.hurt.push(e.index),
                EVENT_LIMB_LOST => t.lost += 1,
                EVENT_HARD_LANDING => t.landings.push(e.value),
                EVENT_JOINT_BROKEN => t.broken += 1,
                _ => {}
            }
        }
    }
}

fn drop_from(h: Real, p: Profile) -> (World, Walker, Tally) {
    let mut w = flat_world();
    let k = walker(&mut w, Vec3::new(0.0, h, 0.0), HUMAN);
    dress(&mut w, &k, p);
    let mut t = Tally::default();
    run(&mut w, 360, &mut t);
    (w, k, t)
}

/// A 200 kg block, a 0.4 m cube of eight corner nodes, thrown along +x at `speed`.
fn block(w: &mut World, at: Vec3, speed: Real) {
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    for k in 0..8u32 {
        let d = Vec3::new(if k & 1 != 0 { 0.2 } else { -0.2 }, if k & 2 != 0 { 0.2 } else { -0.2 }, if k & 4 != 0 { 0.2 } else { -0.2 });
        let n = w.add_node(at + d, 8.0 / 200.0, 0.08).index;
        assert!(w.assign_node_segment(n, s));
        w.vel[n as usize] = Vec3::new(speed, 0.0, 0.0);
    }
    w.make_rigid(&[s]).expect("a block");
    w.collide.contact = Some((0.9, 2.0));
    let n = w.node_count();
    for start in (0..n).step_by(24) {
        let m = if n - start >= 24 { 0xFF_FFFF } else { (1u32 << (n - start)) - 1 };
        assert!(w.set_collide(false, start, &[m]));
    }
}

/// A walker standing at the origin is hit from the side by the block.
/// Stop partway through the 360 steps to distinguish the first injury from later loads.
fn hit(style: Style, p: Profile, speed: Real, steps: u32) -> (World, Walker, Tally) {
    let mut w = flat_world();
    let k = walker(&mut w, Vec3::ZERO, style);
    dress(&mut w, &k, p);
    let mut t = Tally::default();
    run(&mut w, 120, &mut t);
    block(&mut w, Vec3::new(-1.2, 1.2, 0.0), speed);
    run(&mut w, steps, &mut t);
    (w, k, t)
}

fn torso(w: &World, k: &Walker) -> Vec3 {
    centre(w, k)
}

/// Seconds a walker takes to cover five metres along +z from where it is, in steps, or `None`
/// within 40 s. Waits for it to stand first.
fn walk_five(w: &mut World, k: &Walker) -> Option<u32> {
    let start = torso(w, k);
    w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
    for t in 0..2400 {
        step(w);
        let c = torso(w, k);
        if c.z - start.z >= 5.0 {
            return Some(t);
        }
    }
    None
}

fn all_legs_hurt(w: &World, k: &Walker) -> bool {
    (0..2).all(|l| [k.hips[l], k.knees[l], k.ankles[l]].iter().all(|&j| w.joint_hurt[j as usize]))
}

#[test]
fn a_one_metre_drop_hurts_nothing_and_a_three_metre_drop_hurts_both_legs() {
    let (w1, k1, t1) = drop_from(1.0, HUMAN_P);
    println!("1 m: landings {:?} hurt {:?}", t1.landings, t1.hurt);
    assert_eq!(t1.landings.len(), 1, "one hard landing from 1 m");
    assert!(t1.hurt.is_empty() && !w1.joint_hurt.iter().any(|&h| h));
    assert_eq!(w1.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count(), 0);
    let _ = k1;
    let (w3, k3, t3) = drop_from(3.0, HUMAN_P);
    println!("3 m: landings {:?} hurt {:?}", t3.landings, t3.hurt);
    assert_eq!(t3.landings.len(), 1, "one hard landing from 3 m");
    assert!(t3.landings[0] > 6.0 && t3.landings[0] < 9.0, "landing speed {}", t3.landings[0]);
    // Both shoulders at touchdown, all six leg joints, then one elbow as the walker folds.
    assert!(all_legs_hurt(&w3, &k3));
    assert_eq!(t3.hurt, [
        k3.shoulders[0], k3.shoulders[1],
        k3.hips[0], k3.knees[0], k3.ankles[0],
        k3.hips[1], k3.knees[1], k3.ankles[1],
        k3.elbows[0],
    ]);
    assert_eq!(t3.lost, 0);
}

#[test]
fn after_three_metres_the_human_gets_up_and_limps() {
    let (mut hurt, kh, _) = drop_from(3.0, HUMAN_P);
    let (mut well, kw, t) = drop_from(3.0, Profile { hurt_speed: Real::INFINITY, arm_force: Real::INFINITY, ..HUMAN_P });
    assert!(t.hurt.is_empty());
    let a = walk_five(&mut well, &kw).expect("the unhurt human walks 5 m");
    let b = walk_five(&mut hurt, &kh).expect("the hurt human walks 5 m");
    println!("5 m: unhurt {a} steps, hurt {b} steps");
    assert!(b as Real > 1.15 * a as Real, "hurt {b} steps, unhurt {a}");
}

#[test]
fn a_block_at_six_metres_a_second_hurts_the_near_shoulder_first_and_leaves_both_arms_on() {
    let (mut w, k, mut t) = hit(HUMAN, HUMAN_P, 6.0, 8);
    assert_eq!(t.hurt, [k.shoulders[1]]);
    run(&mut w, 360 - 8, &mut t);
    assert_eq!(t.hurt, [k.shoulders[1], k.shoulders[0], k.elbows[1]]);
    assert_eq!((t.lost, t.broken), (0, 0));
    assert!(!w.joint_dead.iter().any(|&d| d), "no joint is torn");
    assert!(t.hurt.iter().all(|&j| w.joint_hurt[j as usize]));
    assert!(walk_five(&mut w, &k).is_some(), "it gets up and walks 5 m");
}

#[test]
fn the_robot_loses_both_arms_in_sequence_at_fifteen_and_keeps_them_at_six() {
    let (w6, k6, t6) = hit(ROBOT, ROBOT_P, 6.0, 360);
    println!("robot at 6 m/s: hurt {:?} lost {}", t6.hurt, t6.lost);
    assert_eq!((t6.hurt.len(), t6.lost, t6.broken), (0, 0, 0));
    for hand in k6.hands {
        assert_eq!(w6.node_vessel(hand), w6.node_vessel(k6.torso[0]));
    }

    // The shoulders tear 40 and 58 steps after launch. Check the split between them too.
    let (mut w, k, mut t) = hit(ROBOT, ROBOT_P, 15.0, 48);
    assert_eq!((t.lost, t.broken), (1, 1));
    assert_ne!(w.node_vessel(k.hands[0]), w.node_vessel(k.torso[0]));
    assert_eq!(w.node_vessel(k.hands[1]), w.node_vessel(k.torso[0]));

    run(&mut w, 360 - 48, &mut t);
    assert_eq!((t.lost, t.broken), (2, 2));
    for arm in 0..2 {
        assert!(w.joint_dead[k.shoulders[arm] as usize]);
        assert!(!w.joint_dead[k.elbows[arm] as usize]);
        assert_ne!(w.node_vessel(k.hands[arm]), w.node_vessel(k.torso[0]));
    }
}

fn scene(threads: u32, reload: bool) -> u64 {
    let mut w = flat_world();
    w.threads = threads;
    let a = walker(&mut w, Vec3::new(0.0, 3.0, 0.0), HUMAN);
    let b = walker(&mut w, Vec3::new(8.0, 0.0, 0.0), ROBOT);
    dress(&mut w, &a, HUMAN_P);
    dress(&mut w, &b, ROBOT_P);
    for t in 0..480 {
        if t == 120 {
            block(&mut w, Vec3::new(6.8, 1.2, 0.0), 15.0);
        }
        if reload && t == 200 {
            w = World::load(&w.save()).expect("the save loads");
            w.threads = threads;
        }
        step(&mut w);
    }
    assert!(all_legs_hurt(&w, &a));
    state_hash(&w)
}

#[test]
fn one_hash_on_every_thread_count_and_after_a_load() {
    let one = scene(1, false);
    assert_eq!(scene(1, false), one, "a repeat differs");
    assert_eq!(scene(2, false), one);
    assert_eq!(scene(8, false), one);
    assert_eq!(scene(1, true), one, "a save and load in the middle differs");
}

#[test]
fn bad_numbers_are_rejected() {
    let mut w = flat_world();
    let k = walker(&mut w, Vec3::ZERO, HUMAN);
    for (f, widen, weak) in [(0.0, 0.1, 0.5), (Real::NAN, 0.1, 0.5), (10.0, -0.1, 0.5), (10.0, 0.1, 1.5), (10.0, Real::INFINITY, 0.5)] {
        assert!(!w.set_joint_hurt(k.hips[0], f, widen, weak));
    }
    assert!(!w.set_joint_hurt(9999, 10.0, 0.1, 0.5));
    assert!(!w.set_character_damage(9999, 4.0, 6.0));
    assert!(!w.set_character_damage(k.ch, -1.0, 6.0));
    assert!(!w.set_character_damage(k.ch, 4.0, 0.0));
    assert!(w.set_joint_hurt(k.hips[0], Real::INFINITY, 0.0, 0.0));
    assert!(w.set_character_damage(k.ch, 4.0, Real::INFINITY));
}
