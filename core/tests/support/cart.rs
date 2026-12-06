//! The four-wheeled cart of the wheel tests (plan 014, phase 14.3): one rigid chassis and four
//! wheel bodies hinged to it, a rotor on every hinge, `CMD_ADD_WHEEL` on each hub. Shared by
//! `tests/wheel.rs` and the planet ground tests (plan 020, phase 20.4), which declare `mod parts`.
#![allow(dead_code)]

use beam_core::command::*;
use beam_core::joint::{JOINT_FREE, JOINT_ROTOR};
use beam_core::maths::{cos, sin};
use beam_core::real::{Real, Vec3};
use beam_core::world::World;

use crate::parts::{self, cmd, com, Counts};

pub const NONE: u32 = u32::MAX;
pub const G: Real = 9.81;
pub const PI: Real = std::f64::consts::PI as Real;
pub const RIM: usize = 24;
pub const RIM_R: Real = 0.4;
pub const NODE_R: Real = 0.05;
/// Rolling radius: the ring plus the node's own radius.
pub const ROLL_R: Real = RIM_R + NODE_R;
pub const WHEEL_MASS: Real = 20.0;
/// Friction of the rock the cart runs on (`parts::rock`).
pub const MU: Real = 0.8;
/// The service brake's torque cap per wheel in N·m: over the 160 N·m that holds a wheel at the
/// friction limit, under the several thousand that would pitch the cart over by the lock's own
/// reaction. A wheel still spinning down costs the first dozen steps of the stop.
pub const BRAKE: Real = 600.0;

/// What a cart is made of and how its wheels behave.
#[derive(Clone, Copy)]
pub struct Opts {
    /// `CMD_ADD_WHEEL` on each wheel; off, the wheel is the plain ring of nodes.
    pub wheels: bool,
    /// Chassis mass in kilograms (the boxes and the axle stubs together).
    pub chassis: Real,
    /// Footprint radius on soft ground, rolling resistance, grips along and across.
    pub patch: Real,
    pub crr: Real,
    pub grip: (Real, Real),
}

pub const OPTS: Opts = Opts { wheels: true, chassis: 160.0, patch: 0.12, crr: 0.012, grip: (1.0, 1.0) };

/// Indices of one cart's parts.
pub struct Cart {
    /// Per wheel: rim nodes then the two hub nodes.
    pub wheels: Vec<Vec<u32>>,
    pub chassis: Vec<u32>,
    pub joints: Vec<u32>,
    pub mass: Real,
}

impl Cart {
    pub fn hub(&self, w: &World, k: usize) -> Vec3 {
        let ids = &self.wheels[k];
        (w.pos[ids[RIM] as usize] + w.pos[ids[RIM + 1] as usize]) * 0.5
    }
    pub fn nodes(&self) -> Vec<u32> {
        let mut all = self.chassis.clone();
        for k in &self.wheels {
            all.extend(k);
        }
        all
    }
    /// Centre-of-mass velocity of the whole cart.
    pub fn velocity(&self, w: &World) -> Vec3 {
        com(w, &self.nodes()).1
    }
    pub fn centre(&self, w: &World) -> Vec3 {
        com(w, &self.nodes()).0
    }
    /// Spin of wheel `k` about its axle as a speed at the rolling radius: the rim's speed about the hub.
    pub fn spin_speed(&self, w: &World, k: usize) -> Real {
        let ids = &self.wheels[k];
        let hub = (w.vel[ids[RIM] as usize] + w.vel[ids[RIM + 1] as usize]) * 0.5;
        (w.vel[ids[0] as usize] - hub).length() / RIM_R * ROLL_R
    }
    /// A rotor on every wheel: speed (rad/s, positive rolls toward +x) and torque cap.
    pub fn drive(&self, w: &mut World, speed: Real, cap: Real) {
        for &j in &self.joints {
            // The rotor's positive sense turns the wheel about +z: rolling toward +x needs −z.
            assert!(w.set_joint_target(j, JOINT_ROTOR, -speed / ROLL_R, 0.0, cap));
        }
    }
    pub fn free(&self, w: &mut World) {
        for &j in &self.joints {
            assert!(w.set_joint_target(j, JOINT_FREE, 0.0, 0.0, 0.0));
        }
    }
    /// Gives every node of the cart one velocity.
    pub fn launch(&self, w: &mut World, v: Vec3) {
        for n in self.nodes() {
            w.vel[n as usize] = v;
        }
        for b in 0..w.body_vel.len() {
            w.body_vel[b] = v;
        }
    }
}

/// The commands of one cart centred over `at` (hub height `ROLL_R` above that), numbered after
/// `base`, its whole build turned about z by the angle whose cosine and sine are `tilt`.
pub fn cart_cmds(base: Counts, at: Vec3, tilt: (Real, Real), o: Opts) -> (Vec<Command>, Cart) {
    let (tc, ts) = tilt;
    cart_cmds_mapped(base, &|p: Vec3| at + Vec3::new(p.x * tc - p.y * ts, p.x * ts + p.y * tc, p.z), o)
}

/// The same cart with every build point `p` (cart centred over the origin, ground at y = 0) placed
/// at `turn(p)`: a rigid map, so a cart can be built already standing on curved ground.
pub fn cart_cmds_mapped(base: Counts, turn: &dyn Fn(Vec3) -> Vec3, o: Opts) -> (Vec<Command>, Cart) {
    let mut out = Vec::new();
    let mut node = base.nodes;
    let mut seg = base.segments;
    let mut add_node = |out: &mut Vec<Command>, p: Vec3, inv: Real| {
        let q = turn(p);
        out.push(cmd(CMD_ADD_NODE, 0, 0, &[q.x, q.y, q.z, inv, NODE_R]));
        node += 1;
        node - 1
    };
    let mut chassis = Vec::new();
    let mut wheels = Vec::new();
    let mut joints = Vec::new();
    let seg_c = seg;
    seg += 1;
    out.push(cmd(CMD_ADD_SEGMENT, NONE, 0, &[0.01, 1e-5]));
    // The chassis box, 2.0 × 0.2 × 0.6, low between the wheels (centre of mass 0.55 m up on a 1.6 m wheelbase and 1.4 m track, so it brakes and slides without tipping): 112 kg of it on the corners.
    let hy = ROLL_R + 0.1;
    let box_inv = 8.0 / (o.chassis * 0.7);
    for k in 0..8 {
        let p = Vec3::new(if k & 1 != 0 { 1.0 } else { -1.0 }, hy + if k & 2 != 0 { 0.1 } else { -0.1 }, if k & 4 != 0 { 0.3 } else { -0.3 });
        chassis.push(add_node(&mut out, p, box_inv));
    }
    // Wheel hubs at x = ±0.8, z = ±0.7 (axle 0.3 long); the chassis side's axle and reference nodes
    // sit where the wheel's will, 48 kg of them in all.
    let axle_inv = 12.0 / (o.chassis * 0.3);
    let mut stubs = Vec::new();
    for (sx, sz) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
        let hub = Vec3::new(0.8 * sx, ROLL_R, 0.7 * sz);
        let a0 = add_node(&mut out, hub + Vec3::new(0.0, 0.0, -0.15), axle_inv);
        let a1 = add_node(&mut out, hub + Vec3::new(0.0, 0.0, 0.15), axle_inv);
        let ar = add_node(&mut out, hub + Vec3::new(0.0, 0.3, 0.0), axle_inv);
        chassis.extend([a0, a1, ar]);
        stubs.push((hub, a0, a1, ar));
    }
    for &n in &chassis {
        out.push(cmd(CMD_SET_NODE_SEGMENT, n, seg_c, &[]));
    }
    out.push(cmd(CMD_MAKE_RIGID, seg_c, NONE, &[]));
    let half = PI / RIM as Real;
    for (hub, a0, a1, ar) in stubs {
        let s = seg;
        seg += 1;
        out.push(cmd(CMD_ADD_SEGMENT, NONE, 0, &[0.01, 1e-5]));
        let mut ids = Vec::new();
        for k in 0..RIM {
            let ang = 2.0 * PI * k as Real / RIM as Real + half;
            let p = hub + Vec3::new(RIM_R * cos(ang), RIM_R * sin(ang), 0.0);
            ids.push(add_node(&mut out, p, RIM as Real / (0.8 * WHEEL_MASS)));
        }
        ids.push(add_node(&mut out, hub + Vec3::new(0.0, 0.0, -0.15), 1.0 / (0.1 * WHEEL_MASS)));
        ids.push(add_node(&mut out, hub + Vec3::new(0.0, 0.0, 0.15), 1.0 / (0.1 * WHEEL_MASS)));
        for &n in &ids {
            out.push(cmd(CMD_SET_NODE_SEGMENT, n, s, &[]));
        }
        out.push(cmd(CMD_MAKE_RIGID, s, NONE, &[]));
        // The hinge's reference on the wheel side is rim node 0, on the chassis side the node above
        // the hub; the build pose is the angle's zero, so they need not agree.
        out.push(cmd(CMD_ADD_JOINT, a0, ids[RIM], &[a1 as Real, ids[RIM + 1] as Real, ar as Real, ids[0] as Real, -PI, PI]));
        joints.push(base.joints + joints.len() as u32);
        if o.wheels {
            out.push(cmd(CMD_ADD_WHEEL, ids[RIM], ids[RIM + 1], &[ROLL_R, o.patch, o.crr, o.grip.0, o.grip.1]));
        }
        wheels.push(ids);
    }
    let mass = o.chassis + 4.0 * WHEEL_MASS;
    (out, Cart { wheels, chassis, joints, mass })
}

pub fn flat() -> (Real, Real) {
    (1.0, 0.0)
}

pub fn rock_world() -> World {
    let mut w = World::new();
    apply_to(&mut w, &parts::rock());
    w
}

pub fn apply_to(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut res = Vec::new();
    apply_commands(w, cmds, &mut res);
    assert!(res.iter().all(|&r| r != REJECTED), "a command was rejected");
    res
}

/// One cart on `w`'s ground, built after what `w` already holds.
pub fn cart_on(w: &mut World, at: Vec3, tilt: (Real, Real), o: Opts) -> Cart {
    let base = Counts { nodes: w.node_count(), segments: w.segment_count(), joints: w.joint_count(), ..Counts::default() };
    let (cmds, cart) = cart_cmds(base, at, tilt, o);
    apply_to(w, &cmds);
    cart
}

