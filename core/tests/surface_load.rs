//! Plan 030, phases 30.1 to 30.3 (and 30.6's wide sums): surface loads (`CMD_SURFACE_LOAD`, ABI 53), erosion
//! (`CMD_SET_EROSION`, ABI 54) and site restore (`CMD_PATCH_COMPACTION`, `CMD_PATCH_REMOVED`).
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
use beam_core::planet_ground::{face_of, face_uv, face_w, PATCH_N};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::surface_load::{ErosionRow, MAX_ERODE_PER_STEP, NO_CHANGE};
use beam_core::STEP_SECONDS;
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

// ---- Phases 30.2 and 30.3: erosion and site restore ----
//
// Sand (row 1) erodes with a loose depth of 2 cm, 1600 kg/m³, a 5 Pa threshold, 1e-6 m/s/Pa and a
// pressure share of 0.2. A sideways force `s · 49 · 0.0625` on a 1 m disk of the flat grid puts
// exactly `s` pascals of tangential stress on each of its 49 vertices, so each loses
// `1e-6 · (s − 5) / 60` metres a step, at most 1 cm. Heights are `base − removed − compaction`
// bit for bit (base 0 on the flat grid).

/// Loose depth, density, threshold, rate, pressure share.
const SAND_EROSION: [Real; 5] = [0.02, 1600.0, 5.0, 1.0e-6, 0.2];
/// One lattice vertex's ground area on the flat grid, m².
const A_V: Real = 0.0625;

fn erosion(row: u32, e: [Real; 5]) -> Command {
    rec(CMD_SET_EROSION, row, 0, [e[0], e[1], e[2], e[3], e[4], 0.0])
}

fn eroding(mut w: World, kappa: Real) -> World {
    let mut e = SAND_EROSION;
    e[4] = kappa;
    ok(&mut w, &[erosion(1, e)]);
    w
}

/// The sideways force that puts `s` pascals on each vertex of a 1 m disk of the flat grid.
fn sideways(s: Real) -> Vec3 {
    Vec3::new(s * 49.0 * A_V, 0.0, 0.0)
}

/// The depth one step takes off sand under `t` mPa of tangential and `p` mPa of normal stress.
fn sand_depth(t: Real, p: Real, kappa: Real) -> Real {
    let s = (t + kappa * p) / 1000.0;
    let d = SAND_EROSION[3] * (s - SAND_EROSION[2]) * STEP_SECONDS;
    d.min(MAX_ERODE_PER_STEP)
}

fn depths(w: &World) -> (Vec<Real>, Vec<Real>) {
    if let Some(g) = w.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        return (g.removed.clone(), g.compaction.clone());
    }
    let p = w.planet_ground.as_ref().unwrap().patch.as_ref().unwrap();
    (p.removed.clone(), p.compaction.clone())
}

fn ground_event(w: &World) -> (u32, Real) {
    let e: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_GROUND_CHANGED).collect();
    assert_eq!(e.len(), 1, "one ground event a step");
    (e[0].index, e[0].value)
}

const CENTRE: usize = 64 + 64 * GRID_N;

/// The `(tile_j, tile_i)` of every vertex with a removed depth, sorted and unique.
fn eroded_tiles(removed: &[Real]) -> Vec<(u32, u32)> {
    let mut t: Vec<_> = (0..removed.len()).filter(|&v| removed[v] > 0.0).map(|v| (((v / GRID_N) / 4) as u32, ((v % GRID_N) / 4) as u32)).collect();
    t.sort_unstable();
    t.dedup();
    t
}

#[test]
fn compaction_alone_gives_no_rows() {
    let mut w = eroding(sand_world(), 0.0);
    ok(&mut w, &[load(Vec3::ZERO, down(press(P, 1.0)), 1.0)]);
    step(&mut w);
    assert!(w.loads.rows.is_empty());
    assert_eq!(ground_event(&w), (0, 0.0));
    let (r, c) = depths(&w);
    assert!(r.iter().all(|&x| x == 0.0));
    let h = heights(&w);
    assert!(h[CENTRE] < -0.04);
    for v in 0..h.len() {
        assert_eq!(h[v], (0.0 - r[v]) - c[v], "vertex {v}");
    }
}

#[test]
fn a_sideways_load_scours_the_stated_depth() {
    let s = 2.0e5;
    let mut w = eroding(sand_world(), 0.2);
    ok(&mut w, &[load(Vec3::ZERO, sideways(s), 1.0)]);
    step(&mut w);
    let d = sand_depth(s * 1000.0, 0.0, 0.2);
    let (r, c) = depths(&w);
    let h = heights(&w);
    assert_eq!(r[CENTRE], d);
    assert_eq!(h[CENTRE], -d);
    assert!(c.iter().all(|&x| x == 0.0), "a sideways load compacts nothing");
    assert_eq!(r.iter().filter(|&&x| x > 0.0).count(), 49);
    // Vertices 60 to 68 each way, in six tiles (the disk misses the four corner tiles), in tile order.
    let rows = &w.loads.rows;
    let keys: Vec<_> = rows.iter().map(|r| (r.tile_j, r.tile_i)).collect();
    assert_eq!(keys, eroded_tiles(&r));
    assert_eq!(keys, vec![(15, 15), (15, 16), (16, 15), (16, 16), (16, 17), (17, 16)]);
    assert_eq!(rows.iter().map(|r| r.vertices).sum::<u32>(), 49);
    let mut mass = 0.0;
    for row in rows {
        assert_eq!(row.material, 1);
        assert_eq!(row.throw, [1.0, 0.0, 0.0]);
        assert!((row.volume - row.vertices as Real * d * A_V).abs() < 1e-15);
        assert_eq!(row.mass, row.volume * 1600.0);
        let x0 = CORNER + (4 * row.tile_i) as Real * 0.25;
        let z0 = CORNER + (4 * row.tile_j) as Real * 0.25;
        let [x, y, z] = row.point;
        // A volume-weighted mean of the tile's vertices: inside it, within rounding.
        let inside = |a: Real, lo: Real| a >= lo - 1e-12 && a <= lo + 0.75 + 1e-12;
        assert!(inside(x, x0) && inside(z, z0), "{row:?}");
        assert!((y + d).abs() < 1e-15, "{row:?}");
        mass += row.mass;
    }
    assert_eq!(ground_event(&w), (6, mass));
    let total: Real = r.iter().map(|&x| x * A_V * 1600.0).sum();
    assert!((mass - total).abs() <= 1e-12 * total, "{mass} against {total}");
}

#[test]
fn a_straight_down_load_erodes_only_through_the_pressure_share() {
    let mut w = eroding(sand_world(), 0.2);
    ok(&mut w, &[load(Vec3::ZERO, down(press(P, 1.0)), 1.0)]);
    step(&mut w);
    let rows = w.loads.rows.clone();
    assert_eq!(rows.len(), 6);
    assert!(rows.iter().all(|r| r.throw == [0.0; 3] && r.mass > 0.0), "a load with no sideways part throws nowhere");
    let (r, c) = depths(&w);
    let h = heights(&w);
    assert!(r[CENTRE] > 0.0 && c[CENTRE] > 0.0);
    for v in 0..h.len() {
        assert_eq!(h[v], (0.0 - r[v]) - c[v], "vertex {v}");
    }
}

#[test]
fn opposite_sideways_loads_erode_with_no_throw() {
    let s = 2.0e5;
    let mut w = eroding(sand_world(), 0.2);
    ok(&mut w, &[load(Vec3::ZERO, sideways(s), 1.0), load(Vec3::ZERO, sideways(s) * -1.0, 1.0)]);
    step(&mut w);
    assert_eq!(w.loads.rows.len(), 6);
    assert!(w.loads.rows.iter().all(|r| r.throw == [0.0; 3]));
    assert_eq!(depths(&w).0[CENTRE], sand_depth(2.0 * s * 1000.0, 0.0, 0.2), "the stresses add, the directions cancel");
}

#[test]
fn erosion_stops_at_the_loose_depth() {
    let push = [load(Vec3::ZERO, sideways(1.0e6), 1.0)];
    let w1 = run(eroding(sand_world(), 0.2), &push, 1);
    assert_eq!(depths(&w1).0[CENTRE], MAX_ERODE_PER_STEP, "a step takes at most 1 cm");
    let w = run(eroding(sand_world(), 0.2), &push, 2);
    let r = depths(&w).0;
    assert_eq!(r[CENTRE], SAND_EROSION[0]);
    assert_eq!(r.iter().cloned().fold(0.0, Real::max), SAND_EROSION[0]);
    let before = heights(&w);
    let w = run(w, &push, 3);
    assert!(w.loads.rows.is_empty());
    assert_eq!(ground_events(&w), 0, "nothing moved, so no event");
    assert!(heights(&w) == before);
}

/// Loads with normal and sideways parts on overlapping disks, two of them over the patch edge.
fn eroding_loads() -> Vec<Command> {
    let mut l = some_loads();
    for k in 0..6 {
        let a = k as Real * 1.1;
        let c = Vec3::new(3.0 * a.cos(), 0.0, 3.0 * a.sin());
        l.push(load(c, Vec3::new(2.0e5 * a.sin(), -press(P, 1.2), 1.5e5 * a.cos()), 1.2));
    }
    l.push(load(Vec3::new(15.8, 0.0, 2.0), Vec3::new(-3.0e5, -2.0e5, 0.0), 0.7));
    l.push(load(Vec3::new(-2.0, 0.0, -15.9), Vec3::new(0.0, -1.0e5, 4.0e5), 0.9));
    l
}

#[test]
fn any_order_of_the_loads_gives_the_same_table() {
    let mut loads = eroding_loads();
    let reversed: Vec<_> = loads.iter().rev().cloned().collect();
    let mut a = eroding(pad_world(), 0.2);
    let mut b = eroding(pad_world(), 0.2);
    let mut c = eroding(pad_world(), 0.2);
    let mut interleaved = Vec::new();
    while !loads.is_empty() {
        interleaved.push(loads.remove(loads.len() / 2));
    }
    for _ in 0..4 {
        ok(&mut a, &eroding_loads());
        ok(&mut b, &reversed);
        ok(&mut c, &interleaved);
        step(&mut a);
        step(&mut b);
        step(&mut c);
        assert!(!a.loads.rows.is_empty());
        assert_eq!(a.loads.rows, b.loads.rows);
        assert_eq!(a.loads.rows, c.loads.rows);
    }
    assert!(heights(&a) == heights(&b) && heights(&a) == heights(&c));
    assert!(depths(&a) == depths(&b) && depths(&a) == depths(&c));
    assert_eq!(state_hash(&a), state_hash(&b));
    assert_eq!(state_hash(&a), state_hash(&c));
}

/// Phase 30.6: the sums run in `i64` until a step's loads could leave it, then widen to `i128`.
/// Two loads far past that range, overlapping, at the start, the end or the middle of the list
/// (so the step widens at its first load or after the others have summed narrow) give the same
/// ground, table and hash.
#[test]
fn loads_past_the_64_bit_sums_give_the_same_bits_in_any_order() {
    let huge = [
        load(Vec3::new(-1.0, 0.0, 0.5), Vec3::new(1.0e21, -1.0e22, -3.0e21), 0.8),
        load(Vec3::new(-0.6, 0.0, 0.7), Vec3::new(-2.0e21, -5.0e21, 1.0e21), 1.1),
    ];
    let base = eroding_loads();
    let first: Vec<_> = huge.iter().chain(base.iter()).cloned().collect();
    let last: Vec<_> = base.iter().chain(huge.iter().rev()).cloned().collect();
    let mut middle = base.clone();
    middle.insert(4, huge[1]);
    middle.insert(9, huge[0]);
    let mut worlds = [eroding(sand_world(), 0.2), eroding(sand_world(), 0.2), eroding(sand_world(), 0.2)];
    for _ in 0..4 {
        for (w, l) in worlds.iter_mut().zip([&first, &last, &middle]) {
            ok(w, l);
            step(w);
        }
        assert!(!worlds[0].loads.rows.is_empty());
        assert_eq!(worlds[0].loads.rows, worlds[1].loads.rows);
        assert_eq!(worlds[0].loads.rows, worlds[2].loads.rows);
    }
    let [a, b, c] = &worlds;
    assert!(heights(a).iter().any(|&h| h < -0.1), "the huge loads should have pressed");
    assert!(heights(a) == heights(b) && heights(a) == heights(c), "the order changed the ground");
    assert!(depths(a) == depths(b) && depths(a) == depths(c));
    assert_eq!(state_hash(a), state_hash(b));
    assert_eq!(state_hash(a), state_hash(c));
}

#[test]
fn the_tables_account_for_every_kilogram() {
    let mut w = eroding(pad_world(), 0.2);
    let mut mass = 0.0;
    for _ in 0..12 {
        ok(&mut w, &eroding_loads());
        step(&mut w);
        let rows: Real = w.loads.rows.iter().map(|r| r.mass).sum();
        assert_eq!(ground_event(&w).1, rows);
        mass += rows;
    }
    let total: Real = depths(&w).0.iter().map(|&x| x * A_V * 1600.0).sum();
    assert!(total > 0.0);
    assert!((mass - total).abs() <= 1e-9 * total, "{mass} kg in the tables, {total} kg gone");
    // The pad column (x from 0 to 16) lost nothing.
    let (r, _) = depths(&w);
    for j in 0..GRID_N {
        for i in 64..GRID_N {
            assert_eq!(r[i + j * GRID_N], 0.0, "pad vertex ({i}, {j})");
        }
    }
}

#[test]
fn bad_erosion_and_depth_commands_are_rejected() {
    let mut w = sand_world();
    let good = SAND_EROSION;
    let bad = |k: usize, x: Real| {
        let mut e = good;
        e[k] = x;
        erosion(1, e)
    };
    let r = apply(&mut w, &[erosion(0, good), erosion(8, good), bad(0, -1.0), bad(1, Real::NAN), bad(3, -1e-6), bad(4, 1.5), bad(2, Real::INFINITY)]);
    assert!(r.iter().all(|&x| x == REJECTED), "{r:?}");
    assert!(!w.loads.ever, "a rejected command starts nothing");
    assert_eq!(apply(&mut World::new(), &[erosion(1, good)]), vec![REJECTED], "no ground");
    ok(&mut w, &[erosion(7, good), erosion(1, good)]);
    assert!(w.loads.ever);

    let depth = |kind: u32, first: u32, d: &[Real]| {
        let mut f = [0.0; 6];
        f[..d.len()].copy_from_slice(d);
        rec(kind, first, d.len() as u32, f)
    };
    let last = (GRID_N * GRID_N) as u32;
    let r = apply(
        &mut w,
        &[
            depth(CMD_PATCH_COMPACTION, 0, &[]),
            rec(CMD_PATCH_COMPACTION, 0, 7, [0.1; 6]),
            depth(CMD_PATCH_COMPACTION, last - 1, &[0.1, 0.1]),
            depth(CMD_PATCH_COMPACTION, 5, &[-0.1]),
            depth(CMD_PATCH_COMPACTION, 5, &[Real::NAN]),
            depth(CMD_PATCH_COMPACTION, 5, &[0.51]),
            depth(CMD_PATCH_REMOVED, 5, &[0.021]),
            depth(CMD_PATCH_COMPACTION, last - 2, &[0.5, 0.1]),
            depth(CMD_PATCH_REMOVED, 7, &[0.02, 0.0, 0.01]),
        ],
    );
    assert_eq!(r, vec![REJECTED, REJECTED, REJECTED, REJECTED, REJECTED, REJECTED, REJECTED, 1, 1]);
    let (rm, c) = depths(&w);
    let h = heights(&w);
    assert_eq!((c[last as usize - 2], c[last as usize - 1]), (0.5, 0.1));
    assert_eq!((rm[7], rm[8], rm[9]), (0.02, 0.0, 0.01));
    assert_eq!(h[7], -0.02);
    assert_eq!(h[last as usize - 2], -0.5);

    // A hard vertex takes only zero. Vertex 64 of a row of the pad world touches the pad.
    let mut p = eroding(pad_world(), 0.2);
    let v = (64 + 10 * GRID_N) as u32;
    let r = apply(&mut p, &[depth(CMD_PATCH_COMPACTION, v, &[0.01]), depth(CMD_PATCH_REMOVED, v, &[0.01]), depth(CMD_PATCH_COMPACTION, v, &[0.0])]);
    assert_eq!(r, vec![REJECTED, REJECTED, 1]);
    assert_eq!(apply(&mut rock_world(), &[depth(CMD_PATCH_REMOVED, 0, &[0.0])]), vec![1], "zero is always a depth");
}

/// The patch's compaction and removed depths as restore records, six nonzero values a record.
fn restore(removed: &[Real], compaction: &[Real]) -> Vec<Command> {
    let mut out = Vec::new();
    for (kind, d) in [(CMD_PATCH_REMOVED, removed), (CMD_PATCH_COMPACTION, compaction)] {
        let mut v = 0;
        while v < d.len() {
            if d[v] == 0.0 {
                v += 1;
                continue;
            }
            let first = v;
            let mut f = [0.0; 6];
            let mut k = 0;
            while v < d.len() && k < 6 && d[v] != 0.0 {
                f[k] = d[v];
                k += 1;
                v += 1;
            }
            out.push(rec(kind, first as u32, k as u32, f));
        }
    }
    out
}

#[test]
fn a_landing_site_comes_back_bit_for_bit() {
    let w = run(eroding(sand_world(), 0.2), &eroding_loads(), 15);
    let (h, (r, c), hash) = (heights(&w), depths(&w), state_hash(&w));
    assert!(r.iter().any(|&x| x > 0.0) && c.iter().any(|&x| x > 0.0));
    let mut w = w;
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [40.0, 40.0, 0.0, 0.0, 0.0, 0.0])]);
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0])]);
    assert!(heights(&w).iter().all(|&x| x == 0.0), "a fresh grid is flat");
    ok(&mut w, &restore(&r, &c));
    assert!(heights(&w) == h);
    assert!(depths(&w) == (r, c));
    assert_eq!(state_hash(&w), hash);
}

#[test]
fn a_planet_site_comes_back_bit_for_bit() {
    let (c0, n) = on_planet(0.0, 0.0);
    let t = unit(n.cross(Vec3::new(0.0, 0.0, 1.0)));
    let loads = [load(c0, n * press(P, 1.0) + t * 4.0e5, 1.0), load(on_planet(10.0 * DU, 5.0 * DU).0, t * -6.0e5, 0.8)];
    let w = run(eroding(planet_world(), 0.2), &loads, 10);
    let (h, (r, c), hash) = (heights(&w), depths(&w), state_hash(&w));
    assert!(r.iter().any(|&x| x > 0.0) && c.iter().any(|&x| x > 0.0));
    let mut w = w;
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, 2, 0, [200.0 * DU, -64.0 * DU, DU, 0.0, 0.0, 0.0])]);
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, 2, 0, [-64.0 * DU, -64.0 * DU, DU, 0.0, 0.0, 0.0])]);
    assert!(heights(&w) != h);
    ok(&mut w, &restore(&r, &c));
    assert!(heights(&w) == h);
    assert!(depths(&w) == (r, c));
    assert_eq!(state_hash(&w), hash);
}

#[test]
fn a_reanchor_across_a_face_seam_keeps_what_eroded() {
    // The patch astride face +y's edge u = 1, scoured just before the seam.
    let mut w = eroding(planet_world(), 0.2);
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, 2, 0, [1.0 - 64.0 * DU, -64.0 * DU, DU, 0.0, 0.0, 0.0])]);
    let (c0, n) = on_planet(1.0 - 2.0 * DU, 0.0);
    let t = unit(n.cross(Vec3::new(0.0, 0.0, 1.0)));
    let w = run(w, &[load(c0, t * 4.0e5 + n * press(P, 1.0), 1.0)], 6);
    let (r0, c0) = depths(&w);
    let deepest = r0.iter().cloned().fold(0.0, Real::max);
    assert!(deepest > 0.0 && c0.iter().any(|&x| x > 0.0));
    // Re-anchor on the next face, the window round where the seam crosses v = 0.
    let next = face_of(face_w(2, 1.0 + 1e-9, 0.0));
    assert_ne!(next, 2);
    let (su, sv) = face_uv(next, face_w(2, 1.0, 0.0)).unwrap();
    let corner = |x: Real| ((x / DU).floor() - 64.0) * DU;
    let (u0, v0) = (corner(su), corner(sv));
    let mut w = w;
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, next as u32, 1, [u0, v0, DU, 0.0, 0.0, 0.0])]);
    let (r, c) = depths(&w);
    assert_eq!(r.iter().cloned().fold(0.0, Real::max), deepest, "the deepest scour is carried, never made shallower");
    assert!(c.iter().all(|&x| x >= 0.0) && c.iter().any(|&x| x > 0.0));
    // The re-anchored site restores onto a fresh patch at the same place, bit for bit.
    let h = heights(&w);
    ok(&mut w, &[rec(CMD_SET_DEFORM_GRID, next as u32, 0, [u0, v0, DU, 0.0, 0.0, 0.0])]);
    assert!(heights(&w) != h);
    ok(&mut w, &restore(&r, &c));
    assert!(heights(&w) == h);
}

#[test]
fn a_save_mid_erosion_runs_on_to_the_same_bits() {
    let mut w = run(eroding(pad_world(), 0.2), &eroding_loads(), 10);
    ok(&mut w, &eroding_loads());
    let mut back = World::load(&w.save()).expect("the save loads");
    assert_eq!(back.loads.erosion, w.loads.erosion);
    assert_eq!(back.loads.rows, w.loads.rows);
    assert!(depths(&back) == depths(&w));
    assert_eq!(state_hash(&back), state_hash(&w));
    for k in 0..300 {
        step(&mut w);
        step(&mut back);
        assert_eq!(w.loads.rows, back.loads.rows, "step {k}");
        if k % 3 == 0 {
            ok(&mut w, &eroding_loads());
            ok(&mut back, &eroding_loads());
        }
    }
    assert!(heights(&w) == heights(&back));
    assert_eq!(state_hash(&w), state_hash(&back));
}

#[test]
fn erosion_with_one_two_and_eight_threads_agrees() {
    let hash = |threads: u32| {
        let mut w = eroding(pad_world(), 0.2);
        w.threads = threads;
        for k in 0..6 {
            let n = w.add_node(Vec3::new(-3.0 + k as Real, 0.3, 0.5 * k as Real - 1.0), 1.0 / 200.0, 0.2);
            w.vel[n.index as usize] = Vec3::new(1.5, 0.0, 0.3 * k as Real);
        }
        let mut rows: Vec<ErosionRow> = Vec::new();
        for _ in 0..60 {
            ok(&mut w, &eroding_loads());
            step(&mut w);
            rows.extend(&w.loads.rows);
        }
        (state_hash(&w), heights(&w), rows)
    };
    let (h1, g1, r1) = hash(1);
    assert!(!r1.is_empty());
    for t in [2, 8] {
        let (h, g, r) = hash(t);
        assert_eq!(h, h1, "{t} threads");
        assert!(g == g1, "{t} threads");
        assert!(r == r1, "{t} threads");
    }
}

#[test]
fn a_parked_ball_beside_a_scoured_hole_wakes() {
    let mut w = eroding(planet_world(), 0.2);
    let ball = |w: &mut World, u: Real| {
        let (g, inward) = on_planet(u, 0.0);
        w.add_node(g - inward * 0.2, 0.1, 0.2).index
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
    let (c, n) = on_planet(62.0 * DU, 0.0);
    let t = unit(n.cross(Vec3::new(0.0, 0.0, 1.0)));
    ok(&mut w, &[load(c, t * 4.0e5, 1.0)]);
    let mut woke = Vec::new();
    for _ in 0..2 {
        step(&mut w);
        woke.extend(w.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| (e.index, e.value)));
    }
    assert!(depths(&w).0.iter().any(|&x| x > 0.0), "the load should have scoured");
    assert_eq!(woke, vec![(near, WAKE_GROUND as Real)]);
    assert!(parked(&w, far));
}

/// The scene `test/surface-load.test.ts` builds through the package: its hash after 120 steps must
/// match WebAssembly's.
pub const WASM_SCENE_HASH: u64 = 0xbbe5_19ed_0631_e90a;

#[test]
fn the_wasm_scene_hashes_as_native() {
    let mut w = eroding(sand_world(), 0.2);
    let loads = [load(Vec3::new(0.3, 0.0, -0.2), Vec3::new(2.0e5, -press(P, 1.0), -1.0e5), 1.0), load(Vec3::new(-1.1, 0.0, 0.6), Vec3::new(-3.0e5, 0.0, 0.0), 0.75)];
    let mut mass = 0.0;
    for _ in 0..120 {
        ok(&mut w, &loads);
        step(&mut w);
        mass += w.loads.rows.iter().map(|r| r.mass).sum::<Real>();
    }
    let hash = state_hash(&w);
    println!("wasm scene: hash {hash:#018x}, {mass} kg eroded");
    assert_eq!(hash, WASM_SCENE_HASH);
}
