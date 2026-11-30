//! Plan 014, phase 14.3: the wheel contact. A four-wheeled cart: one rigid chassis and four wheel
//! bodies (a ring of 24 rim nodes and two hub nodes each) hinged to it, a rotor on every hinge, and
//! (with the wheel on) `CMD_ADD_WHEEL` on each wheel's hub, so the body meets the ground as the true
//! circle and not as 24 nodes.
//!
//! J4 (what the phase must show):
//! - hub height steady to 1 mm at 10 m/s (the ring's own bump is the "before" number);
//! - a brake stops within 5% of v² / (2 μ g);
//! - a sideways slide at 3 m/s settles at the friction limit, within 5% of v² / (2 μ g);
//! - a 15° rock slope is climbed under a stated wheel torque, and held by the brake;
//! - a wheel on mud sinks and leaves a rut along its track.
//!
//! J7: the three-cart scene ends on one hash on 1, 2 and 8 threads in any task order; the scene is
//! `test/fixtures/wheel-carts.cmds`, which `test/wheels.test.ts` runs in WebAssembly.
#![allow(dead_code)]

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::*;
use beam_core::joint::{JOINT_FREE, JOINT_ROTOR};
use beam_core::maths::{cos, sin};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::task::TaskOrder;
use beam_core::terrain::{Terrain, GRID_CELL, GRID_N};
use beam_core::world::World;
use parts::{cmd, com, Counts};

const NONE: u32 = u32::MAX;
const G: Real = 9.81;
const PI: Real = std::f64::consts::PI as Real;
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
    let turn = |p: Vec3| at + Vec3::new(p.x * tc - p.y * ts, p.x * ts + p.y * tc, p.z);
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

fn run(w: &mut World, steps: usize) {
    for _ in 0..steps {
        step(w);
    }
}

/// Hub height range of wheel 0 over steps `from..to` of a steady 10 m/s run on rock; also the
/// cart's speed at the end.
fn ring_run(wheels: bool) -> (Real, Real, Real, Real) {
    let mut w = rock_world();
    let c = cart_on(&mut w, Vec3::new(-15.0, 0.001, 0.0), flat(), Opts { wheels, ..OPTS });
    c.drive(&mut w, 10.0, 100.0);
    let (mut lo, mut hi) = (Real::INFINITY, Real::NEG_INFINITY);
    for s in 0..1800 {
        step(&mut w);
        if s >= 1200 {
            let y = c.hub(&w, 0).y;
            lo = lo.min(y);
            hi = hi.max(y);
        }
    }
    (lo, hi, c.velocity(&w).x, c.spin_speed(&w, 0))
}

/// J4 "before": the ring on rock, hub height over a steady run at 10 m/s. The ring's geometric
/// bump is R (1 − cos 7.5°) = 3.4 mm; the node contacts and their friction soften it to this.
#[test]
fn ring_bump_before() {
    let (lo, hi, v, spin) = ring_run(false);
    println!("ring: speed {v:.3} m/s (spin {spin:.3}), hub height {lo:.5} to {hi:.5}, range {:.2} mm", (hi - lo) * 1000.0);
    assert!((hi - lo) * 1000.0 > 1.0, "the ring was meant to bump by more than 1 mm");
}

/// J4: with the wheel contact the hub holds its height to 1 mm at 10 m/s and the wheel rolls without slip.
#[test]
fn hub_height_is_steady_at_ten_metres_per_second() {
    let (lo, hi, v, spin) = ring_run(true);
    println!("wheel: speed {v:.3} m/s (spin {spin:.3}), hub height {lo:.5} to {hi:.5}, range {:.3} mm", (hi - lo) * 1000.0);
    assert!((hi - lo) * 1000.0 < 1.0, "hub height ranged {:.3} mm", (hi - lo) * 1000.0);
    assert!((lo - ROLL_R).abs() < 1e-3, "hub height {lo} is not the rolling radius {ROLL_R}");
    assert!((v - 10.0).abs() < 0.1, "the cart does {v} m/s, not 10");
    assert!((spin - v).abs() < 0.05 * v, "the wheel slips: its rim does {spin} m/s at a hub speed of {v}");
}

/// J4: braking. Wheels held (rotor to rate 0 under a large torque cap) slide to a stop in
/// v² / (2 μ g), whatever the weight shifting between the axles does.
#[test]
fn brake_stops_within_five_percent_of_the_friction_distance() {
    let mut w = rock_world();
    let c = cart_on(&mut w, Vec3::new(-15.0, 0.001, 0.0), flat(), OPTS);
    c.drive(&mut w, 10.0, 100.0);
    run(&mut w, 900);
    let v0 = c.velocity(&w).x;
    let x0 = c.centre(&w).x;
    assert!((v0 - 10.0).abs() < 0.2, "the cart does {v0} m/s before the brake");
    c.drive(&mut w, 0.0, BRAKE);
    let mut steps = 0;
    while c.velocity(&w).x > 0.02 && steps < 600 {
        step(&mut w);
        steps += 1;
    }
    let d = c.centre(&w).x - x0;
    let want = v0 * v0 / (2.0 * MU * G);
    println!("brake: from {v0:.3} m/s in {d:.3} m ({steps} steps), friction distance {want:.3} m, ratio {:.4}", d / want);
    assert!(steps < 600, "the cart never stopped");
    assert!((d - want).abs() < 0.05 * want, "stopped in {d} m, friction says {want}");
}

/// J4: a sideways slide at 3 m/s on free wheels settles at the friction limit: the same v² / (2 μ g),
/// across the rolling direction.
#[test]
fn sideways_slide_settles_at_the_friction_limit() {
    let mut w = rock_world();
    let c = cart_on(&mut w, Vec3::new(0.0, 0.001, 0.0), flat(), OPTS);
    run(&mut w, 60);
    let z0 = c.centre(&w).z;
    c.launch(&mut w, Vec3::new(0.0, 0.0, 3.0));
    let mut steps = 0;
    while c.velocity(&w).z.abs() > 0.02 && steps < 300 {
        step(&mut w);
        steps += 1;
    }
    let d = c.centre(&w).z - z0;
    let want = 3.0 * 3.0 / (2.0 * MU * G);
    println!("slide: {d:.4} m in {steps} steps, friction distance {want:.4} m, ratio {:.4}", d / want);
    assert!(steps < 300, "the cart never stopped");
    assert!((d - want).abs() < 0.05 * want, "slid {d} m, friction says {want}");
    // And it stays put.
    let at = c.centre(&w);
    run(&mut w, 120);
    assert!((c.centre(&w) - at).length() < 2e-3, "the cart crept after the slide");
}

fn slope_world(deg_tan: Real) -> World {
    let mut t = Terrain::flat(2, 2, -100.0, -100.0, 200.0, MU);
    // Index i + j·nx: x = −100 at i = 0, +100 at i = 1; uphill towards +x.
    t.heights = vec![-100.0 * deg_tan, 100.0 * deg_tan, -100.0 * deg_tan, 100.0 * deg_tan];
    let mut w = World::new();
    w.terrain = Some(t);
    w
}

/// tan 15° and its cosine and sine, from the tangent (no trigonometry in the numbers).
const TAN15: Real = 0.267_949_192_431_122_7;
fn slope_frame() -> (Real, Real) {
    let c = 1.0 / (1.0 + TAN15 * TAN15).sqrt();
    (c, TAN15 * c)
}

/// The torque a wheel needs to hold the cart up a 15° slope with no slip, per wheel.
fn climb_torque_needed(mass: Real) -> Real {
    let (_, s) = slope_frame();
    mass * G * s * ROLL_R / 4.0
}

/// J4: a 15° rock slope is climbed under a stated torque: 120 N·m a wheel against the 70 N·m
/// that holds the cart's weight, at a target of 3 m/s, without slipping.
#[test]
fn climbs_a_fifteen_degree_rock_slope_under_a_stated_torque() {
    let mut w = slope_world(TAN15);
    let (c15, s15) = slope_frame();
    let c = cart_on(&mut w, Vec3::new(-20.0, -20.0 * TAN15 + 0.001, 0.0), slope_frame(), OPTS);
    let need = climb_torque_needed(c.mass);
    let torque = 120.0;
    println!("climb: {need:.1} N·m a wheel holds the cart, {torque} N·m is applied");
    assert!(need < torque && torque < MU * c.mass * G * c15 * ROLL_R / 4.0, "the stated torque must climb without slipping");
    c.drive(&mut w, 3.0, torque);
    let p0 = c.centre(&w);
    run(&mut w, 900);
    let p = c.centre(&w);
    let along = ((p.x - p0.x) * c15 + (p.y - p0.y) * s15, p.z - p0.z);
    let v = c.velocity(&w);
    let speed = v.x * c15 + v.y * s15;
    println!("climb: {:.2} m up the slope in 15 s, sideways {:.3} m, speed {speed:.3} m/s, rim {:.3} m/s", along.0, along.1, c.spin_speed(&w, 0));
    assert!(along.0 > 35.0, "climbed only {} m", along.0);
    assert!((speed - 3.0).abs() < 0.1, "the climb speed is {speed}");
    assert!((c.spin_speed(&w, 0) - speed).abs() < 0.05 * speed, "the wheels slip on the slope");
    assert!(along.1.abs() < 0.05, "the cart wandered {} m sideways", along.1);
}

/// J4: a locked wheel (the parking brake: a joint lock) holds the cart on the slope, tan 15° < μ, and
/// the service brake (the rotor hold) lets it creep only slowly: the rotor is solved before the
/// ground, so the tyre's pull turns the wheel by the little the drive then has to take back.
#[test]
fn brakes_hold_the_cart_on_the_slope() {
    let mut w = slope_world(TAN15);
    let c = cart_on(&mut w, Vec3::new(-20.0, -20.0 * TAN15 + 0.001, 0.0), slope_frame(), OPTS);
    for &j in &c.joints {
        assert!(w.set_joint_lock(j, true, 5000.0));
    }
    run(&mut w, 120);
    let p0 = c.centre(&w);
    run(&mut w, 600);
    let d = (c.centre(&w) - p0).length();
    println!("hold (lock): moved {d:.5} m in 10 s on the slope");
    assert!(d < 0.005, "the locked cart moved {d} m on the slope");

    let mut w = slope_world(TAN15);
    let c = cart_on(&mut w, Vec3::new(-20.0, -20.0 * TAN15 + 0.001, 0.0), slope_frame(), OPTS);
    c.drive(&mut w, 0.0, BRAKE);
    run(&mut w, 120);
    let v = c.velocity(&w).length();
    println!("hold (rotor): creeps at {v:.4} m/s on the slope");
    assert!(v < 0.06, "the rotor-held cart creeps at {v} m/s");
}

pub const MUD: [Real; 5] = [1.0e6, 1.0e3, 0.30, 40e3, 1.0];

fn mud_world() -> World {
    let mut w = World::new();
    apply_to(
        &mut w,
        &[
            cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, MU]),
            cmd(CMD_SET_SURFACE, 1, 0, &[MUD[0], MUD[1], MUD[2], MUD[3], MUD[4]]),
            cmd(CMD_SURFACE_CELLS, 0, 1, &[1.0]),
            cmd(CMD_SET_DEFORM_GRID, 0, 0, &[-16.0, -16.0]),
        ],
    );
    w
}

/// The lowest grid height within 0.3 m of `(x, z)`.
fn low_near(w: &World, x: Real, z: Real) -> Real {
    let g = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
    let mut low: Real = 0.0;
    for j in 0..GRID_N {
        for i in 0..GRID_N {
            let (vx, vz) = (g.x0 + i as Real * GRID_CELL, g.z0 + j as Real * GRID_CELL);
            if (vx - x).abs() <= 0.3 && (vz - z).abs() <= 0.3 {
                low = low.min(g.heights[i + j * GRID_N]);
            }
        }
    }
    low
}

fn grid_at(w: &World, x: Real, z: Real) -> Real {
    let g = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
    let i = ((x - g.x0) / GRID_CELL + 0.5) as usize;
    let j = ((z - g.z0) / GRID_CELL + 0.5) as usize;
    assert!(i < GRID_N && j < GRID_N);
    g.heights[i + j * GRID_N]
}

/// J4: on mud the wheel sinks into the ground it presses and leaves a rut along its track.
#[test]
fn ruts_on_mud() {
    let mut w = mud_world();
    let heavy = Opts { chassis: 600.0, patch: 0.08, ..OPTS };
    let c = cart_on(&mut w, Vec3::new(-14.0, 0.001, 0.0), flat(), heavy);
    c.drive(&mut w, 3.0, 100.0);
    // Where the left and right wheels were when the rear one passed x = -8 (the mud turns the cart a
    // little, so the tracks are read off the wheels, not off the build).
    let mut seen = None;
    for _ in 0..900 {
        step(&mut w);
        if seen.is_none() && c.hub(&w, 0).x >= -8.0 {
            seen = Some((c.hub(&w, 0), c.hub(&w, 2)));
        }
    }
    let (left, right) = seen.expect("the cart never reached x = -8");
    let x = c.centre(&w).x;
    let hub = c.hub(&w, 0);
    let at = left.x - 1.0;
    let (track, off) = (low_near(&w, at, left.z), low_near(&w, at, left.z - 1.5));
    let (track_r, off_r) = (low_near(&w, at, right.z), low_near(&w, at, right.z + 1.5));
    println!("mud: cart at x {x:.2}, hub height {:.4} (rolling radius {ROLL_R}); rut at x = {at:.2}: left {track:.4} right {track_r:.4}, beside {off:.4} {off_r:.4}", hub.y);
    {
        let g = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
        let dented = g.heights.iter().filter(|&&h| h < -1e-4).count();
        let deepest = g.heights.iter().cloned().fold(0.0, Real::min);
        println!("mud: {dented} dented vertices, deepest {deepest:.4}");
    }
    assert!(x > -6.0, "the cart did not get through the mud (x = {x})");
    assert!(track < off - 0.005 && track_r < off_r - 0.005, "no rut: tracks {track} {track_r}, beside {off} {off_r}");
}

// ---- J7: one hash on every thread count and task order ------------------------------------------

/// The three-cart scene: setup commands. Three islands side by side on flat rock, one driving at
/// 10 m/s, one at 4 m/s on softer grip with rolling resistance, and one braking from the start.
pub fn scene() -> Vec<Command> {
    let mut out = parts::rock();
    let mut base = Counts { nodes: 0, segments: 0, joints: 0, ..Counts::default() };
    let specs = [
        (Vec3::new(-12.0, 0.001, -5.0), OPTS, 10.0, 100.0),
        (Vec3::new(-12.0, 0.001, 0.0), Opts { grip: (0.6, 0.8), crr: 0.05, ..OPTS }, 4.0, 100.0),
        (Vec3::new(-12.0, 0.001, 5.0), OPTS, 0.0, BRAKE),
    ];
    for (at, o, speed, cap) in specs {
        let (cmds, cart) = cart_cmds(base, at, flat(), o);
        out.extend(cmds);
        for &j in &cart.joints {
            out.push(cmd(CMD_SET_JOINT_TARGET, j, JOINT_ROTOR, &[-speed / ROLL_R, 0.0, cap]));
        }
        base.nodes += (8 + 4 * 3 + 4 * (RIM + 2)) as u32;
        base.segments += 5;
        base.joints += 4;
    }
    out
}

fn bytes_of(cmds: &[Command]) -> Vec<u8> {
    let mut out = Vec::new();
    for c in cmds {
        out.extend_from_slice(&c.kind.to_le_bytes());
        out.extend_from_slice(&c.a.to_le_bytes());
        out.extend_from_slice(&c.b.to_le_bytes());
        out.extend_from_slice(&c.reserved.to_le_bytes());
        for f in c.f {
            out.extend_from_slice(&f.to_le_bytes());
        }
    }
    out
}

pub const SCENE_STEPS: usize = 300;
/// The scene's hash after `SCENE_STEPS` steps, on any thread count, in any task order, natively
/// and in WebAssembly (`test/wheels.test.ts`).
pub const WHEEL_CARTS_HASH: u64 = 0x8b86a9264d9cd4f7;

fn scene_hash(threads: u32, order: TaskOrder) -> u64 {
    let mut w = World::new();
    w.threads = threads;
    w.task_order = order;
    apply_to(&mut w, &scene());
    run(&mut w, SCENE_STEPS);
    state_hash(&w)
}

#[test]
fn the_scene_file_is_the_scene() {
    let file = include_bytes!("../../test/fixtures/wheel-carts.cmds");
    assert_eq!(&bytes_of(&scene())[..], &file[..], "run: cargo test --release --test wheel write_scene_file -- --ignored");
}

#[test]
#[ignore]
fn write_scene_file() {
    std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/wheel-carts.cmds"), bytes_of(&scene())).unwrap();
}

#[test]
fn the_scene_ends_on_one_hash_on_every_thread_count_and_order() {
    let configs = [
        (1, TaskOrder::Forward),
        (2, TaskOrder::Forward),
        (8, TaskOrder::Forward),
        (1, TaskOrder::Reversed),
        (1, TaskOrder::Permuted(0x5eed_1403)),
        (8, TaskOrder::Permuted(0x5eed_1404)),
    ];
    let first = scene_hash(configs[0].0, configs[0].1);
    println!("wheel carts hash {first:#018x}");
    for (threads, order) in configs {
        assert_eq!(scene_hash(threads, order), first, "the hash differs on {threads} threads, {order:?}");
    }
    assert_eq!(first, WHEEL_CARTS_HASH, "the scene's hash moved");
}
