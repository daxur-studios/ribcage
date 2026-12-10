//! Characters (plan 028, phase 28.2): a human and a robot built of a torso, two thighs and two
//! shins on hinges walk where they are told, turn, climb, stop and send footsteps.

use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::terrain::Terrain;
use beam_core::world::World;

pub const JOINT_SERVO: u32 = 1;

/// One built walker: its nodes, joints and character number.
pub struct Walker {
    pub torso: Vec<u32>,
    pub feet: Vec<u32>,
    pub hips: [u32; 2],
    pub knees: [u32; 2],
    pub ankles: [u32; 2],
    pub head: u32,
    pub shoulders: [u32; 2],
    pub elbows: [u32; 2],
    pub hands: [u32; 2],
    pub ch: u32,
    pub all: Vec<u32>,
}

/// Body style: the human is lighter and rounder, the robot heavier, stiffer and squarer.
#[derive(Clone, Copy)]
pub struct Style {
    pub torso_kg: Real,
    pub thigh_kg: Real,
    pub shin_kg: Real,
    pub half_w: Real,
    pub leg_x: Real,
    pub cap: Real,
    pub hip_amp: Real,
    pub knee_amp: Real,
    pub stride: Real,
    pub rate: Real,
}

pub const HUMAN: Style = Style {
    torso_kg: 46.0,
    thigh_kg: 8.0,
    shin_kg: 4.0,
    half_w: 0.2,
    leg_x: 0.12,
    cap: 1500.0,
    hip_amp: 0.72,
    knee_amp: 1.5,
    stride: 1.55,
    rate: 8.0,
};

pub const ROBOT: Style = Style {
    torso_kg: 90.0,
    thigh_kg: 14.0,
    shin_kg: 8.0,
    half_w: 0.25,
    leg_x: 0.16,
    cap: 6000.0,
    hip_amp: 0.7,
    knee_amp: 1.5,
    stride: 1.95,
    rate: 8.0,
};

const FOOT_R: Real = 0.04;
/// How far the toe reaches ahead of the shin, and how much higher than the heel it sits: a long
/// flat toe dips into the ground as the knee bends.
const TOE_Z: Real = 0.14;
const TOE_UP: Real = 0.02;
/// The hover height as a share of the straight-leg reach: a little over it, so the swinging leg has room.
const HOVER_SHARE: Real = 1.03;
const KNEE_Y: Real = 0.49;
const ANKLE_Y: Real = 0.1;
const HIP_Y: Real = 0.94;
const TOP_Y: Real = 1.54;
/// Head and arms: their share of `torso_kg`, which stays the whole upper body's mass.
const HEAD_SHARE: Real = 0.11;
const UPPER_ARM_SHARE: Real = 0.045;
const FOREARM_SHARE: Real = 0.035;
const HEAD_Y: Real = 1.69;
const HEAD_R: Real = 0.11;
const SHOULDER_Y: Real = 1.46;
const ELBOW_Y: Real = 1.16;
const HAND_Y: Real = 0.86;
const HAND_R: Real = 0.045;
/// How far an arm hangs outside the torso's side.
const ARM_OUT: Real = 0.08;

fn node(w: &mut World, p: Vec3, kg: Real, r: Real, seg: u32) -> u32 {
    let n = w.add_node(p, 1.0 / kg, r).index;
    assert!(w.assign_node_segment(n, seg));
    n
}

/// Builds a walker standing with its feet's midpoint at `at` (on the ground), facing +z.
pub fn walker(w: &mut World, at: Vec3, s: Style) -> Walker {
    let seg = |w: &mut World| w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    let (st, sth, ssh) = (seg(w), [seg(w), seg(w)], [seg(w), seg(w)]);
    let sf = [seg(w), seg(w)];
    let (sua, sfa) = ([seg(w), seg(w)], [seg(w), seg(w)]);
    let head_kg = s.torso_kg * HEAD_SHARE;
    let upper_kg = s.torso_kg * UPPER_ARM_SHARE;
    let fore_kg = s.torso_kg * FOREARM_SHARE;
    let trunk_kg = s.torso_kg - head_kg - 2.0 * (upper_kg + fore_kg);
    let mut all = Vec::new();
    // Torso: eight corners.
    let mut torso = Vec::new();
    for k in 0..8 {
        let x = if k & 1 != 0 { s.half_w } else { -s.half_w };
        let y = if k & 2 != 0 { TOP_Y } else { HIP_Y };
        let z = if k & 4 != 0 { 0.12 } else { -0.12 };
        torso.push(node(w, at + Vec3::new(x, y, z), trunk_kg / 8.0, 0.03, st));
    }
    // Feet: four nodes per foot, contiguous.
    let mut feet = Vec::new();
    let lx = [s.leg_x, -s.leg_x];
    for leg in 0..2 {
        for k in 0..4 {
            let x = lx[leg] + if k & 1 != 0 { 0.05 } else { -0.05 };
            let z = if k & 2 != 0 { TOE_Z } else { -0.07 };
            let y = FOOT_R + if k & 2 != 0 { TOE_UP } else { 0.0 };
            feet.push(node(w, at + Vec3::new(x, y, z), s.shin_kg / 16.0, FOOT_R, sf[leg]));
        }
    }
    let mut hips = [0u32; 2];
    let mut knees = [0u32; 2];
    let mut ankles = [0u32; 2];
    let triple = |w: &mut World, x: Real, y: Real, flip: bool, seg: u32, kg: Real| -> [u32; 3] {
        let (a, b) = if flip { (x + 0.06, x - 0.06) } else { (x - 0.06, x + 0.06) };
        [
            node(w, at + Vec3::new(a, y, 0.0), kg, 0.02, seg),
            node(w, at + Vec3::new(b, y, 0.0), kg, 0.02, seg),
            node(w, at + Vec3::new(x, y, 0.1), kg, 0.02, seg),
        ]
    };
    let mut joints = Vec::new();
    for leg in 0..2 {
        let x = lx[leg];
        let ta = triple(w, x, HIP_Y, true, st, 0.1);
        let hb = triple(w, x, HIP_Y, true, sth[leg], s.thigh_kg / 6.0);
        let ka = triple(w, x, KNEE_Y, false, sth[leg], s.thigh_kg / 6.0);
        let kb = triple(w, x, KNEE_Y, false, ssh[leg], s.shin_kg / 6.0);
        let aa = triple(w, x, ANKLE_Y, false, ssh[leg], s.shin_kg / 12.0);
        let ab = triple(w, x, ANKLE_Y, false, sf[leg], s.shin_kg / 12.0);
        joints.push((ta, hb, ka, kb, aa, ab));
        for n in ta.iter().chain(&hb).chain(&ka).chain(&kb).chain(&aa).chain(&ab) {
            all.push(*n);
        }
    }
    // The head is welded to the torso.
    let head = node(w, at + Vec3::new(0.0, HEAD_Y, 0.0), head_kg, HEAD_R, st);
    all.push(head);
    // Arms hang free: a shoulder and an elbow hinge, no servo.
    let mut arms = Vec::new();
    let mut hands = [0u32; 2];
    for arm in 0..2 {
        let side: Real = if arm == 0 { 1.0 } else { -1.0 };
        let x = side * (s.half_w + ARM_OUT);
        let ta = triple(w, x, SHOULDER_Y, true, st, 0.1);
        let ub = triple(w, x, SHOULDER_Y, true, sua[arm], upper_kg / 6.0);
        let ea = triple(w, x, ELBOW_Y, true, sua[arm], upper_kg / 6.0);
        let fb = triple(w, x, ELBOW_Y, true, sfa[arm], fore_kg / 6.0);
        hands[arm] = node(w, at + Vec3::new(x, HAND_Y, 0.0), fore_kg / 2.0, HAND_R, sfa[arm]);
        for n in ta.iter().chain(&ub).chain(&ea).chain(&fb) {
            all.push(*n);
        }
        all.push(hands[arm]);
        arms.push((ta, ub, ea, fb));
    }
    let mut segs = vec![st];
    segs.extend(sth);
    segs.extend(ssh);
    segs.extend(sf);
    segs.extend(sua);
    segs.extend(sfa);
    for s in segs {
        w.make_rigid(&[s]).expect("a walker part is not degenerate");
    }
    for (leg, (ta, hb, ka, kb, aa, ab)) in joints.iter().enumerate() {
        hips[leg] = w
            .add_joint([ta[0], ta[1], ta[2], hb[0], hb[1], hb[2]], -1.0, 1.0)
            .expect("hip");
        knees[leg] = w
            .add_joint([ka[0], ka[1], ka[2], kb[0], kb[1], kb[2]], -0.05, 2.2)
            .expect("knee");
        ankles[leg] = w
            .add_joint([aa[0], aa[1], aa[2], ab[0], ab[1], ab[2]], -1.2, 1.2)
            .expect("ankle");
    }
    let mut shoulders = [0u32; 2];
    let mut elbows = [0u32; 2];
    for (arm, (ta, ub, ea, fb)) in arms.iter().enumerate() {
        shoulders[arm] = w
            .add_joint([ta[0], ta[1], ta[2], ub[0], ub[1], ub[2]], -2.0, 2.0)
            .expect("shoulder");
        elbows[arm] = w
            .add_joint([ea[0], ea[1], ea[2], fb[0], fb[1], fb[2]], -0.05, 2.2)
            .expect("elbow");
    }
    all.extend(&torso);
    all.extend(&feet);
    // The hover height: torso centre over the feet's centres.
    let mut c = Vec3::ZERO;
    for &n in &torso {
        c = c + w.pos[n as usize];
    }
    c = c / 8.0;
    // The head raises the torso body's centre, which is what the hover holds.
    let lift = head_kg * (HEAD_Y - (TOP_Y + HIP_Y) / 2.0) / (trunk_kg + head_kg);
    let hip = (c.y - FOOT_R - at.y) * HOVER_SHARE + lift;
    let ch = w
        .add_character(torso[0], feet[0], 8, hip, 3000.0 * s.torso_kg / 46.0, 1400.0 * s.torso_kg / 46.0, 1400.0 * s.torso_kg / 46.0, 1.0471975511965976)
        .expect("character");
    assert!(w.set_character_gait(ch, s.hip_amp, s.knee_amp, s.stride, s.cap, s.rate));
    for leg in 0..2 {
        assert!(w.add_character_leg(ch, hips[leg], knees[leg], Some(ankles[leg]), 0.5 * leg as Real));
    }
    Walker { torso, feet, hips, knees, ankles, head, shoulders, elbows, hands, ch, all }
}

pub fn centre(w: &World, k: &Walker) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &n in &k.torso {
        p = p + w.pos[n as usize];
    }
    p / 8.0
}

pub fn flat_world() -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.8));
    w
}

use beam_core::event::{EVENT_CHARACTER_FELL, EVENT_CHARACTER_STUCK, EVENT_FOOTSTEP};
use beam_core::sim::state_hash;

const STYLES: [(&str, Style); 2] = [("human", HUMAN), ("robot", ROBOT)];

/// A world with a ramp: flat to `z = 2`, then rising at 15 degrees, one metre cells.
fn ramp_world() -> World {
    let (nx, nz) = (20u32, 80u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -4.0, 1.0, 0.8);
    let slope = (15.0 as Real).to_radians().tan();
    for j in 0..nz {
        let z = -4.0 + j as Real;
        let h = (z - 2.0).max(0.0) * slope;
        for i in 0..nx {
            t.heights[(i + j * nx) as usize] = h;
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    w
}

fn settle(w: &mut World) {
    for _ in 0..120 {
        step(w);
    }
}

/// Heading that steers back onto the x = 0 line while going along +z.
fn steer(c: Vec3) -> Vec3 {
    Vec3::new((-0.3 * c.x).clamp(-0.4, 0.4), 0.0, 1.0)
}

fn fell(w: &World) -> usize {
    w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count()
}

#[test]
fn walks_twenty_metres_on_the_line() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        let mut falls = 0;
        let mut steps = 0;
        while centre(&w, &k).z < 20.0 && steps < 60 * 40 {
            if steps % 10 == 0 {
                w.set_character_move(k.ch, steer(centre(&w, &k)), 1.2);
            }
            step(&mut w);
            falls += fell(&w);
            steps += 1;
        }
        let c = centre(&w, &k);
        println!("{name}: z {:.2} x {:.2} after {:.1} s", c.z, c.x, steps as f32 / 60.0);
        assert_eq!(falls, 0, "{name} fell");
        assert!(c.z >= 20.0, "{name} did not reach 20 m in 40 s");
        assert!(c.x.abs() < 1.0, "{name} ended {:.2} m off the line", c.x);
    }
}

#[test]
fn turns_ninety_degrees_and_settles() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        for _ in 0..300 {
            step(&mut w);
        }
        w.set_character_move(k.ch, Vec3::new(1.0, 0.0, 0.0), 1.2);
        for _ in 0..180 {
            step(&mut w);
        }
        let a = centre(&w, &k);
        for _ in 0..120 {
            step(&mut w);
        }
        let b = centre(&w, &k);
        let d = b - a;
        let ang = d.z.atan2(d.x).to_degrees();
        println!("{name}: after the turn the track runs {ang:.1} deg from +x, {:.2} m", (d.x * d.x + d.z * d.z).sqrt());
        assert!(ang.abs() < 20.0, "{name} still heads {ang:.1} deg off +x 3 s after the turn");
        assert_eq!(w.chars[0].state, 0, "{name} fell in the turn");
    }
}

#[test]
fn climbs_a_fifteen_degree_slope() {
    for (name, s) in STYLES {
        let mut w = ramp_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        let y0 = centre(&w, &k).y;
        let mut steps = 0;
        while centre(&w, &k).z < 11.7 && steps < 60 * 120 {
            if steps % 300 == 0 {
                let c = centre(&w, &k);
                println!("{name} t={} z={:.2} y={:.2} x={:.2} st={}", steps / 60, c.z, c.y, c.x, w.chars[0].state);
            }
            if steps % 10 == 0 {
                w.set_character_move(k.ch, steer(centre(&w, &k)), 1.2);
            }
            step(&mut w);
            steps += 1;
        }
        let c = centre(&w, &k);
        println!("{name}: slope z {:.2} rose {:.2} in {:.1} s", c.z, c.y - y0, steps as f32 / 60.0);
        assert!(c.z >= 11.7, "{name} stalled on the slope at z {:.2}", c.z);
        assert!(c.y - y0 > 2.4, "{name} rose only {:.2} m", c.y - y0);
        assert_eq!(w.chars[0].state, 0, "{name} fell on the slope");
    }
}

#[test]
fn stops_within_a_metre_and_stands_still() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        for _ in 0..300 {
            step(&mut w);
        }
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 0.0);
        let a = centre(&w, &k);
        for _ in 0..180 {
            step(&mut w);
        }
        let b = centre(&w, &k);
        for _ in 0..180 {
            step(&mut w);
        }
        let c = centre(&w, &k);
        println!("{name}: stopped {:.2} m on, then drifted {:.3} m", (b - a).length(), (c - b).length());
        assert!((b - a).length() < 1.0, "{name} slid {:.2} m", (b - a).length());
        assert!((c - b).length() < 0.05, "{name} kept moving {:.3} m", (c - b).length());
        assert_eq!(w.chars[0].state, 0);
    }
}

#[test]
fn footsteps_alternate_left_and_right() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        let mut legs = Vec::new();
        for _ in 0..600 {
            step(&mut w);
            for e in w.events.iter().filter(|e| e.kind == EVENT_FOOTSTEP) {
                legs.push(e.value as u32);
            }
        }
        println!("{name}: {} footsteps", legs.len());
        assert!(legs.len() >= 8, "{name} made {} footsteps in 10 s", legs.len());
        for p in legs.windows(2) {
            assert_ne!(p[0], p[1], "{name} stepped twice with the same leg: {legs:?}");
        }
    }
}

#[test]
fn walker_at_a_wall_reports_stuck() {
    let (nx, nz) = (20u32, 40u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -4.0, 1.0, 0.8);
    for j in 0..nz {
        for i in 0..nx {
            t.heights[(i + j * nx) as usize] = if -4.0 + j as Real >= 4.0 { 3.0 } else { 0.0 };
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    let k = walker(&mut w, Vec3::ZERO, HUMAN);
    settle(&mut w);
    w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
    let mut stuck = 0;
    for _ in 0..900 {
        step(&mut w);
        stuck += w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_STUCK).count();
    }
    println!("stuck events: {stuck}, z {:.2}", centre(&w, &k).z);
    assert!(stuck >= 1, "a walker at a wall for 15 s should report stuck");
}

#[test]
fn one_hash_on_every_thread_count() {
    let run = |threads: u32| -> u64 {
        let mut w = flat_world();
        w.threads = threads;
        let a = walker(&mut w, Vec3::ZERO, HUMAN);
        let b = walker(&mut w, Vec3::new(6.0, 0.0, 0.0), ROBOT);
        for t in 0..900 {
            if t == 120 {
                w.set_character_move(a.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
                w.set_character_move(b.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
            }
            if t == 500 {
                w.set_character_move(a.ch, Vec3::new(1.0, 0.0, 0.0), 1.2);
                w.set_character_move(b.ch, Vec3::new(1.0, 0.0, 0.0), 0.0);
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

/// Height noise in [0, 1) from a grid cell: fixed, so every run walks the same ground.
fn noise(i: u32, j: u32) -> Real {
    let mut x = i.wrapping_mul(374_761_393) ^ j.wrapping_mul(668_265_263);
    x = (x ^ (x >> 13)).wrapping_mul(1_274_126_177);
    ((x ^ (x >> 16)) % 1000) as Real / 1000.0
}

/// Flat to `z = 1`, then either lumps (`rocks` false: every 0.5 m, up to `high`) or scattered
/// rocks (about one 0.25 m cell in seventeen, half to all of `high`).
fn broken_world(high: Real, rocks: bool) -> World {
    let cell: Real = if rocks { 0.25 } else { 0.5 };
    let (nx, nz) = ((20.0 / cell) as u32, (60.0 / cell) as u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -4.0, cell, 0.8);
    for j in 0..nz {
        for i in 0..nx {
            if -4.0 + j as Real * cell <= 1.0 {
                continue;
            }
            t.heights[(i + j * nx) as usize] = if !rocks {
                high * noise(i, j)
            } else if noise(i, j) > 0.94 {
                high * (0.5 + 0.5 * noise(j, i))
            } else {
                0.0
            };
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    w
}

#[test]
fn crosses_rough_ground_and_rocks() {
    for (name, s) in STYLES {
        for (ground, high, rocks) in [("rough", 0.1, false), ("very rough", 0.18, false), ("rocks", 0.2, true)] {
            let mut w = broken_world(high, rocks);
            let k = walker(&mut w, Vec3::ZERO, s);
            settle(&mut w);
            let mut falls = 0;
            for i in 0..900 {
                if i % 10 == 0 {
                    w.set_character_move(k.ch, steer(centre(&w, &k)), 1.2);
                }
                step(&mut w);
                falls += fell(&w);
            }
            let z = centre(&w, &k).z;
            println!("{name} on {ground}: z {z:.2} after 15 s, {falls} falls");
            assert_eq!(falls, 0, "{name} fell on {ground}");
            assert!(z > 12.0, "{name} only reached z {z:.2} on {ground}");
        }
    }
}

/// Turns the torso over as the preview page's "Knock down" does, until it falls; then waits.
#[test]
fn knocked_over_gets_up_again() {
    for (name, s) in STYLES {
        for side in [Vec3::new(1.0, 0.0, 0.0), Vec3::new(-1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0), Vec3::new(0.0, 0.0, -1.0)] {
            let mut w = flat_world();
            let k = walker(&mut w, Vec3::ZERO, s);
            settle(&mut w);
            let force = 1500.0 * s.torso_kg / 46.0;
            let mut down = false;
            for _ in 0..40 {
                for (i, &n) in k.torso.iter().enumerate() {
                    let sign: Real = if i & 2 != 0 { 1.0 } else { -1.0 };
                    w.add_force(n, side * (sign * force));
                }
                step(&mut w);
                if fell(&w) > 0 {
                    down = true;
                    break;
                }
            }
            let mut up = None;
            for i in 0..900 {
                step(&mut w);
                down |= fell(&w) > 0;
                if down && up.is_none() && w.chars[0].state == 0 {
                    up = Some(i);
                }
            }
            println!("{name} pushed ({}, {}): down {down}, up after {up:?} steps, state {}", side.x, side.z, w.chars[0].state);
            assert!(down, "{name} did not fall");
            assert_eq!(w.chars[0].state, 0, "{name} did not get up");
        }
    }
}

/// The head rides on top and the arms hang below the shoulders and swing while walking.
#[test]
fn head_stays_up_and_arms_swing() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        let head0 = w.pos[k.head as usize].y;
        assert!((head0 - HEAD_Y).abs() < 0.08, "{name} stands with its head at {head0:.2}");
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        let (mut near, mut far) = (Real::MAX, Real::MIN);
        let mut highest: Real = 0.0;
        for _ in 0..900 {
            step(&mut w);
            let reach = w.pos[k.hands[0] as usize].z - centre(&w, &k).z;
            near = near.min(reach);
            far = far.max(reach);
            highest = highest.max(w.pos[k.hands[0] as usize].y);
        }
        println!("{name}: head {head0:.2}, hand swings {near:.2} to {far:.2} m, highest {highest:.2} m");
        assert!(far - near > 0.05, "{name}'s arm does not move");
        assert!(highest < SHOULDER_Y, "{name}'s hand flew over its shoulder");
    }
}
