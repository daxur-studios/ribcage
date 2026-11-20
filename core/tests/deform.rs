//! Phase 7.2: the deformable grid and plastic sinking.
//!
//! Scenes: a lone node (radius 0.1 m) on flat ground whose one cell is a soft material, with the
//! grid placed under it (corner at -16 m, so the node at the origin sits on vertex 64 of both axes).
//!
//! Expected values. A soft contact's pressure is `p = J_n / (Δt · A)` on the footprint
//! `A = π · max(r, 0.05)²`. The ground yields above its bearing, which rises with embedment like a
//! footing's, `q = bearing · (1 + z / (2 r_f))` with `z` how far the node's bottom is below the base
//! ground. Loaded slowly, the node stops where `p = q`, that is where
//! `z = 2 r_f · (m g / (A · bearing) − 1)`.

use beam_core::command::*;
use beam_core::maths::PI;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::terrain::{Stamp, GRID_CELL, GRID_N, MAX_SINK_PER_STEP};
use beam_core::world::World;

const G: Real = 9.81;
const RADIUS: Real = 0.1;
const CORNER: Real = -16.0;

#[derive(Clone, Copy)]
struct Soil {
    name: &'static str,
    kp: Real,
    cp: Real,
    mu: Real,
    bearing: Real,
    depth: Real,
}

const SAND: Soil = Soil { name: "sand", kp: 5.0e6, cp: 2.0e4, mu: 0.55, bearing: 150e3, depth: 0.5 };
const MUD: Soil = Soil { name: "mud", kp: 1.0e6, cp: 1.0e5, mu: 0.30, bearing: 40e3, depth: 1.0 };
const SNOW: Soil = Soil { name: "snow", kp: 5.0e5, cp: 1.0e4, mu: 0.15, bearing: 20e3, depth: 1.5 };

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

/// Flat rock ground, one 200 m cell, a 32 m deformable grid at (-16, -16).
fn rock_world() -> World {
    let mut w = World::new();
    let r = apply(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0]),
            rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    assert_eq!(r, vec![1, 1]);
    w
}

/// The same with the one cell set to `soil`.
fn soil_world(soil: Soil) -> World {
    let mut w = World::new();
    let r = apply(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0]),
            rec(CMD_SET_SURFACE, 1, 0, [soil.kp, soil.cp, soil.mu, soil.bearing, soil.depth, 0.0]),
            rec(CMD_SURFACE_CELLS, 0, 1, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    assert_eq!(r, vec![1, 1, 1, 1]);
    w
}

fn grid(w: &World) -> Vec<Real> {
    w.terrain.as_ref().unwrap().grid.as_ref().unwrap().heights.clone()
}

fn lowest(w: &World) -> Real {
    grid(w).iter().cloned().fold(Real::INFINITY, Real::min)
}

fn footprint(radius: Real) -> Real {
    let r = if radius > 0.05 { radius } else { 0.05 };
    PI * r * r
}

/// Predicted sink depth of the node's bottom below the ground for `mass` on `soil`: the depth at
/// which the footing's capacity `q(z)` carries the weight.
fn stated_depth(soil: Soil, mass: Real, radius: Real) -> Real {
    let rf = if radius > 0.05 { radius } else { 0.05 };
    2.0 * rf * (mass * G / (footprint(radius) * soil.bearing) - 1.0)
}

/// A lone node resting on the surface, then loaded slowly: an upward force cancels its weight and
/// is released over `ramp` steps, then it holds for `hold` steps. Returns the node.
fn load_slowly(w: &mut World, mass: Real, radius: Real, ramp: usize, hold: usize) -> usize {
    let i = w.add_node(Vec3::new(0.0, radius, 0.0), 1.0 / mass, radius).index as usize;
    for s in 0..ramp + hold {
        let relief = if s < ramp { 1.0 - s as Real / ramp as Real } else { 0.0 };
        apply(w, &[rec(CMD_ADD_FORCE, i as u32, 0, [0.0, mass * G * relief, 0.0, 0.0, 0.0, 0.0])]);
        step(w);
    }
    i
}

#[test]
fn below_the_bearing_the_grid_is_untouched() {
    // 100 kg on a 0.1 m node presses 31.2 kPa: under the bearing of sand (150) and mud (40).
    for soil in [SAND, MUD] {
        let mut w = soil_world(soil);
        let before = grid(&w);
        let i = w.add_node(Vec3::new(0.0, RADIUS, 0.0), 1.0 / 100.0, RADIUS).index as usize;
        for _ in 0..900 {
            step(&mut w);
        }
        assert!(w.pos[i].y < RADIUS - 1e-4, "{}: the node should have settled into the ground", soil.name);
        assert_eq!(grid(&w), before, "{}: the grid changed below the bearing", soil.name);
    }
}

#[test]
fn above_the_bearing_it_sinks_to_the_stated_depth_and_the_dent_stays() {
    // A footprint wider than a grid cell (radius 0.4 m, a few vertices), so the pit has the node's
    // own width; a node narrower than one cell digs a one-vertex spike whose slopes tilt the contact.
    const R: Real = 0.4;
    for (soil, mass) in [(SNOW, 2000.0), (MUD, 3000.0), (SAND, 10000.0)] {
        let mut w = soil_world(soil);
        let i = load_slowly(&mut w, mass, R, 1800, 900);
        let sunk = R - w.pos[i].y; // the node's bottom below the base ground (y = 0)
        let expect = stated_depth(soil, mass, R);
        println!("{}: {mass} kg sank {sunk:.5} m, stated {expect:.5} m", soil.name);
        assert!(expect > 0.0 && expect < soil.depth, "{}: scene should sit between bearing and floor", soil.name);
        assert!((sunk - expect).abs() < 0.05 * expect, "{}: {sunk} vs {expect}", soil.name);
        let dent = lowest(&w);
        // The plane sits `q/k` above the node's bottom (the compliant part), so the dent is the sink minus that.
        assert!(dent < -0.3 * expect, "{}: the ground should be dented, lowest {dent}", soil.name);
        println!("{}: dent {dent:.5} m", soil.name);
        // Lift the node off and let the world run: the dent stays, bit for bit.
        w.pos[i].y += 3.0;
        w.vel[i] = Vec3::ZERO;
        let kept = grid(&w);
        for _ in 0..120 {
            apply(&mut w, &[rec(CMD_ADD_FORCE, i as u32, 0, [0.0, mass * G, 0.0, 0.0, 0.0, 0.0])]);
            step(&mut w);
        }
        assert!(w.pos[i].y > 1.0, "{}: the node should be hovering clear", soil.name);
        assert_eq!(grid(&w), kept, "{}: the dent moved after the node left", soil.name);
    }
}

#[test]
fn rock_never_changes_the_grid() {
    let mut w = rock_world();
    let before = grid(&w);
    // 5000 kg dropped from 3 m onto rock, 6 s.
    let i = w.add_node(Vec3::new(0.0, 3.0 + RADIUS, 0.0), 1.0 / 5000.0, RADIUS).index as usize;
    for _ in 0..360 {
        step(&mut w);
    }
    assert!(w.pos[i].y < 0.2);
    assert_eq!(grid(&w), before);
    // A row written but with depth zero is also rock to the stamp.
    let mut w = soil_world(Soil { name: "stiff", kp: 5.0e6, cp: 2.0e4, mu: 0.5, bearing: 1.0, depth: 0.0 });
    let before = grid(&w);
    w.add_node(Vec3::new(0.0, 3.0 + RADIUS, 0.0), 1.0 / 5000.0, RADIUS);
    for _ in 0..360 {
        step(&mut w);
    }
    assert_eq!(grid(&w), before);
}

#[test]
fn the_floor_holds_at_max_depth() {
    // Far more than the ground can carry, so it sinks until the floor.
    for (soil, mass) in [(SNOW, 1000.0), (SAND, 3000.0)] {
        let mut w = soil_world(soil);
        assert!(stated_depth(soil, mass, RADIUS) > soil.depth, "{}: scene must overload the floor", soil.name);
        w.add_node(Vec3::new(0.0, RADIUS, 0.0), 1.0 / mass, RADIUS);
        let mut low: Real = 0.0;
        for _ in 0..1800 {
            step(&mut w);
            low = low.min(lowest(&w));
            assert!(low >= -soil.depth, "{}: the grid went below the floor: {low}", soil.name);
        }
        println!("{}: lowest vertex {low:.6} m, floor {}", soil.name, -soil.depth);
        assert!(low < -0.5 * soil.depth, "{}: should sink well toward the floor, lowest {low}", soil.name);
    }
}

#[test]
fn the_sink_limit_caps_one_step() {
    let mut w = soil_world(SNOW);
    w.add_node(Vec3::new(0.0, RADIUS, 0.0), 1.0 / 20000.0, RADIUS);
    let mut prev = grid(&w);
    let mut capped = false;
    for _ in 0..300 {
        step(&mut w);
        let now = grid(&w);
        for (a, b) in prev.iter().zip(&now) {
            assert!(a - b <= MAX_SINK_PER_STEP + 1e-12, "a vertex dropped {} in one step", a - b);
            if (a - b) > MAX_SINK_PER_STEP - 1e-9 {
                capped = true;
            }
        }
        prev = now;
    }
    assert!(capped, "the scene should have hit the limit at least once");
}

/// Same probes, same place: equal up to the rounding of a different grid origin.
fn near(a: &[Real], b: &[Real], what: &str) {
    for (k, (x, y)) in a.iter().zip(b).enumerate() {
        assert!((x - y).abs() < 1e-12, "{what}: probe {k}: {x} vs {y}");
    }
}

#[test]
fn moving_by_whole_cells_keeps_a_dent_at_its_world_place() {
    let mut w = soil_world(SNOW);
    let i = load_slowly(&mut w, 100.0, RADIUS, 600, 300);
    w.pos[i].y += 3.0;
    let probes: Vec<(Real, Real)> = (0..40)
        .map(|k| (-0.6 + 0.03 * k as Real, 0.3 - 0.011 * k as Real))
        .chain([(5.0, 5.0), (-3.0, 2.0)])
        .collect();
    let plane = |w: &World| -> Vec<Real> {
        let t = w.terrain.as_ref().unwrap();
        probes.iter().map(|&(x, z)| t.plane_at(x, z).distance(Vec3::new(x, 0.0, z))).collect()
    };
    let before = plane(&w);
    assert!(before.iter().cloned().fold(0.0, Real::max) > 0.01, "the dent should show in the probes");
    // 8 cells along x (2 m) and -5 along z: the origin is still on the grid (vertex 56, 69).
    assert_eq!(apply(&mut w, &[rec(CMD_MOVE_DEFORM_GRID, 0, 0, [8.0, -5.0, 0.0, 0.0, 0.0, 0.0])]), vec![1]);
    let g = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
    assert_eq!((g.x0, g.z0), (CORNER + 8.0 * GRID_CELL, CORNER - 5.0 * GRID_CELL));
    near(&plane(&w), &before, "a dent moved with the grid");
    // New vertices came from the base ground: the strip the move uncovered is flat zero.
    let first_row = &g.heights[0..GRID_N];
    assert!(first_row.iter().all(|&h| h == 0.0));
    // Move back: the strip that left is gone, the rest still there.
    assert_eq!(apply(&mut w, &[rec(CMD_MOVE_DEFORM_GRID, 0, 0, [-8.0, 5.0, 0.0, 0.0, 0.0, 0.0])]), vec![1]);
    near(&plane(&w), &before, "moving back");
    // Not whole cells, not a number, off the terrain, or no grid at all: rejected, nothing moves.
    let h0 = state_hash(&w);
    for bad in [[0.5, 0.0], [Real::NAN, 0.0], [0.0, Real::INFINITY], [1.0e6, 0.0]] {
        assert_eq!(apply(&mut w, &[rec(CMD_MOVE_DEFORM_GRID, 0, 0, [bad[0], bad[1], 0.0, 0.0, 0.0, 0.0])]), vec![REJECTED]);
    }
    assert_eq!(state_hash(&w), h0);
    let mut none = World::new();
    apply(&mut none, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0])]);
    assert_eq!(apply(&mut none, &[rec(CMD_MOVE_DEFORM_GRID, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])]), vec![REJECTED]);
}

#[test]
fn the_grid_is_placed_only_on_the_lattice_and_inside_the_terrain() {
    let mut w = World::new();
    assert_eq!(apply(&mut w, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [0.0, 0.0, 0.0, 0.0, 0.0, 0.0])]), vec![REJECTED]);
    apply(&mut w, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0])]);
    let h0 = state_hash(&w);
    for (x, z) in [(-16.1, -16.0), (-16.0, Real::NAN), (-101.0, 0.0), (80.0, 0.0), (0.0, 70.0)] {
        assert_eq!(apply(&mut w, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [x, z, 0.0, 0.0, 0.0, 0.0])]), vec![REJECTED], "{x} {z}");
    }
    assert_eq!(state_hash(&w), h0, "a rejected grid must change nothing");
    assert_eq!(apply(&mut w, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [-16.25, 7.75, 0.0, 0.0, 0.0, 0.0])]), vec![1]);
    assert_ne!(state_hash(&w), h0, "a placed grid is in the hash");
    // A new terrain drops the grid again.
    apply(&mut w, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0])]);
    assert_eq!(state_hash(&w), h0);
}

#[test]
fn a_grid_over_a_slope_follows_the_base_until_dented() {
    let mut w = World::new();
    apply(&mut w, &[rec(CMD_SET_TERRAIN, 3, 2, [-64.0, -64.0, 64.0, 0.8, 0.0, 0.0])]);
    // Heights 0, 4, 8 along x: a slope of 1 in 16.
    apply(&mut w, &[rec(CMD_TERRAIN_HEIGHTS, 0, 6, [0.0, 4.0, 8.0, 0.0, 4.0, 8.0])]);
    let t0 = w.terrain.as_ref().unwrap().clone();
    apply(&mut w, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [-16.0, -16.0, 0.0, 0.0, 0.0, 0.0])]);
    let t1 = w.terrain.as_ref().unwrap();
    for k in 0..50 {
        let (x, z) = (-15.9 + 0.61 * k as Real, -15.0 + 0.5 * k as Real);
        let (a, b) = (t0.plane_at(x, z), t1.plane_at(x, z));
        assert!((a.normal - b.normal).length() < 1e-12 && (a.offset - b.offset).abs() < 1e-9, "{x} {z}");
        assert_eq!(t0.material_at(x, z), t1.material_at(x, z));
    }
}

/// A set of overlapping stamps from several "islands": different targets, different footprints,
/// one past the sink limit.
fn some_stamps() -> Vec<Stamp> {
    (0..12)
        .map(|k| {
            let k = k as Real;
            Stamp { x: 0.1 * k - 0.3, z: 0.07 * k - 0.2, radius: 0.3 + 0.05 * (k % 3.0), target: -0.01 * (k * 7.0 % 11.0) - 0.02, max_depth: 0.5 }
        })
        .chain([Stamp { x: 0.0, z: 0.0, radius: 0.1, target: -3.0, max_depth: 0.5 }])
        .collect()
}

#[test]
fn stamp_order_does_not_matter() {
    let mut base = soil_world(SNOW);
    let stamps = some_stamps();
    let mut forward = base.terrain.take().unwrap();
    let mut reversed = forward.clone();
    let mut shuffled = forward.clone();
    forward.apply_stamps(&stamps);
    let rev: Vec<Stamp> = stamps.iter().rev().cloned().collect();
    reversed.apply_stamps(&rev);
    let mix: Vec<Stamp> = (0..stamps.len()).map(|k| stamps[(k * 5) % stamps.len()]).collect();
    assert_eq!(mix.len(), stamps.len());
    shuffled.apply_stamps(&mix);
    assert_eq!(forward, reversed);
    assert_eq!(forward, shuffled);
    let g = forward.grid.as_ref().unwrap();
    assert!(g.heights.iter().any(|&h| h < 0.0), "the stamps should have dug");
    assert!(g.heights.iter().all(|&h| h >= -MAX_SINK_PER_STEP - 1e-12), "one round digs at most the sink limit");
    // Floor: -0.5 even for the -3 m request after enough rounds, in either order.
    for _ in 0..20 {
        forward.apply_stamps(&stamps);
        reversed.apply_stamps(&rev);
    }
    assert_eq!(forward, reversed);
    assert!(forward.grid.as_ref().unwrap().heights.iter().all(|&h| h >= -0.5));
}

#[test]
fn a_footprint_between_vertices_dents_the_nearest() {
    let mut t = soil_world(SNOW).terrain.take().unwrap();
    // x between vertices 64 and 65 (0 and 0.25), footprint far too small to reach either.
    t.apply_stamps(&[Stamp { x: 0.1, z: 0.0, radius: 0.05, target: -0.03, max_depth: 1.0 }]);
    let g = t.grid.as_ref().unwrap();
    assert_eq!(g.heights[64 + 64 * GRID_N], -0.03);
    assert_eq!(g.heights.iter().filter(|&&h| h != 0.0).count(), 1);
}

#[test]
fn the_same_run_twice_gives_the_same_hash() {
    let run = || {
        let mut w = soil_world(SNOW);
        load_slowly(&mut w, 100.0, RADIUS, 300, 300);
        w.add_node(Vec3::new(3.0, 1.0, 1.0), 1.0 / 800.0, 0.2);
        for _ in 0..300 {
            step(&mut w);
        }
        (state_hash(&w), lowest(&w))
    };
    let (a, dent) = run();
    let (b, _) = run();
    assert_eq!(a, b);
    assert!(dent < -0.01);
}

#[test]
fn a_world_without_a_grid_hashes_without_the_section() {
    // Same scene with and without a grid placed over rock: only the grid's section differs, and a
    // world whose grid was never placed has no state for it at all.
    let mut a = World::new();
    apply(&mut a, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0])]);
    let mut b = World::new();
    apply(&mut b, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0])]);
    assert_eq!(state_hash(&a), state_hash(&b));
    assert!(a.terrain.as_ref().unwrap().grid.is_none());
    for w in [&mut a, &mut b] {
        w.add_node(Vec3::new(0.0, 2.0, 0.0), 1.0 / 100.0, RADIUS);
    }
    apply(&mut b, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0])]);
    for _ in 0..200 {
        step(&mut a);
        step(&mut b);
    }
    // Same motion: a grid under rock changes the ground nowhere.
    assert_eq!(a.pos, b.pos);
    assert_ne!(state_hash(&a), state_hash(&b));
}

/// Drop a 100 kg node from `height` and report the apex it reaches after the first touch.
fn rebound(mut w: World, height: Real) -> Real {
    let i = w.add_node(Vec3::new(0.0, RADIUS + height, 0.0), 1.0 / 100.0, RADIUS).index as usize;
    let mut touched = false;
    let mut apex: Real = 0.0;
    for _ in 0..600 {
        step(&mut w);
        let above = w.pos[i].y - RADIUS;
        if above < 1e-6 {
            touched = true;
        } else if touched && above > apex {
            apex = above;
        }
    }
    assert!(touched);
    apex
}

#[test]
fn the_stamp_takes_the_bounce_out_of_a_drop() {
    // Measured, not banded tightly: the plastic stamp lowers the ground under the impact, so the
    // rebound off the *dented* ground is smaller than 7.1's elastic-only rebound.
    let drop = 2.0;
    for soil in [SAND, MUD, SNOW] {
        let flat = {
            let mut w = soil_world(soil);
            w.terrain.as_mut().unwrap().grid = None;
            rebound(w, drop)
        };
        let dented = rebound(soil_world(soil), drop);
        let (r0, r1) = ((flat / drop).sqrt(), (dented / drop).sqrt());
        println!("{}: rebound {flat:.4} m (restitution {r0:.3}) without the grid, {dented:.4} m (restitution {r1:.3}) with it", soil.name);
        assert!(dented <= flat + 1e-9, "{}: the grid must not add bounce", soil.name);
    }
}

