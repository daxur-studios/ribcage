//! The human and robot walker builder shared by the character tests (plan 028).
#![allow(dead_code)]

use beam_core::real::{Real, Vec3};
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
pub const HEAD_Y: Real = 1.69;
const HEAD_R: Real = 0.11;
pub const SHOULDER_Y: Real = 1.46;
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

