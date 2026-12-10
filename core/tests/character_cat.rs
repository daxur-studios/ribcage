//! Characters (plan 028, phase 28.3): the cat. Four two-part legs on the same gait as the
//! walkers, level with the ground under it, and feet-down out of the air.
//!
//! `src/parts/cat.ts` builds the same cat; keep the numbers in step.

use beam_core::event::{EVENT_CHARACTER_FELL, EVENT_FOOTSTEP};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::teleport::move_quat;
use beam_core::terrain::Terrain;
use beam_core::world::World;

const FOOT_R: Real = 0.025;
const KNEE_Y: Real = 0.145;
const HIP_Y: Real = 0.265;
const TOP_Y: Real = 0.385;
/// A leg's offset from the middle: sideways and along.
const LEG_X: Real = 0.08;
const LEG_Z: Real = 0.17;
const HALF_W: Real = 0.065;
const HALF_L: Real = 0.2;
const HOVER_SHARE: Real = 1.02;

const TORSO_KG: Real = 3.0;
const THIGH_KG: Real = 0.35;
const SHIN_KG: Real = 0.25;

const CAP_TWIST: Real = 40.0;
const CAP_HOVER: Real = 150.0;
const CAP_PUSH: Real = 80.0;
const AIR_CAP: Real = 20.0;
const HIP_AMP: Real = 0.5;
const KNEE_AMP: Real = 1.2;
const STRIDE: Real = 0.5;
const SERVO_CAP: Real = 15.0;
const SERVO_RATE: Real = 14.0;
/// Trot: diagonal pairs together. Legs in the order front left, front right, hind left, hind right.
const OFFSETS: [Real; 4] = [0.0, 0.5, 0.5, 0.0];

struct Cat {
    torso: Vec<u32>,
    feet: Vec<u32>,
    ch: u32,
    all: Vec<u32>,
}

fn node(w: &mut World, p: Vec3, kg: Real, r: Real, seg: u32) -> u32 {
    let n = w.add_node(p, 1.0 / kg, r).index;
    assert!(w.assign_node_segment(n, seg));
    n
}

/// Builds a cat standing with the middle of its feet at `at` (on the ground), facing +z.
fn cat(w: &mut World, at: Vec3) -> Cat {
    let seg = |w: &mut World| w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    let st = seg(w);
    let sth: Vec<u32> = (0..4).map(|_| seg(w)).collect();
    let ssh: Vec<u32> = (0..4).map(|_| seg(w)).collect();
    let mut torso = Vec::new();
    for k in 0..8 {
        let x = if k & 1 != 0 { HALF_W } else { -HALF_W };
        let y = if k & 2 != 0 { TOP_Y } else { HIP_Y };
        let z = if k & 4 != 0 { HALF_L } else { -HALF_L };
        torso.push(node(w, at + Vec3::new(x, y, z), TORSO_KG / 8.0, 0.02, st));
    }
    let legs: [(Real, Real); 4] = [(LEG_X, LEG_Z), (-LEG_X, LEG_Z), (LEG_X, -LEG_Z), (-LEG_X, -LEG_Z)];
    // Feet: two nodes per paw, contiguous in leg order, part of the lower leg.
    let mut feet = Vec::new();
    for (leg, &(x, z)) in legs.iter().enumerate() {
        for side in [-0.02, 0.02] {
            feet.push(node(w, at + Vec3::new(x + side, FOOT_R, z), SHIN_KG / 4.0, FOOT_R, ssh[leg]));
        }
    }
    let mut all = Vec::new();
    let mut triple = |w: &mut World, x: Real, y: Real, z: Real, flip: bool, seg: u32, kg: Real| -> [u32; 3] {
        let (a, b) = if flip { (x + 0.025, x - 0.025) } else { (x - 0.025, x + 0.025) };
        let t = [
            node(w, at + Vec3::new(a, y, z), kg, 0.012, seg),
            node(w, at + Vec3::new(b, y, z), kg, 0.012, seg),
            node(w, at + Vec3::new(x, y, z + 0.04), kg, 0.012, seg),
        ];
        all.extend(t);
        t
    };
    let mut joints = Vec::new();
    for (leg, &(x, z)) in legs.iter().enumerate() {
        // A front leg's elbow points back, a hind leg's knee forward.
        let front = leg < 2;
        let ta = triple(w, x, HIP_Y, z, true, st, 0.02);
        let hb = triple(w, x, HIP_Y, z, true, sth[leg], THIGH_KG / 6.0);
        let ka = triple(w, x, KNEE_Y, z, front, sth[leg], THIGH_KG / 6.0);
        let kb = triple(w, x, KNEE_Y, z, front, ssh[leg], SHIN_KG / 6.0);
        joints.push((ta, hb, ka, kb));
    }
    let mut segs = vec![st];
    segs.extend(&sth);
    segs.extend(&ssh);
    for s in segs {
        w.make_rigid(&[s]).expect("a cat part is not degenerate");
    }
    let hip = ((TOP_Y + HIP_Y) / 2.0 - FOOT_R) * HOVER_SHARE;
    let ch = w
        .add_character(torso[0], feet[0], 8, hip, CAP_TWIST, CAP_HOVER, CAP_PUSH, 1.0471975511965976)
        .expect("character");
    assert!(w.set_character_balance(ch, true, AIR_CAP));
    assert!(w.set_character_gait(ch, HIP_AMP, KNEE_AMP, STRIDE, SERVO_CAP, SERVO_RATE));
    for (leg, (ta, hb, ka, kb)) in joints.iter().enumerate() {
        let hj = w.add_joint([ta[0], ta[1], ta[2], hb[0], hb[1], hb[2]], -1.2, 1.2).expect("hip");
        let kj = w.add_joint([ka[0], ka[1], ka[2], kb[0], kb[1], kb[2]], -0.05, 2.2).expect("knee");
        assert!(w.add_character_leg(ch, hj, kj, None, OFFSETS[leg]));
    }
    all.extend(&torso);
    all.extend(&feet);
    Cat { torso, feet, ch, all }
}

fn centre(w: &World, c: &Cat) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &n in &c.torso {
        p = p + w.pos[n as usize];
    }
    p / 8.0
}

/// The torso's own up and forward axes in the world.
fn axes(w: &World, c: &Cat) -> (Vec3, Vec3) {
    let p = |k: usize| w.pos[c.torso[k] as usize];
    let up = p(2) - p(0);
    let fwd = p(4) - p(0);
    (up / up.length(), fwd / fwd.length())
}

/// Degrees between the torso's up axis and `to`.
fn off(w: &World, c: &Cat, to: Vec3) -> Real {
    (axes(w, c).0.dot(to) / to.length()).clamp(-1.0, 1.0).acos().to_degrees()
}

/// The lowest paw and the lowest part of the body over the flat ground.
fn lowest(w: &World, c: &Cat) -> (Real, Real) {
    let low = |ns: &[u32]| ns.iter().map(|&n| w.pos[n as usize].y).fold(Real::MAX, Real::min);
    (low(&c.feet), low(&c.torso))
}

fn flat_world() -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.8));
    w
}

fn settle(w: &mut World) {
    for _ in 0..120 {
        step(w);
    }
}

fn fell(w: &World) -> usize {
    w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count()
}

fn steer(c: Vec3) -> Vec3 {
    Vec3::new((-0.3 * c.x).clamp(-0.4, 0.4), 0.0, 1.0)
}

#[test]
fn walks_turns_and_stops() {
    let mut w = flat_world();
    let c = cat(&mut w, Vec3::ZERO);
    settle(&mut w);
    println!("standing: y {:.3}, tilt {:.1}", centre(&w, &c).y, off(&w, &c, Vec3::new(0.0, 1.0, 0.0)));
    let (mut steps, mut falls) = (0, 0);
    let mut legs = [0u32; 4];
    while centre(&w, &c).z < 10.0 && steps < 60 * 20 {
        if steps % 10 == 0 {
            w.set_character_move(c.ch, steer(centre(&w, &c)), 1.0);
        }
        if steps % 120 == 0 {
            let p = centre(&w, &c);
            println!("t {} z {:.2} x {:.2} y {:.3} tilt {:.1}", steps / 60, p.z, p.x, p.y, off(&w, &c, Vec3::new(0.0, 1.0, 0.0)));
        }
        step(&mut w);
        falls += fell(&w);
        for e in w.events.iter().filter(|e| e.kind == EVENT_FOOTSTEP) {
            legs[e.value as usize] += 1;
        }
        steps += 1;
    }
    let p = centre(&w, &c);
    println!("z {:.2} x {:.2} in {:.1} s, footsteps {legs:?}", p.z, p.x, steps as f32 / 60.0);
    assert_eq!(falls, 0);
    assert!(p.z >= 10.0, "did not reach 10 m in 20 s");
    assert!(p.x.abs() < 0.5, "ended {:.2} m off the line", p.x);
    assert!(legs.iter().all(|&n| n > 5), "a leg did not step: {legs:?}");

    w.set_character_move(c.ch, Vec3::new(1.0, 0.0, 0.0), 1.0);
    for _ in 0..180 {
        step(&mut w);
        falls += fell(&w);
    }
    let a = centre(&w, &c);
    for _ in 0..120 {
        step(&mut w);
        falls += fell(&w);
    }
    let d = centre(&w, &c) - a;
    let ang = d.z.atan2(d.x).to_degrees();
    println!("after the turn the track runs {ang:.1} deg from +x");
    assert!(ang.abs() < 20.0, "still {ang:.1} deg off +x 3 s after the turn");

    w.set_character_move(c.ch, Vec3::new(1.0, 0.0, 0.0), 0.0);
    let a = centre(&w, &c);
    for _ in 0..180 {
        step(&mut w);
    }
    let b = centre(&w, &c);
    for _ in 0..180 {
        step(&mut w);
    }
    let d = centre(&w, &c);
    println!("stopped {:.2} m on, then drifted {:.3} m", (b - a).length(), (d - b).length());
    assert!((b - a).length() < 0.5);
    assert!((d - b).length() < 0.05);
    assert_eq!(falls, 0);
    assert_eq!(w.chars[0].state, 0);
}

/// A fixed value in [0, 1) for a seed and a slot.
fn noise(seed: u32, k: u32) -> Real {
    let mut x = seed.wrapping_mul(374_761_393) ^ k.wrapping_mul(668_265_263) ^ 0x9e37_79b9;
    x = (x ^ (x >> 13)).wrapping_mul(1_274_126_177);
    ((x ^ (x >> 16)) % 1000) as Real / 1000.0
}

/// A seeded spin of up to `most` rad/s about a seeded axis.
fn spin_of(seed: u32, most: Real) -> Vec3 {
    let a = Vec3::new(noise(seed, 0) - 0.5, noise(seed, 1) - 0.5, noise(seed, 2) - 0.5);
    a / a.length().max(1.0e-3) * (most * (0.25 + 0.75 * noise(seed, 3)))
}

/// Turns the whole cat by the rotation vector `rot`, lifts it by `up`, and gives it the velocity
/// `vel` and the spin `omega` about its centre. By hand: with no beams a walker is not one vessel,
/// so `move_vessel` cannot move it.
fn throw(w: &mut World, c: &Cat, up: Real, rot: Vec3, vel: Vec3, omega: Vec3) {
    let pivot = centre(w, c);
    let q = move_quat(rot);
    let shift = Vec3::new(0.0, up, 0.0);
    let point = |p: Vec3| q.rotate(p - pivot) + pivot + shift;
    let mut bodies: Vec<u32> = c.all.iter().map(|&n| w.node_body[n as usize]).collect();
    bodies.sort_unstable();
    bodies.dedup();
    for &n in &c.all {
        w.pos[n as usize] = point(w.pos[n as usize]);
    }
    let mid = centre(w, c);
    for b in bodies {
        let b = b as usize;
        w.body_centre[b] = point(w.body_centre[b]);
        w.body_prev_centre[b] = w.body_centre[b];
        w.body_rot[b] = q.mul(w.body_rot[b]).normalize();
        w.body_prev_rot[b] = w.body_rot[b];
        w.body_omega[b] = omega;
        w.body_vel[b] = vel + omega.cross(w.body_centre[b] - mid);
    }
    for &n in &c.all {
        w.vel[n as usize] = vel + omega.cross(w.pos[n as usize] - mid);
    }
}

/// Runs a thrown cat until a while after it first touches the ground. Returns the tilt at the
/// first touch, whether a paw touched before the body, the falls, and the final tilt.
fn land(w: &mut World, c: &Cat) -> (Real, bool, usize, Real) {
    let up = Vec3::new(0.0, 1.0, 0.0);
    let mut touch: Option<(Real, bool)> = None;
    let mut falls = 0;
    let mut after = 0;
    for _ in 0..60 * 8 {
        step(w);
        falls += fell(w);
        if touch.is_none() {
            let (paw, body) = lowest(w, c);
            if paw < FOOT_R + 0.01 || body < 0.03 {
                touch = Some((off(w, c, up), paw - FOOT_R < body - 0.02));
            }
        } else {
            after += 1;
            if after >= 180 {
                break;
            }
        }
    }
    let (tilt, paws) = touch.expect("it came down");
    (tilt, paws, falls, off(w, c, up))
}

#[test]
fn lands_on_its_feet_dropped_upside_down() {
    let mut good = 0;
    let mut worst: Real = 0.0;
    for seed in 0..20 {
        let mut w = flat_world();
        let c = cat(&mut w, Vec3::ZERO);
        settle(&mut w);
        let roll = Vec3::new(0.0, 0.0, 3.14159);
        throw(&mut w, &c, 2.0, roll, Vec3::ZERO, spin_of(seed, 6.0));
        let (tilt, paws, falls, last) = land(&mut w, &c);
        let ok = paws && tilt < 30.0 && falls == 0 && last < 10.0 && w.chars[0].state == 0;
        println!("drop {seed}: touch tilt {tilt:.1} paws first {paws} falls {falls} end tilt {last:.1} {}", if ok { "" } else { "FAILED" });
        good += u32::from(ok);
        worst = worst.max(tilt);
    }
    println!("dropped upside down: {good} of 20 on its feet, worst touch tilt {worst:.1}");
    assert_eq!(good, 20);
}

#[test]
fn lands_on_its_feet_thrown_from_twenty_metres() {
    let mut good = 0;
    let mut worst: Real = 0.0;
    for seed in 0..20 {
        let mut w = flat_world();
        let c = cat(&mut w, Vec3::ZERO);
        settle(&mut w);
        let a = noise(seed, 7) * 6.2831;
        let vel = Vec3::new(5.0 * a.cos(), 0.0, 5.0 * a.sin());
        let rot = spin_of(seed + 100, 3.0);
        throw(&mut w, &c, 20.0, rot, vel, spin_of(seed + 200, 8.0));
        let (tilt, paws, falls, last) = land(&mut w, &c);
        let ok = paws && tilt < 30.0 && falls == 0 && last < 10.0 && w.chars[0].state == 0;
        println!("throw {seed}: touch tilt {tilt:.1} paws first {paws} falls {falls} end tilt {last:.1} {}", if ok { "" } else { "FAILED" });
        good += u32::from(ok);
        worst = worst.max(tilt);
    }
    println!("thrown from 20 m: {good} of 20 on its feet, worst touch tilt {worst:.1}");
    assert_eq!(good, 20);
}

/// Ground rising at `degrees` toward +z, one metre cells, with its ground normal.
fn slope_world(degrees: Real) -> (World, Vec3) {
    let (nx, nz) = (20u32, 40u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -20.0, 1.0, 0.8);
    let s = degrees.to_radians().tan();
    for j in 0..nz {
        for i in 0..nx {
            t.heights[(i + j * nx) as usize] = (-20.0 + j as Real) * s;
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    let n = Vec3::new(0.0, 1.0, -s);
    (w, n / n.length())
}

#[test]
fn stands_level_on_a_twenty_degree_slope() {
    for (name, across) in [("facing uphill", false), ("across the slope", true)] {
        let (mut w, normal) = slope_world(20.0);
        let c = cat(&mut w, Vec3::new(0.0, 0.12, 0.0));
        if across {
            w.set_character_move(c.ch, Vec3::new(1.0, 0.0, 0.0), 0.0);
        }
        for _ in 0..300 {
            step(&mut w);
        }
        let a = centre(&w, &c);
        for _ in 0..300 {
            step(&mut w);
        }
        let moved = centre(&w, &c) - a;
        let drift = moved.length();
        let tilt = off(&w, &c, normal);
        println!("{name}: {tilt:.1} deg off the ground's normal, drifted {drift:.3} m in 5 s, state {}", w.chars[0].state);
        assert!(tilt < 5.0, "{name}: {tilt:.1} deg off level with the slope");
        assert!(drift < 0.1, "{name}: slid {drift:.3} m");
        assert_eq!(w.chars[0].state, 0);
    }
}

/// The WebAssembly test (test/character.test.ts) runs this walk and must reach the same hash.
const WALK_HASH: u64 = 0x618e_6957_4668_12f5;

#[test]
fn the_walk_has_the_pinned_hash() {
    let mut w = flat_world();
    let c = cat(&mut w, Vec3::ZERO);
    settle(&mut w);
    w.set_character_move(c.ch, Vec3::new(0.0, 0.0, 1.0), 1.0);
    for _ in 0..480 {
        step(&mut w);
    }
    let h = state_hash(&w);
    println!("walk hash {h:#018x}");
    assert_eq!(h, WALK_HASH);
}

#[test]
fn one_hash_on_every_thread_count() {
    let run = |threads: u32| -> u64 {
        let mut w = flat_world();
        w.threads = threads;
        let a = cat(&mut w, Vec3::ZERO);
        let b = cat(&mut w, Vec3::new(3.0, 0.0, 0.0));
        for t in 0..600 {
            if t == 120 {
                w.set_character_move(a.ch, Vec3::new(0.0, 0.0, 1.0), 1.0);
                throw(&mut w, &b, 2.0, Vec3::new(0.0, 0.0, 3.14159), Vec3::ZERO, spin_of(3, 6.0));
            }
            if t == 400 {
                w.set_character_move(a.ch, Vec3::new(1.0, 0.0, 0.0), 1.0);
            }
            step(&mut w);
        }
        state_hash(&w)
    };
    let one = run(1);
    assert_eq!(run(1), one, "a repeat differs");
    assert_eq!(run(2), one);
    assert_eq!(run(8), one);
}

/// Turned over as the preview page's "Knock down" does it: every fall it reports is followed by a
/// stood-up report, also when it rights itself out of the air.
#[test]
fn knocked_over_reports_standing_again() {
    for side in [Vec3::new(1.0, 0.0, 0.0), Vec3::new(-1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0), Vec3::new(0.0, 0.0, -1.0)] {
        let mut w = flat_world();
        let c = cat(&mut w, Vec3::ZERO);
        settle(&mut w);
        let (mut falls, mut stood) = (0, 0);
        for i in 0..900 {
            if i < 40 && falls == 0 {
                for (k, &n) in c.torso.iter().enumerate() {
                    let sign: Real = if k & 2 != 0 { 300.0 } else { -300.0 };
                    w.add_force(n, side * sign);
                }
            }
            step(&mut w);
            falls += fell(&w);
            stood += w.events.iter().filter(|e| e.kind == beam_core::event::EVENT_CHARACTER_STOOD).count();
        }
        println!("pushed ({}, {}): {falls} falls, {stood} stood, state {}", side.x, side.z, w.chars[0].state);
        assert!(falls > 0, "the cat did not fall");
        assert_eq!(w.chars[0].state, 0, "the cat did not get up");
        assert_eq!(stood, falls);
    }
}
