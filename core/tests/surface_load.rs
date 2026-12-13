//! Plan 030, phase 30.1: surface loads (`CMD_SURFACE_LOAD`, ABI 53).
//!
//! Scenes: flat sand under a 32 m deform grid (corner at -16 m, so the origin is vertex 64 of both
//! axes, 0.25 m apart); the same with a hard pad (max depth zero) on the terrain cell `0 ≤ x ≤ 16`;
//! a 20° sand slope; and the 250 m planet's fine patch, sand, at its north pole.
//!
//! Expected values. A load `F` on a disk of radius `r` gives each of the `k` lattice points inside
//! it `p = N / (k A_v)`, `N = −F·n`, `A_v` the area of one lattice cell on the ground's plane. For
//! `r` = 1 m on the flat grid, `k` = 49 (the points of the 4-step disk) and `A_v` = 0.0625 m². Above
//! the bearing, a vertex is pressed to `z* = 2 r (p / bearing − 1)`, at most 0.05 m a step.
//!
//! - Two half loads give one full load within rounding on flat sand, at the pad's edge, on the
//!   slope, on a rebased world and on the planet patch. Each load's share is rounded to the
//!   millipascal, so the sums differ by at most 1.5 mPa, which moves the target by
//!   `2 r · 0.0015 / bearing`, 2e-8 m here.
//! - Three orders of the same twelve loads give the same bits and the same hash.
//! - The pad holds and hands no load to the soil beside it: soil vertices match a world with no pad
//!   bit for bit. A disk overhanging the patch edge puts on the vertices left only their own share.
//! - Below the bearing, on rock, off the patch, sideways or pulling up: nothing moves.
//! - The changed rectangle, `EVENT_GROUND_CHANGED` (only on a world that sent a load), the save
//!   round trip, the rebase, 1, 2 and 8 threads, and a craft parked beside the patch woken by a
//!   load at its edge (`WAKE_GROUND`) while one far off stays parked.

use beam_core::command::*;
use beam_core::event::{EVENT_GROUND_CHANGED, EVENT_UNPARK};
use beam_core::maths::PI;
use beam_core::park::{NODE_PARKED, WAKE_GROUND};
use beam_core::planet_ground::{face_w, PATCH_N};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::surface_load::NO_CHANGE;
use beam_core::terrain::GRID_N;
use beam_core::world::World;

/// Stiffness, damping, friction, bearing (Pa), max depth (m).
const SAND: [Real; 5] = [5.0e6, 2.0e4, 0.55, 150e3, 0.5];
/// A landing pad: max depth zero, so it never moves.
const PAD: [Real; 5] = [5.0e7, 1.0e5, 0.8, 1.0e6, 0.0];
const CORNER: Real = -16.0;
const R: Real = 250.0;
const DU: Real = 1.0 / 1024.0;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn ok(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let r = apply(w, cmds);
    for (c, r) in cmds.iter().zip(&r) {
        assert_ne!(*r, REJECTED, "a command of kind {} was rejected", c.kind);
    }
    r
}

fn surface(row: u32, s: [Real; 5]) -> Command {
    rec(CMD_SET_SURFACE, row, 0, [s[0], s[1], s[2], s[3], s[4], 0.0])
}

fn load(c: Vec3, f: Vec3, radius: Real) -> Command {
    rec(CMD_SURFACE_LOAD, (radius * 1000.0).round() as u32, 0, [c.x, c.y, c.z, f.x, f.y, f.z])
}

/// The force that puts pressure `p` on a disk of radius `r`.
fn press(p: Real, r: Real) -> Real {
    p * PI * r * r
}

fn down(n: Real) -> Vec3 {
    Vec3::new(0.0, -n, 0.0)
}

/// Base-8 packing of up to sixteen material ids (`CMD_SURFACE_CELLS`).
fn pack(ids: &[u32]) -> Real {
    ids.iter().rev().fold(0.0, |acc, &id| acc * 8.0 + id as Real)
}

/// Flat rock, one 200 m cell, the grid at (-16, -16).
fn rock_world() -> World {
    let mut w = World::new();
    ok(&mut w, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0]), rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0])]);
    w
}

/// The same, the one cell sand.
fn sand_world() -> World {
    let mut w = World::new();
    ok(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0]),
            surface(1, SAND),
            rec(CMD_SURFACE_CELLS, 0, 1, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    w
}

/// Four by four 16 m cells from (-32, -32), sand but for the column `0 ≤ x ≤ 16`, a pad.
fn pad_world() -> World {
    let ids: Vec<u32> = (0..16).map(|k| if k % 4 == 2 { 2 } else { 1 }).collect();
    let mut w = World::new();
    ok(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 5, 5, [-32.0, -32.0, 16.0, 0.8, 0.0, 0.0]),
            surface(1, SAND),
            surface(2, PAD),
            rec(CMD_SURFACE_CELLS, 0, 16, [pack(&ids), 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    w
}

/// Sand rising at 20° along `x`: two by two 64 m cells from (-64, -64).
fn slope_world() -> World {
    let t = (20.0 as Real).to_radians().tan();
    let mut w = World::new();
    ok(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 3, 3, [-64.0, -64.0, 64.0, 0.8, 0.0, 0.0]),
            rec(CMD_TERRAIN_HEIGHTS, 0, 6, [0.0, 64.0 * t, 128.0 * t, 0.0, 64.0 * t, 128.0 * t]),
            rec(CMD_TERRAIN_HEIGHTS, 6, 3, [0.0, 64.0 * t, 128.0 * t, 0.0, 0.0, 0.0]),
            surface(1, SAND),
            rec(CMD_SURFACE_CELLS, 0, 4, [pack(&[1; 4]), 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    w
}

/// Sand rebased by whole grid cells before any load.
fn rebased_world() -> World {
    let mut w = sand_world();
    ok(&mut w, &[rec(CMD_REBASE, 0, 0, [4.0, 0.0, -2.5, 0.0, 0.0, 0.0])]);
    w
}

/// The 250 m planet, a 5-vertex face grid all sand, the fine patch centred on the north pole of
/// face `+y` (spacing `R / 1024`, about 0.24 m).
fn planet_world() -> World {
    let ones = pack(&[1; 16]);
    let mut w = World::new();
    ok(
        &mut w,
        &[
            rec(CMD_SET_PLANET, 0, 0, [0.0, -R, 0.0, R, 9.81, 0.0]),
            rec(CMD_SET_PLANET_GROUND, 0, 5, [0.8, 0.0, 0.0, 0.0, 0.0, 0.0]),
            surface(1, SAND),
            rec(CMD_SURFACE_CELLS, 0, 96, [ones; 6]),
            rec(CMD_SET_DEFORM_GRID, 2, 0, [-64.0 * DU, -64.0 * DU, DU, 0.0, 0.0, 0.0]),
        ],
    );
    w
}

fn planet_centre() -> Vec3 {
    Vec3::new(0.0, -R, 0.0)
}

fn unit(v: Vec3) -> Vec3 {
    v * (1.0 / v.length())
}

/// The ground point and inward unit along face `+y` at `(u, v)`.
fn on_planet(u: Real, v: Real) -> (Vec3, Vec3) {
    let d = unit(face_w(2, u, v));
    (planet_centre() + d * R, d * -1.0)
}

fn heights(w: &World) -> Vec<Real> {
    if let Some(g) = w.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        return g.heights.clone();
    }
    w.planet_ground.as_ref().unwrap().patch.as_ref().unwrap().heights.clone()
}

/// Sends `per_step` before each of `steps` steps.
fn run(mut w: World, per_step: &[Command], steps: usize) -> World {
    for _ in 0..steps {
        ok(&mut w, per_step);
        step(&mut w);
    }
    w
}

fn max_diff(a: &[Real], b: &[Real]) -> Real {
    a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0, Real::max)
}

fn ground_events(w: &World) -> usize {
    w.events.iter().filter(|e| e.kind == EVENT_GROUND_CHANGED).count()
}

/// 180 kPa over a 1 m disk: 1.2 times sand's bearing, a target of about 0.46 m.
const P: Real = 180e3;
/// Rounding of two half loads against one: 1.5 mPa on a 1 m footprint in sand (module docs).
const HALF_TOLERANCE: Real = 2.0 * 1.0 * 0.0015 / 150e3;

#[test]
fn two_half_loads_give_one_full_load() {
    let c = Vec3::new(0.0, 0.0, 0.0);
    let f = press(P, 1.0);
    let flat: [(&str, fn() -> World, Vec3); 4] = [
        ("flat sand", sand_world, c),
        ("pad edge", pad_world, c),
        ("20° slope", slope_world, Vec3::new(0.3, 0.0, 0.1)),
        ("rebased", rebased_world, Vec3::new(4.1, 0.0, -2.4)),
    ];
    let (pc, pn) = on_planet(0.0, 0.0);
    let scenes = flat.iter().map(|&(n, w, c)| (n, w, c, down(f))).chain([("planet patch", planet_world as fn() -> World, pc, pn * f)]);
    for (name, world, c, force) in scenes {
        let base = heights(&world());
        let full = heights(&run(world(), &[load(c, force, 1.0)], 12));
        let half = heights(&run(world(), &[load(c, force * 0.5, 1.0), load(c, force * 0.5, 1.0)], 12));
        let d = max_diff(&full, &half);
        let deepest = full.iter().zip(&base).map(|(h, b)| b - h).fold(0.0, Real::max);
        println!("{name}: deepest {deepest:.4} m, half against full {d:.2e} m");
        assert!(deepest > 0.2, "{name}: the load pressed only {deepest} m");
        assert!(d <= HALF_TOLERANCE, "{name}: two halves differ from the whole by {d} m");
    }
}

#[test]
fn the_flat_centre_sinks_to_the_stated_depth() {
    let mut w = sand_world();
    let r = ok(&mut w, &[load(Vec3::ZERO, down(press(P, 1.0)), 1.0)]);
    assert_eq!(r, vec![49], "a 1 m disk reaches the 49 vertices of the 4-step disk");
    let w = run(w, &[], 1);
    let w = run(w, &[load(Vec3::ZERO, down(press(P, 1.0)), 1.0)], 15);
    let p = ((press(P, 1.0) / (49.0 * 0.0625)) * 1000.0 + 0.5).floor() / 1000.0;
    let want = 2.0 * (p / SAND[3] - 1.0);
    let h = heights(&w)[64 + 64 * GRID_N];
    println!("centre: {:.6} m, stated {want:.6} m", -h);
    assert!((h + want).abs() < 1e-9, "centre at {h}, stated {}", -want);
}

/// Twelve loads of different centres, radii and directions, one pulling up.
fn some_loads() -> Vec<Command> {
    (0..12)
        .map(|k| {
            let k = k as Real;
            let c = Vec3::new(0.37 * k - 2.0, 0.0, 0.29 * k - 1.5);
            let f = Vec3::new(1.0e4 * (k - 6.0), -press(120e3 + 9e3 * k, 0.6 + 0.1 * (k % 4.0)), 2.0e4 * (k % 3.0));
            let f = if k == 5.0 { f * -1.0 } else { f };
            load(c, f, 0.6 + 0.1 * (k % 4.0))
        })
        .collect()
}

#[test]
fn any_order_of_the_loads_gives_the_same_bits() {
    let loads = some_loads();
    let rev: Vec<Command> = loads.iter().rev().cloned().collect();
    let mix: Vec<Command> = (0..loads.len()).map(|k| loads[(k * 5) % loads.len()]).collect();
    let a = run(pad_world(), &loads, 10);
    let b = run(pad_world(), &rev, 10);
    let c = run(pad_world(), &mix, 10);
    assert!(heights(&a).iter().any(|&h| h < -0.1), "the loads should have pressed");
    assert!(heights(&a) == heights(&b) && heights(&a) == heights(&c), "the order changed the ground");
    assert_eq!(state_hash(&a), state_hash(&b));
    assert_eq!(state_hash(&a), state_hash(&c));
}

#[test]
fn the_pad_holds_and_hands_no_load_to_the_soil() {
    let per = [load(Vec3::ZERO, down(press(P, 1.0)), 1.0)];
    let pad = heights(&run(pad_world(), &per, 12));
    let sand = heights(&run(sand_world(), &per, 12));
    let mut soil = 0;
    for j in 0..GRID_N {
        for i in 0..GRID_N {
            let v = i + j * GRID_N;
            if CORNER + i as Real * 0.25 < 0.0 {
                assert_eq!(pad[v].to_bits(), sand[v].to_bits(), "soil vertex {i},{j}");
                soil += (pad[v] < 0.0) as usize;
            } else {
                assert_eq!(pad[v], 0.0, "pad vertex {i},{j} moved");
            }
        }
    }
    assert!(soil > 10 && sand.iter().enumerate().any(|(v, &h)| v % GRID_N >= 64 && h < 0.0));
}

#[test]
fn a_disk_over_the_patch_edge_keeps_its_own_share() {
    let f = down(press(P, 1.0));
    let mut edge = sand_world();
    assert_eq!(ok(&mut edge, &[load(Vec3::new(CORNER, 0.0, 0.0), f, 1.0)]), vec![29], "29 of the 49 points are on the grid");
    let edge = heights(&run(run(edge, &[], 1), &[load(Vec3::new(CORNER, 0.0, 0.0), f, 1.0)], 11));
    let mid = heights(&run(sand_world(), &[load(Vec3::ZERO, f, 1.0)], 12));
    for dj in 0..9 {
        for di in 0..5 {
            let (e, m) = (di + (60 + dj) * GRID_N, 64 + di + (60 + dj) * GRID_N);
            assert_eq!(edge[e].to_bits(), mid[m].to_bits(), "edge vertex {di},{dj}");
        }
    }
    assert!(edge[64 * GRID_N] < -0.3);
}

#[test]
fn a_tiny_disk_presses_the_nearest_vertex() {
    let mut w = sand_world();
    // No lattice point within 5 cm: the nearest vertex takes it all, over its own cell's area
    // (2e4 N on 0.0625 m², 320 kPa).
    let c = Vec3::new(0.1, 0.0, 0.0);
    assert_eq!(ok(&mut w, &[load(c, down(2.0e4), 0.05)]), vec![1]);
    let h = heights(&run(w, &[load(c, down(2.0e4), 0.05)], 3));
    assert!(h[64 + 64 * GRID_N] < 0.0);
    assert_eq!(h.iter().filter(|&&x| x != 0.0).count(), 1);
}

#[test]
fn nothing_moves_that_should_hold() {
    let f = press(P, 1.0);
    let cases: [(&str, fn() -> World, Command, u32); 6] = [
        ("below the bearing", sand_world, load(Vec3::ZERO, down(press(100e3, 1.0)), 1.0), 49),
        ("rock", rock_world, load(Vec3::ZERO, down(f * 50.0), 1.0), 49),
        ("off the grid", sand_world, load(Vec3::new(40.0, 0.0, 0.0), down(f), 1.0), 0),
        ("sideways", sand_world, load(Vec3::ZERO, Vec3::new(f, 0.0, f), 1.0), 49),
        ("pulling up", sand_world, load(Vec3::ZERO, down(-f), 1.0), 49),
        ("on the pad", pad_world, load(Vec3::new(8.0, 0.0, 0.0), down(f * 50.0), 1.0), 49),
    ];
    for (name, world, c, reach) in cases {
        let mut w = world();
        let base = heights(&w);
        assert_eq!(ok(&mut w, &[c]), vec![reach], "{name}");
        let mut events = 0;
        for _ in 0..10 {
            step(&mut w);
            events += ground_events(&w);
            assert_eq!(w.loads.changed, NO_CHANGE, "{name}");
            ok(&mut w, &[c]);
        }
        assert!(heights(&w) == base, "{name}: the ground moved");
        assert_eq!(events, 0, "{name}");
    }
}

#[test]
fn bad_loads_are_rejected() {
    let f = down(1.0e5);
    let mut w = sand_world();
    let bad = [
        rec(CMD_SURFACE_LOAD, 0, 0, [0.0, 0.0, 0.0, f.x, f.y, f.z]),
        rec(CMD_SURFACE_LOAD, 1_000_001, 0, [0.0, 0.0, 0.0, f.x, f.y, f.z]),
        rec(CMD_SURFACE_LOAD, 1000, 1, [0.0, 0.0, 0.0, f.x, f.y, f.z]),
        rec(CMD_SURFACE_LOAD, 1000, 0, [Real::NAN, 0.0, 0.0, f.x, f.y, f.z]),
        rec(CMD_SURFACE_LOAD, 1000, 0, [0.0, 0.0, 0.0, f.x, Real::INFINITY, f.z]),
    ];
    assert!(apply(&mut w, &bad).iter().all(|&r| r == REJECTED));
    assert!(w.loads.list.is_empty() && !w.loads.ever);
    let mut empty = World::new();
    assert_eq!(apply(&mut empty, &[load(Vec3::ZERO, f, 1.0)]), vec![REJECTED]);
    // The largest radius is accepted.
    assert_ne!(apply(&mut w, &[rec(CMD_SURFACE_LOAD, 1_000_000, 0, [0.0, 0.0, 0.0, f.x, f.y, f.z])]), vec![REJECTED]);
}

#[test]
fn the_step_reports_what_moved() {
    let mut w = sand_world();
    ok(&mut w, &[load(Vec3::ZERO, down(press(P, 1.0)), 1.0)]);
    step(&mut w);
    assert!(w.loads.list.is_empty(), "the step empties the list");
    assert_eq!(w.loads.changed, [60, 60, 68, 68]);
    let e: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_GROUND_CHANGED).collect();
    assert_eq!(e.len(), 1);
    assert_eq!((e[0].index, e[0].value), (0, 0.0));
    step(&mut w);
    assert_eq!(w.loads.changed, NO_CHANGE);
    assert_eq!(ground_events(&w), 0);

    // Stamps alone fill the rectangle too, but a world that never sent a load gets no event.
    let mut s = sand_world();
    s.add_node(Vec3::new(0.0, 0.1, 0.0), 1.0 / 1000.0, 0.1);
    let (mut seen, mut events) = (false, 0);
    for _ in 0..60 {
        step(&mut s);
        seen |= s.loads.changed != NO_CHANGE;
        events += ground_events(&s);
    }
    assert!(seen, "the heavy node should have dented the grid");
    assert_eq!(events, 0);
}

#[test]
fn a_rebase_carries_the_loads_sent_before_it() {
    let f = down(press(P, 1.0));
    let (c, d) = (Vec3::new(1.3, 0.0, -0.7), Vec3::new(4.0, 0.0, -2.5));
    let shift = rec(CMD_REBASE, 0, 0, [d.x, d.y, d.z, 0.0, 0.0, 0.0]);
    let mut a = sand_world();
    ok(&mut a, &[load(c, f, 1.0), shift]);
    step(&mut a);
    let mut b = sand_world();
    ok(&mut b, &[shift, load(c + d, f, 1.0)]);
    step(&mut b);
    assert!(heights(&a).iter().any(|&h| h < 0.0));
    assert!(heights(&a) == heights(&b));
    assert_eq!(state_hash(&a), state_hash(&b));
}

#[test]
fn a_save_keeps_the_pending_loads() {
    let mut w = pad_world();
    ok(&mut w, &some_loads());
    let mut back = World::load(&w.save()).expect("the save loads");
    assert_eq!(back.loads.list, w.loads.list);
    assert_eq!(state_hash(&back), state_hash(&w));
    for _ in 0..5 {
        step(&mut w);
        step(&mut back);
        ok(&mut w, &some_loads());
        ok(&mut back, &some_loads());
    }
    assert!(heights(&w) == heights(&back));
    assert_eq!(state_hash(&w), state_hash(&back));
}

#[test]
fn one_two_and_eight_threads_agree() {
    let hash = |threads: u32| {
        let mut w = sand_world();
        w.threads = threads;
        for k in 0..6 {
            let n = w.add_node(Vec3::new(-3.0 + k as Real, 0.3, 0.5 * k as Real - 1.0), 1.0 / 200.0, 0.2);
            w.vel[n.index as usize] = Vec3::new(1.5, 0.0, 0.3 * k as Real);
        }
        let w = run(w, &some_loads(), 120);
        (state_hash(&w), heights(&w))
    };
    let (h1, g1) = hash(1);
    for t in [2, 8] {
        let (h, g) = hash(t);
        assert_eq!(h, h1, "{t} threads");
        assert!(g == g1, "{t} threads");
    }
}

#[test]
fn the_planet_patch_presses_and_reports() {
    let (c, n) = on_planet(0.0, 0.0);
    let mut w = planet_world();
    let reach = ok(&mut w, &[load(c, n * press(P, 1.0), 1.0)])[0];
    assert!((40..=60).contains(&reach), "reach {reach}");
    let (off, offn) = on_planet(200.0 * DU, 0.0);
    assert_eq!(ok(&mut w, &[load(off, offn * press(P, 1.0), 1.0)]), vec![0], "off the patch");
    step(&mut w);
    assert_eq!(ground_events(&w), 1);
    let w = run(w, &[load(c, n * press(P, 1.0), 1.0)], 11);
    let h = heights(&w)[64 + 64 * PATCH_N];
    assert!(h < -0.3, "the pole pressed only {h} m");
}

#[test]
fn a_parked_ball_beside_the_patch_wakes_when_its_edge_is_pressed() {
    let mut w = planet_world();
    let ball = |w: &mut World, u: Real| {
        let (g, inward) = on_planet(u, 0.0);
        let p = g - inward * 0.2;
        w.add_node(p, 0.1, 0.2).index
    };
    let near = ball(&mut w, 65.5 * DU);
    let far = ball(&mut w, 100.0 * DU);
    ok(&mut w, &[rec(CMD_SET_SLEEPING, 2, 0, [0.0; 6])]);
    let parked = |w: &World, n: u32| w.node_flags[n as usize] & NODE_PARKED != 0;
    let mut k = 0;
    while !(parked(&w, near) && parked(&w, far)) {
        step(&mut w);
        k += 1;
        assert!(k < 3000, "the balls never parked");
    }
    println!("both balls parked after {k} steps");
    let (c, n) = on_planet(62.0 * DU, 0.0);
    ok(&mut w, &[load(c, n * press(P, 1.0), 1.0)]);
    assert!(parked(&w, near) && parked(&w, far), "the load command itself wakes nothing");
    let mut woke = Vec::new();
    for _ in 0..2 {
        step(&mut w);
        woke.extend(w.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| (e.index, e.value)));
    }
    assert_eq!(woke, vec![(near, WAKE_GROUND as Real)]);
    assert!(parked(&w, far));
}
