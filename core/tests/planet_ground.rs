//! Round planets, phase 20.4 (plan 020): ground with height on the 250 m planet.
//!
//! - R4 at the surface: on the hilly ground (`planetHills`, 129 vertices a face edge), a point moved
//!   across every face edge and every cube corner finds no step in the radial height and none in
//!   the surface (each side's tangent plane through the edge point) above 1e-9 m.
//! - R4 rolling: the 0.4 m-wheel cart of the wheel tests drives over the `+y`/`+x` seam at 2 m/s
//!   and a 0.2 m ball slides over it, both staying on the ground (no hop at the seam); then a ball
//!   resting on the seam, a ball resting on a cube corner and the cart straddling the seam park,
//!   and nothing wakes in 60 s ("no wake", brief D5).
//! - A rut stamped across a face seam on the overhanging fine patch, and across the old patch's
//!   edge after the patch is moved on, is one continuous dent.
//! - The ground commands refuse what they must.

#[path = "support/parts.rs"]
mod parts;
#[path = "support/cart.rs"]
mod cart;
#[path = "support/planet_hills.rs"]
mod planet_hills;

use beam_core::command::*;
use beam_core::event::EVENT_UNPARK;
use beam_core::park::NODE_PARKED;
use beam_core::planet_ground::{face_of, face_w, PlanetGround};
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::world::{World, NODE_ALIVE};
use cart::{cart_cmds_mapped, Cart, OPTS, ROLL_R};
use parts::{cmd, Counts};

const R: Real = 250.0;
const N: u32 = 129;
const G0: Real = 9.81;

fn centre() -> Vec3 {
    Vec3::new(0.0, -R, 0.0)
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut res = Vec::new();
    apply_commands(w, cmds, &mut res);
    for (c, r) in cmds.iter().zip(&res) {
        assert!(*r != REJECTED, "a command of kind {} was rejected", c.kind);
    }
    res
}

fn hilly_world() -> World {
    let mut w = World::new();
    let h = planet_hills::hills(N as usize, R, planet_hills::SEED);
    apply(&mut w, &planet_hills::planet_with(R, G0, N, &h, 0.8));
    w
}

fn unit(v: Vec3) -> Vec3 {
    v * (1.0 / v.length())
}

/// The radial height of the world's planet ground along `d`.
fn height(w: &World, d: Vec3) -> Real {
    w.planet_ground.as_ref().unwrap().height_along(d)
}

/// Rotation vector taking `+y` to the unit direction `t` (test arithmetic).
fn rot_to(t: Vec3) -> Vec3 {
    let up = Vec3::new(0.0, 1.0, 0.0);
    let axis = up.cross(t);
    let s = axis.length();
    if s == 0.0 {
        return Vec3::ZERO;
    }
    axis * (s.atan2(up.dot(t)) / s)
}

/// Moves nodes `from..to`, built about the north pole, so the pole goes to the ground along `t`
/// (staged transform, pivot the planet centre, lifted by the ground's height there).
fn place(w: &mut World, from: u32, to: u32, t: Vec3) {
    let t = unit(t);
    let rot = rot_to(t);
    let lift = t * height(w, t);
    let c = centre();
    let mut cmds = vec![cmd(CMD_SET_MOVE, 0, 0, &[lift.x, lift.y, lift.z, rot.x, rot.y, rot.z])];
    for i in from..to {
        cmds.push(cmd(CMD_MOVE_VESSEL, i, 1, &[c.x, c.y, c.z]));
    }
    let mut res = Vec::new();
    apply_commands(w, &cmds, &mut res);
    assert!(res.iter().all(|&r| r != REJECTED));
    assert_eq!(res[1..].iter().filter(|&&r| r == 1).count(), 1, "one vessel moved");
}

fn add_ball(w: &mut World, t: Vec3) -> u32 {
    let i = w.node_count();
    apply(w, &[cmd(CMD_ADD_NODE, 0, 0, &[0.0, 0.2001, 0.0, 0.1, 0.2])]);
    place(w, i, i + 1, t);
    i
}

/// Turns `p` by the rotation vector `r` (Rodrigues; test arithmetic).
fn turn_by(r: Vec3, p: Vec3) -> Vec3 {
    let a = r.length();
    if a == 0.0 {
        return p;
    }
    let k = r * (1.0 / a);
    p * a.cos() + k.cross(p) * a.sin() + k * (k.dot(p) * (1.0 - a.cos()))
}

/// A cart built standing on the ground along `t`. The cart's rigid parts carry no beams, so the
/// vessel move would take each node as its own craft and pull the rigid bodies apart; the build
/// is mapped instead: about the north pole, turned about the centre, lifted by the height.
fn add_cart(w: &mut World, t: Vec3) -> Cart {
    let base = Counts { nodes: w.node_count(), segments: w.segment_count(), joints: w.joint_count(), ..Counts::default() };
    let t = unit(t);
    let rot = rot_to(t);
    let lift = t * height(w, t);
    let c = centre();
    let map = move |p: Vec3| c + turn_by(rot, p + Vec3::new(0.0, 0.001, 0.0) - c) + lift;
    let (cmds, cart) = cart_cmds_mapped(base, &map, OPTS);
    apply(w, &cmds);
    cart
}

/// A direction at `theta` from `+y` toward `+x` (the `+y`/`+x` seam is at 45°), `z` across.
fn arc(theta: Real, z: Real) -> Vec3 {
    unit(Vec3::new(theta.sin(), theta.cos(), z))
}

// ---- R4 at the surface ------------------------------------------------------------------------

#[test]
fn r4_no_step_at_any_face_edge_or_corner() {
    let w = hilly_world();
    let g = w.planet_ground.as_ref().unwrap();
    let c = centre();
    let eps = 1e-13;
    // Every edge point `e` and its neighbours just inside each face that meets there.
    let mut points: Vec<(Vec3, Vec<Vec3>)> = Vec::new();
    let comps = |v: Vec3| [v.x, v.y, v.z];
    let vec = |a: [Real; 3]| Vec3::new(a[0], a[1], a[2]);
    for i in 0..3 {
        for j in (i + 1)..3 {
            let k = 3 - i - j;
            for (si, sj) in [(1.0, 1.0), (1.0, -1.0), (-1.0, 1.0), (-1.0, -1.0)] {
                for s in 0..=512 {
                    let t = -1.0 + s as Real / 256.0;
                    let mut e = [0.0; 3];
                    e[i] = si;
                    e[j] = sj;
                    e[k] = t;
                    let mut sides = Vec::new();
                    for (ax, sg) in [(i, si), (j, sj)] {
                        let mut d = e;
                        d[ax] = sg * (1.0 + eps);
                        sides.push(vec(d));
                    }
                    if t.abs() == 1.0 {
                        let mut d = e;
                        d[k] = t * (1.0 + eps);
                        sides.push(vec(d));
                    }
                    points.push((vec(e), sides));
                }
            }
        }
    }
    let (mut worst_h, mut worst_q, mut corners) = (0.0 as Real, 0.0 as Real, 0);
    for (e, sides) in &points {
        let he = g.height_along(*e);
        let qe = c + unit(*e) * (R + he);
        let mut faces = Vec::new();
        for d in sides {
            faces.push(face_of(*d));
            let h = g.height_along(*d);
            worst_h = worst_h.max((h - he).abs());
            let p = c + unit(*d) * (R + h);
            let s = g.surface_at(c, R, p);
            worst_q = worst_q.max(s.plane.distance(qe).abs());
        }
        faces.sort();
        faces.dedup();
        assert_eq!(faces.len(), sides.len(), "edge point {:?}: sides on faces {faces:?}", comps(*e));
        if sides.len() == 3 {
            corners += 1;
        }
    }
    let top = g.heights.iter().fold(0.0 as Real, |m, h| m.max(h.abs()));
    println!(
        "R4 r=0: {} edge points ({} corner visits), hills up to {top:.2} m: worst height step {worst_h:.3e} m, worst surface step {worst_q:.3e} m",
        points.len(),
        corners
    );
    assert!(top > 1.0);
    assert!(worst_h <= 1e-9, "height step {worst_h} m at a seam");
    assert!(worst_q <= 1e-9, "surface step {worst_q} m at a seam");
}

// ---- R4 rolling: a ball and a 0.4 m wheel ------------------------------------------------------

/// The gap between a sphere of radius `r` at `p` and the ground under it, metres, and its speed
/// along the local up.
fn gap_and_rise(w: &World, p: Vec3, v: Vec3, r: Real) -> (Real, Real) {
    let d = p - centre();
    (d.length() - r - (R + height(w, d)), v.dot(unit(d)))
}

#[test]
fn r4_a_ball_and_a_wheel_cross_a_seam_on_the_ground() {
    let mut w = hilly_world();
    let start = 0.25 * std::f64::consts::PI - 3.0 / R;
    let cart = add_cart(&mut w, arc(start, 0.0));
    let ball = add_ball(&mut w, arc(0.25 * std::f64::consts::PI - 0.3 / R, 6.0 / R)) as usize;
    let tangent = Vec3::new(start.cos(), -start.sin(), 0.0);
    // Let both settle onto the ground, then drive and push.
    for _ in 0..120 {
        step(&mut w);
    }
    cart.drive(&mut w, 2.0, 100.0);
    w.vel[ball] = tangent * 3.0;
    let (mut gap_c, mut rise_c, mut gap_b, mut rise_b) = (0.0 as Real, 0.0 as Real, 0.0 as Real, 0.0 as Real);
    let (mut crossed_c, mut crossed_b) = (false, false);
    for _ in 0..240 {
        step(&mut w);
        for k in 0..4 {
            let ids = &cart.wheels[k];
            let v = (w.vel[ids[cart::RIM] as usize] + w.vel[ids[cart::RIM + 1] as usize]) * 0.5;
            let (g, r) = gap_and_rise(&w, cart.hub(&w, k), v, ROLL_R);
            gap_c = gap_c.max(g.abs());
            rise_c = rise_c.max(r.abs());
        }
        let (g, r) = gap_and_rise(&w, w.pos[ball], w.vel[ball], 0.2);
        gap_b = gap_b.max(g.abs());
        rise_b = rise_b.max(r.abs());
        crossed_c |= cart.wheels.iter().all(|ids| face_of(w.pos[ids[cart::RIM] as usize] - centre()) == 0);
        crossed_b |= face_of(w.pos[ball] - centre()) == 0;
    }
    println!("R4 rolling: cart hubs gap {gap_c:.3e} m, radial speed {rise_c:.3e} m/s; ball gap {gap_b:.3e} m, radial speed {rise_b:.3e} m/s");
    assert!(crossed_c, "the cart did not cross the seam");
    assert!(crossed_b, "the ball did not cross the seam");
    assert!(gap_c <= 5e-3 && gap_b <= 5e-3, "a wheel or the ball left the ground at the seam");
}

fn parked(w: &World, nodes: &[u32]) -> bool {
    nodes.iter().all(|&i| w.node_flags[i as usize] & NODE_ALIVE == 0 || w.node_flags[i as usize] & NODE_PARKED != 0)
}

#[test]
fn r4_a_ball_and_a_wheel_resting_on_seams_never_wake() {
    let mut w = hilly_world();
    let seam = arc(0.25 * std::f64::consts::PI, 0.0);
    let cart = add_cart(&mut w, seam);
    let b1 = add_ball(&mut w, arc(0.25 * std::f64::consts::PI, 8.0 / R));
    let b2 = add_ball(&mut w, Vec3::new(1.0, 1.0, 1.0));
    for &j in &cart.joints {
        assert!(w.set_joint_lock(j, true, 5000.0));
    }
    apply(&mut w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[])]);
    let groups: [(&str, Vec<u32>); 3] = [("cart", cart.nodes()), ("seam ball", vec![b1]), ("corner ball", vec![b2])];
    let mut at = [None; 3];
    for k in 1..=6_000u64 {
        step(&mut w);
        for (g, (_, nodes)) in groups.iter().enumerate() {
            if at[g].is_none() && parked(&w, nodes) {
                at[g] = Some(k);
            }
        }
        if at.iter().all(|a| a.is_some()) {
            break;
        }
    }
    for (g, (name, _)) in groups.iter().enumerate() {
        println!("R4 rest: {name} parked at step {:?}", at[g]);
        assert!(at[g].is_some(), "the {name} never parked on the seam");
    }
    let before = w.pos.clone();
    let mut wakes = 0;
    for _ in 0..3_600 {
        step(&mut w);
        wakes += w.events.iter().filter(|e| e.kind == EVENT_UNPARK).count();
    }
    let moved = (0..before.len()).filter(|&i| w.pos[i] != before[i]).count();
    println!("R4 rest: 60 s parked on the seams: {wakes} wakes, {moved} nodes moved");
    assert_eq!(wakes, 0);
    assert_eq!(moved, 0);
}

// ---- The rut --------------------------------------------------------------------------------

/// Mud (the wheel tests' `MUD`): stiffness, damping, friction, bearing, max depth.
const MUD: [Real; 5] = [1.0e6, 1.0e3, 0.30, 40e3, 1.0];

#[test]
fn a_rut_across_a_face_seam_and_a_patch_edge_is_continuous() {
    let mut g = PlanetGround::with_grid(0.8, N);
    g.set_material(1, MUD[0], MUD[1], MUD[2], MUD[3], MUD[4]);
    for m in g.cell_material.iter_mut() {
        *m = 1;
    }
    g.surface_ever = true;
    let du = 1.0 / 1024.0;
    // On face +y, overhanging its u = 1 edge onto face +x by 63 spacings.
    let (u0, v0) = (1.0 - 64.0 * du, -64.0 * du);
    assert!(g.patch_ok(2, u0, v0, du));
    g.set_patch(2, u0, v0, du);
    let c = centre();
    let radius = 0.1;
    // A sphere 0.1 m in radius pressed 0.1 m into the ground at `u` along v = 0.
    let press = |g: &mut PlanetGround, from: Real, to: Real| {
        for _ in 0..10 {
            let mut stamps = Vec::new();
            let mut u = from;
            while u <= to {
                let d = unit(face_w(2, u, 0.0));
                let p = c + d * (R + radius - 0.1);
                stamps.extend(g.contact_stamp(c, R, 1, p, radius, 1.0e4));
                u += 0.5 * du;
            }
            assert!(!stamps.is_empty());
            g.apply_stamps(&stamps);
        }
    };
    // First half up to the seam; then the patch moves on 16 spacings (its old far edge was at
    // u0 + 127 du) and the rut goes on past where that edge was.
    press(&mut g, 1.0 - 30.0 * du, 1.0);
    assert!(g.patch_move_ok(16, 0));
    g.move_patch(16, 0);
    let old_edge = u0 + 127.0 * du;
    press(&mut g, 1.0, old_edge + 12.0 * du);
    let (from, to) = (1.0 - 28.0 * du, old_edge + 10.0 * du);
    let (mut shallowest, mut deepest, mut jump) = (Real::NEG_INFINITY, 0.0 as Real, 0.0 as Real);
    let mut last: Option<Real> = None;
    let mut u = from;
    while u <= to {
        let h = g.height_along(face_w(2, u, 0.0));
        shallowest = shallowest.max(h);
        deepest = deepest.min(h);
        if let Some(l) = last {
            jump = jump.max((h - l).abs());
        }
        last = Some(h);
        u += du / 8.0;
    }
    let seam = (g.height_along(face_w(2, 1.0 - 1e-12, 0.0)) - g.height_along(face_w(2, 1.0 + 1e-12, 0.0))).abs();
    let edge = (g.height_along(face_w(2, old_edge - 1e-12, 0.0)) - g.height_along(face_w(2, old_edge + 1e-12, 0.0))).abs();
    println!(
        "rut: depth {:.4} to {:.4} m along {:.1} m, largest change between samples {jump:.3e} m (an eighth of a spacing), step at the seam {seam:.3e} m, at the old patch edge {edge:.3e} m",
        -shallowest,
        -deepest,
        (to - from) * R
    );
    assert!(shallowest < -0.02, "the rut has a gap: shallowest {shallowest} m");
    assert!(shallowest - deepest < 0.005, "the rut's depth varies by {} m", shallowest - deepest);
    assert!(seam <= 1e-9 && edge <= 1e-9, "the rut steps: {seam} m at the seam, {edge} m at the old edge");
}

/// A re-anchor onto the next face (`CMD_SET_DEFORM_GRID` with `b = 1`, phase 20.6) carries the rut:
/// no point of it gets shallower, ground away from it keeps its base height on the hills, and the
/// seam has no step.
#[test]
fn a_reanchor_onto_the_next_face_carries_the_rut() {
    let mut w = hilly_world();
    let g = w.planet_ground.as_mut().unwrap();
    g.set_material(1, MUD[0], MUD[1], MUD[2], MUD[3], MUD[4]);
    for m in g.cell_material.iter_mut() {
        *m = 1;
    }
    g.surface_ever = true;
    let du = 1.0 / 1024.0;
    let c = centre();
    g.set_patch(2, 1.0 - 64.0 * du, -64.0 * du, du);
    // A sphere 0.1 m in radius pressed 0.1 m into the hills along v = 0, from 30 spacings before
    // the seam to 30 past it.
    for _ in 0..10 {
        let mut stamps = Vec::new();
        let mut u = 1.0 - 30.0 * du;
        while u <= 1.0 + 30.0 * du {
            let d = unit(face_w(2, u, 0.0));
            let p = c + d * (R + g.base_at(d).0 + 0.1 - 0.1);
            stamps.extend(g.contact_stamp(c, R, 1, p, 0.1, 1.0e4));
            u += 0.25 * du;
        }
        assert!(!stamps.is_empty());
        g.apply_stamps(&stamps);
    }
    // Along the rut, an eighth of a spacing apart, and a line beside it that was never pressed.
    let along = |v: Real| -> Vec<Vec3> { (0..=480).map(|k| face_w(2, 1.0 - 30.0 * du + k as Real * du / 8.0, v)).collect() };
    let rut = along(0.0);
    let beside = along(20.0 * du);
    let depth = |g: &PlanetGround, d: Vec3| g.base_at(d).0 - g.height_along(d);
    let before: Vec<Real> = rut.iter().map(|d| depth(g, *d)).collect();
    let least = before.iter().cloned().fold(Real::INFINITY, Real::min);
    let at = before.iter().position(|x| *x == least).unwrap();
    assert!(least > 0.01, "the rut was pressed: {least} m at sample {at}, most {}", before.iter().cloned().fold(0.0, Real::max));
    assert!(beside.iter().all(|d| depth(g, *d) == 0.0));
    // Re-anchor on the next face, the window round where the seam crosses v = 0.
    let next = face_of(face_w(2, 1.0 + 1e-9, 0.0));
    assert_ne!(next, 2);
    let (su, sv) = beam_core::planet_ground::face_uv(next, face_w(2, 1.0, 0.0)).unwrap();
    let corner = |x: Real| ((x / du).floor() - 64.0) * du;
    let (u0, v0) = (corner(su), corner(sv));
    assert!(g.patch_ok(next as u32, u0, v0, du));
    g.reanchor_patch(next as u32, u0, v0, du, false);
    let mut loss: Real = 0.0;
    let mut covered = 0;
    for (d, b) in rut.iter().zip(&before) {
        if g.patch.as_ref().unwrap().locate(*d).is_some() {
            covered += 1;
            loss = loss.max(b - depth(g, *d));
        }
    }
    let false_dent = beside.iter().map(|d| depth(g, *d).abs()).fold(0.0, Real::max);
    let seam = (g.height_along(face_w(2, 1.0 - 1e-12, 0.0)) - g.height_along(face_w(2, 1.0 + 1e-12, 0.0))).abs();
    println!("re-anchor onto face {next}: {covered} of {} rut points covered, made shallower by {loss:.1e} m at most, a false dent beside it of {false_dent:.1e} m, step at the seam {seam:.1e} m", rut.len());
    assert!(covered > 400, "the new window covers {covered} rut points");
    assert!(loss <= 1e-12, "the re-anchor made the rut {loss} m shallower");
    assert!(false_dent <= 1e-12, "the re-anchor dented untouched ground by {false_dent} m");
    assert!(seam <= 1e-9, "the rut steps {seam} m at the seam");
}

// ---- Commands ---------------------------------------------------------------------------------

#[test]
fn planet_ground_commands_refuse_what_they_must() {
    let mut w = World::new();
    let mut res = Vec::new();
    let mut one = |w: &mut World, c: Command| {
        res.clear();
        apply_commands(w, &[c], &mut res);
        res[0]
    };
    // Heights before any planet or grid.
    assert_eq!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, 0, 1, &[0.0])), REJECTED);
    assert_ne!(one(&mut w, cmd(CMD_SET_PLANET, 0, 0, &[0.0, -R, 0.0, R, G0, 0.0])), REJECTED);
    for n in [1, 4, 130, 257] {
        assert_eq!(one(&mut w, cmd(CMD_SET_PLANET_GROUND, 0, n, &[0.8])), REJECTED, "grid {n}");
    }
    // The exact sphere has no heights and no patch.
    assert_ne!(one(&mut w, cmd(CMD_SET_PLANET_GROUND, 0, 0, &[0.8])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, 0, 1, &[0.0])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 2, 0, &[0.0, 0.0, 1.0 / 1024.0])), REJECTED);
    assert_ne!(one(&mut w, cmd(CMD_SET_PLANET_GROUND, 0, 5, &[0.8])), REJECTED);
    let count = 6 * 5 * 5;
    assert_eq!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, count - 1, 2, &[0.0, 0.0])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, 0, 0, &[])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, 0, 1, &[Real::NAN])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, 0, 1, &[0.5 * R])), REJECTED);
    assert_ne!(one(&mut w, cmd(CMD_PLANET_HEIGHTS, 0, 1, &[1.0])), REJECTED);
    // Patches: face, spacing, lattice and window.
    let du = 1.0 / 1024.0;
    assert_eq!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 6, 0, &[0.0, 0.0, du])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 2, 0, &[0.0, 0.0, 0.001])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 2, 0, &[0.5 * du, 0.0, du])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 2, 0, &[1.25 - 100.0 * du, 0.0, du])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_MOVE_DEFORM_GRID, 0, 0, &[1.0, 0.0])), REJECTED);
    assert_ne!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 2, 0, &[1.25 - 127.0 * du, 0.0, du])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_MOVE_DEFORM_GRID, 0, 0, &[1.0, 0.0])), REJECTED);
    assert_eq!(one(&mut w, cmd(CMD_MOVE_DEFORM_GRID, 0, 0, &[0.5, 0.0])), REJECTED);
    assert_ne!(one(&mut w, cmd(CMD_MOVE_DEFORM_GRID, 0, 0, &[-1.0, 0.0])), REJECTED);
    // The carry flag: 1 re-anchors (with or without a patch to carry), anything else is refused.
    assert_eq!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 2, 2, &[0.0, 0.0, du])), REJECTED);
    assert_ne!(one(&mut w, cmd(CMD_SET_DEFORM_GRID, 3, 1, &[0.0, 0.0, du])), REJECTED);
    assert_eq!(w.planet_ground.as_ref().unwrap().patch.as_ref().unwrap().face, 3);
}

/// The Rust copy of the host's hills gives the heights `planetHills` gives (its checksum is
/// asserted in `test/planet-ground.test.ts` too).
#[test]
fn the_hills_match_the_host_generator() {
    let h = planet_hills::hills(N as usize, R, planet_hills::SEED);
    let mut sum = 0.0;
    for (k, v) in h.iter().enumerate() {
        sum += v * (1 + k % 7) as Real;
    }
    println!("hills checksum {sum:.17e}");
    assert_eq!(sum, HILLS_SUM);
}

const HILLS_SUM: Real = 1.42043844178877462e4;
