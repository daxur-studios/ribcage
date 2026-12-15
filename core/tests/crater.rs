//! Plan 022, phase 22.3b: craters (`CMD_SET_CRATER`, ABI 59; the law in `core/src/crater.rs`).
//!
//! Scenes as `surface_load.rs`'s: flat sand under a 32 m deform grid (corner at -16 m, so the
//! origin is vertex 64 of both axes, 0.25 m apart); the same with a hard pad on the terrain column
//! `0 ≤ x ≤ 16`; and the 250 m planet's fine patch, sand, at its north pole.
//!
//! Expected values. Sand's row craters with dry ground's `K` = 18.288 / (5e5)^0.3 (Glasstone and
//! Dolan §6.09: 1 kt, 5e5 kg of TNT as a blast, leaves 60 ft of radius), depth half the radius.
//! 100 kg at the surface: `R` = 1.420 m, `D` = 0.710 m; the cut-off is 0.287 m above the
//! charge's underside, the charge 0.246 m in radius.
//!
//! - The centre vertex is cut by `D` exactly and its height is `−D`; the farthest cut vertex is
//!   within one lattice step inside `R`; the volume is the paraboloid's, `π R² D / 2`, within 5 %;
//!   the rows' mass is the volume times the density and `EVENT_GROUND_CHANGED` carries it.
//! - Raised under the cut-off the crater shrinks as the law says; above it, nothing.
//! - A world with no crater row, or a blast over the pad, cuts nothing; vertices touching the pad
//!   keep their height when a crater beside it reaches them.
//! - 1 kt on the 32 m grid is clipped to it; the dig depth stops the cut.
//! - The save carries the rows and the depths; the hash takes the rows only once one craters.
//! - A craft parked beside a crater that runs off the patch wakes with `WAKE_GROUND`; one far off
//!   stays parked. A ball resting where the crater opens drops into it.
//! - The presets of `src/surface.ts` match the law.

use beam_core::command::*;
use beam_core::crater::{charge_radius, cutoff, size, Craters};
use beam_core::event::{EVENT_GROUND_CHANGED, EVENT_UNPARK};
use beam_core::maths::PI;
use beam_core::park::{NODE_PARKED, WAKE_GROUND};
use beam_core::planet_ground::{face_w, PATCH_N};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::terrain::GRID_N;
use beam_core::world::World;

/// Stiffness, damping, friction, bearing (Pa), max depth (m).
const SAND: [Real; 5] = [5.0e6, 2.0e4, 0.55, 150e3, 0.5];
/// A landing pad: max depth zero, so it never moves.
const PAD: [Real; 5] = [5.0e7, 1.0e5, 0.8, 1.0e6, 0.0];
const CORNER: Real = -16.0;
const R: Real = 250.0;
const DU: Real = 1.0 / 1024.0;
/// Dry ground's `K`, m per kg^0.3.
const K_DRY: Real = 0.3568;
/// Radius share, dig depth (m), density (kg/m³) of the sand row.
const SAND_CRATER: [Real; 4] = [K_DRY, 0.5, 100.0, 1600.0];
/// One lattice vertex's ground area on the flat grid, m².
const A_V: Real = 0.0625;
const CENTRE: usize = 64 + 64 * GRID_N;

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

fn crater(row: u32, c: [Real; 4]) -> Command {
    rec(CMD_SET_CRATER, row, 0, [c[0], c[1], c[2], c[3], 0.0, 0.0])
}

/// A blast of `kg` of TNT at `c`, reaching `radius` metres.
fn blast(c: Vec3, kg: Real, radius: Real) -> Command {
    rec(CMD_BLAST, u32::MAX, 0, [c.x, c.y, c.z, kg, radius, 0.0])
}

/// Base-8 packing of up to sixteen material ids (`CMD_SURFACE_CELLS`).
fn pack(ids: &[u32]) -> Real {
    ids.iter().rev().fold(0.0, |acc, &id| acc * 8.0 + id as Real)
}

/// Flat sand, one 200 m cell, the grid at (-16, -16); no crater row.
fn plain_sand() -> World {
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

/// The same, sand cratering.
fn sand_world() -> World {
    let mut w = plain_sand();
    ok(&mut w, &[crater(1, SAND_CRATER)]);
    w
}

/// Four by four 16 m cells from (-32, -32), sand but for the column `0 ≤ x ≤ 16`, a pad; both rows
/// given a crater law, so only the pad's hardness keeps it.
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
            crater(1, SAND_CRATER),
            crater(2, SAND_CRATER),
        ],
    );
    w
}

/// The 250 m planet, all sand cratering, the fine patch centred on the north pole of face `+y`.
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
            crater(1, SAND_CRATER),
        ],
    );
    w
}

fn table() -> Craters {
    let mut c = Craters::default();
    c.radius[1] = SAND_CRATER[0];
    c.depth[1] = SAND_CRATER[1];
    c.dig[1] = SAND_CRATER[2];
    c.density[1] = SAND_CRATER[3];
    c
}

fn depths(w: &World) -> (Vec<Real>, Vec<Real>) {
    if let Some(g) = w.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        return (g.removed.clone(), g.compaction.clone());
    }
    let p = w.planet_ground.as_ref().unwrap().patch.as_ref().unwrap();
    (p.removed.clone(), p.compaction.clone())
}

fn heights(w: &World) -> Vec<Real> {
    if let Some(g) = w.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        return g.heights.clone();
    }
    w.planet_ground.as_ref().unwrap().patch.as_ref().unwrap().heights.clone()
}

fn ground_mass(w: &World) -> Real {
    w.events.iter().filter(|e| e.kind == EVENT_GROUND_CHANGED).map(|e| e.value).sum()
}

/// The flat grid distance of vertex `v` from the origin, m.
fn from_origin(v: usize) -> Real {
    let (i, j) = ((v % GRID_N) as Real - 64.0, (v / GRID_N) as Real - 64.0);
    0.25 * (i * i + j * j).sqrt()
}

#[test]
fn the_law_gives_the_stated_sizes() {
    let c = table();
    let (r, d) = size(&c, 1, 100.0, 0.0).unwrap();
    println!("100 kg at the surface: R {r:.4} m, D {d:.4} m, cut-off {:.4} m, charge {:.4} m", cutoff(100.0), charge_radius(100.0));
    assert!((r - 1.4205).abs() < 1e-3 && (d - 0.5 * r).abs() < 1e-12);
    // The 1 kt anchor, and 1 Mt's cut-off at 450 ft.
    let (r, d) = size(&c, 1, 5.0e5, 0.0).unwrap();
    assert!((r - 18.288).abs() < 0.01, "1 kt gives {r} m");
    assert!((d - 9.144).abs() < 0.01);
    assert!((cutoff(5.0e8) - 137.16).abs() < 1e-9);
    // A buried charge craters as one at the surface; raised, it shrinks; past the cut-off, none.
    assert_eq!(size(&c, 1, 100.0, -3.0), size(&c, 1, 100.0, 0.0));
    let h = 0.4;
    let s = 1.0 - (h - charge_radius(100.0)) / cutoff(100.0);
    let (r0, d0) = size(&c, 1, 100.0, 0.0).unwrap();
    let (r, d) = size(&c, 1, 100.0, h).unwrap();
    assert!((r - r0 * s).abs() < 1e-12 && (d - d0 * s * s).abs() < 1e-12);
    assert_eq!(size(&c, 1, 100.0, charge_radius(100.0) + cutoff(100.0) + 1e-6), None);
    // No law, no crater; nor for no yield.
    assert_eq!(size(&c, 2, 100.0, 0.0), None);
    assert_eq!(size(&c, 1, 0.0, 0.0), None);
}

#[test]
fn a_surface_blast_cuts_the_stated_bowl() {
    let mut w = sand_world();
    ok(&mut w, &[blast(Vec3::ZERO, 100.0, 30.0)]);
    step(&mut w);
    let (r, d) = size(&table(), 1, 100.0, 0.0).unwrap();
    let (removed, compaction) = depths(&w);
    assert_eq!(removed[CENTRE], d, "the centre is cut by D");
    assert_eq!(heights(&w)[CENTRE], -d);
    assert!(compaction.iter().all(|&x| x == 0.0));
    let cut: Vec<usize> = (0..removed.len()).filter(|&v| removed[v] > 0.0).collect();
    let far = cut.iter().map(|&v| from_origin(v)).fold(0.0, Real::max);
    assert!(far < r && far > r - 0.25, "the farthest cut vertex is {far} m out, R {r}");
    let volume: Real = removed.iter().sum::<Real>() * A_V;
    let bowl = PI * r * r * d / 2.0;
    println!("100 kg: {} vertices cut, {volume:.4} m³ against the paraboloid's {bowl:.4} m³", cut.len());
    assert!((volume / bowl - 1.0).abs() < 0.05);
    let rows: Real = w.loads.rows.iter().map(|r| r.mass).sum();
    assert!((rows - volume * 1600.0).abs() < 1e-9 * rows);
    assert!(w.loads.rows.iter().all(|r| r.material == 1 && r.mass > 0.0));
    assert_eq!(ground_mass(&w), rows);
    let e: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_GROUND_CHANGED).collect();
    assert_eq!((e.len(), e[0].index as usize), (1, w.loads.rows.len()));
    // The throw is out and up: the rows' summed throw points up, each has a part up.
    assert!(w.loads.rows.iter().all(|r| r.throw[1] > 0.0));
    // The next step cuts nothing more.
    step(&mut w);
    assert!(w.loads.rows.is_empty() && depths(&w).0 == removed);
}

#[test]
fn a_raised_blast_cuts_less_and_one_past_the_cutoff_none() {
    let at = |y: Real| {
        let mut w = sand_world();
        ok(&mut w, &[blast(Vec3::new(0.0, y, 0.0), 100.0, 30.0)]);
        step(&mut w);
        depths(&w).0[CENTRE]
    };
    let (_, d) = size(&table(), 1, 100.0, 0.4).unwrap();
    assert_eq!(at(0.4), d);
    assert!(d < 0.25 * at(0.0));
    let past = charge_radius(100.0) + cutoff(100.0) + 0.01;
    let mut w = sand_world();
    ok(&mut w, &[blast(Vec3::new(0.0, past, 0.0), 100.0, 30.0)]);
    step(&mut w);
    assert!(depths(&w).0.iter().all(|&x| x == 0.0));
    assert!(w.loads.rows.is_empty());
}

#[test]
fn no_crater_row_no_crater() {
    let mut w = plain_sand();
    let hash = state_hash(&w);
    ok(&mut w, &[blast(Vec3::ZERO, 100.0, 30.0)]);
    step(&mut w);
    assert!(depths(&w).0.iter().all(|&x| x == 0.0));
    assert!(w.loads.rows.is_empty() && !w.loads.ever);
    assert_eq!(w.events.iter().filter(|e| e.kind == EVENT_GROUND_CHANGED).count(), 0);
    // A crater row changes the hash even before any blast; a world with none hashes as before.
    let mut a = plain_sand();
    assert_eq!(state_hash(&a), hash);
    ok(&mut a, &[crater(1, SAND_CRATER)]);
    assert_ne!(state_hash(&a), hash);
}

#[test]
fn the_pad_never_craters() {
    // Over the pad: the centre's cell is hard, no crater at all.
    let mut w = pad_world();
    ok(&mut w, &[blast(Vec3::new(8.0, 0.0, 0.0), 100.0, 30.0)]);
    step(&mut w);
    assert!(depths(&w).0.iter().all(|&x| x == 0.0));
    // Beside it: the sand is cut, the vertices touching the pad (x ≥ 0) keep their height.
    let mut w = pad_world();
    ok(&mut w, &[blast(Vec3::new(-0.5, 0.0, 0.0), 100.0, 30.0)]);
    step(&mut w);
    let removed = depths(&w).0;
    let row = 64 * GRID_N;
    assert!(removed[row + 62] > 0.5, "the sand under the blast is cut {} m", removed[row + 62]);
    assert!((64..70).all(|i| removed[row + i] == 0.0), "a vertex on the pad was cut");
}

#[test]
fn a_kiloton_is_clipped_to_the_grid_and_the_dig_depth_holds() {
    let mut w = sand_world();
    ok(&mut w, &[blast(Vec3::ZERO, 5.0e5, 100.0)]);
    step(&mut w);
    let (r, d) = size(&table(), 1, 5.0e5, 0.0).unwrap();
    let removed = depths(&w).0;
    // The edge's midpoint is 16 m out, inside R; the corner, 22.6 m out, past it.
    let edge = 64 * GRID_N;
    let want = d * (1.0 - (16.0 / r) * (16.0 / r));
    println!("1 kt: R {r:.2} m, D {d:.2} m; the edge cut {:.3} m (stated {want:.3}), the centre {:.3} m", removed[edge], removed[CENTRE]);
    assert!((removed[edge] - want).abs() < 1e-9);
    assert_eq!(removed[0], 0.0);
    assert_eq!(removed[CENTRE], d);
    // A row that digs only 1 m stops there.
    let mut w = sand_world();
    ok(&mut w, &[crater(1, [K_DRY, 0.5, 1.0, 1600.0]), blast(Vec3::ZERO, 5.0e5, 100.0)]);
    step(&mut w);
    let removed = depths(&w).0;
    assert_eq!(removed[CENTRE], 1.0);
    assert!(removed.iter().all(|&x| x <= 1.0));
    // A second blast there cuts no deeper.
    ok(&mut w, &[blast(Vec3::ZERO, 100.0, 30.0)]);
    step(&mut w);
    assert_eq!(depths(&w).0[CENTRE], 1.0);
}

#[test]
fn a_planet_patch_craters() {
    let mut w = planet_world();
    let ground = Vec3::new(0.0, -R, 0.0) + face_w(2, 0.0, 0.0) * (R / face_w(2, 0.0, 0.0).length());
    ok(&mut w, &[blast(ground, 100.0, 30.0)]);
    step(&mut w);
    let (_, d) = size(&table(), 1, 100.0, 0.0).unwrap();
    let removed = depths(&w).0;
    let centre = 64 + 64 * PATCH_N;
    println!("planet pole: centre cut {:.4} m, D {d:.4} m", removed[centre]);
    assert!(removed[centre] > 0.97 * d && removed[centre] <= d);
    assert!(!w.loads.rows.is_empty() && ground_mass(&w) > 0.0);
}

#[test]
fn a_save_between_blasts_runs_on_to_the_same_bits() {
    let mut w = sand_world();
    ok(&mut w, &[blast(Vec3::new(-2.0, 0.0, 1.0), 100.0, 30.0), blast(Vec3::new(1.5, 0.1, -0.5), 40.0, 30.0)]);
    step(&mut w);
    ok(&mut w, &[blast(Vec3::new(3.0, 0.0, 3.0), 60.0, 30.0)]);
    let mut back = World::load(&w.save()).expect("the save loads");
    assert_eq!(back.loads.craters, w.loads.craters);
    assert!(depths(&back) == depths(&w));
    assert_eq!(state_hash(&back), state_hash(&w));
    for k in 0..30 {
        step(&mut w);
        step(&mut back);
        assert_eq!(w.loads.rows, back.loads.rows, "step {k}");
    }
    assert!(heights(&w) == heights(&back));
    assert_eq!(state_hash(&w), state_hash(&back));
    // The craters' rows are restorable: removed depths past erosion's loose depth go back in.
    let mut fresh = sand_world();
    let removed = depths(&w).0;
    let mut cmds = Vec::new();
    let mut v = 0;
    while v < removed.len() {
        if removed[v] == 0.0 {
            v += 1;
            continue;
        }
        let first = v;
        let mut f = [0.0; 6];
        let mut k = 0;
        while v < removed.len() && k < 6 && removed[v] != 0.0 {
            f[k] = removed[v];
            k += 1;
            v += 1;
        }
        cmds.push(rec(CMD_PATCH_REMOVED, first as u32, k as u32, f));
    }
    ok(&mut fresh, &cmds);
    assert!(depths(&fresh).0 == removed);
    // Without the crater row the same depths are past sand's limit.
    let mut plain = plain_sand();
    assert!(apply(&mut plain, &cmds).iter().any(|&r| r == REJECTED));
}

/// The ground point and inward unit on the planet's face `+y` at `(u, v)`.
fn on_planet(u: Real, v: Real) -> (Vec3, Vec3) {
    let d = face_w(2, u, v);
    let d = d * (1.0 / d.length());
    (Vec3::new(0.0, -R, 0.0) + d * R, d * -1.0)
}

#[test]
fn a_parked_ball_beside_a_crater_at_the_patch_edge_wakes() {
    // A node on the patch itself never parks (its stamp keeps pressing): as `surface_load.rs`,
    // one ball just past the patch's edge and one far off.
    let mut w = planet_world();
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
    // 100 kg at 62 DU: the 1.42 m crater runs off the patch's edge. Its front reaches 0.3 m only,
    // so the ball wakes for the ground, not the blast.
    let (c, _) = on_planet(62.0 * DU, 0.0);
    ok(&mut w, &[blast(c, 100.0, 0.3)]);
    assert!(parked(&w, near) && parked(&w, far), "the command itself wakes nothing");
    let mut woke = Vec::new();
    for _ in 0..2 {
        step(&mut w);
        woke.extend(w.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| (e.index, e.value)));
    }
    let edge = 64 * PATCH_N + PATCH_N - 1;
    assert!(depths(&w).0[edge] > 0.0, "the crater should reach the patch's edge");
    assert_eq!(woke, vec![(near, WAKE_GROUND as Real)]);
    assert!(parked(&w, far));
}

#[test]
fn a_ball_in_the_crater_drops_into_it() {
    let mut w = sand_world();
    let ball = w.add_node(Vec3::new(1.0, 0.2, 0.0), 0.1, 0.2).index;
    for _ in 0..120 {
        step(&mut w);
    }
    let rest = w.pos[ball as usize].y;
    // The front reaches 0.3 m only: the ball moves for the ground alone.
    ok(&mut w, &[blast(Vec3::ZERO, 100.0, 0.3)]);
    for _ in 0..120 {
        step(&mut w);
    }
    let y = w.pos[ball as usize].y;
    println!("rested at {rest:.3} m, in the crater at {y:.3} m");
    assert!(y < rest - 0.15, "the ball rests at {y} m, from {rest} m");
}

#[test]
fn the_command_rejects_bad_rows() {
    let mut w = plain_sand();
    let bad = [
        crater(0, SAND_CRATER),
        crater(8, SAND_CRATER),
        rec(CMD_SET_CRATER, 1, 1, [K_DRY, 0.5, 100.0, 1600.0, 0.0, 0.0]),
        crater(1, [Real::NAN, 0.5, 100.0, 1600.0]),
        crater(1, [K_DRY, -0.5, 100.0, 1600.0]),
        crater(1, [K_DRY, 0.5, Real::INFINITY, 1600.0]),
    ];
    assert!(apply(&mut w, &bad).iter().all(|&r| r == REJECTED));
    assert!(!w.loads.craters.any());
    assert_eq!(apply(&mut World::new(), &[crater(1, SAND_CRATER)]), vec![REJECTED]);
    assert_eq!(ok(&mut w, &[crater(7, SAND_CRATER)]), vec![1]);
    assert!(w.loads.craters.craters(7));
}

#[test]
fn the_presets_match_the_law() {
    let ts = include_str!("../../src/surface.ts");
    let k = 18.288 / (5.0e5 as Real).powf(0.3);
    for (name, scale) in [("regolith", 1.0), ("sand", 1.0), ("soil", 1.0), ("gravel", 1.0), ("snow", 1.5), ("mud", 1.5)] {
        let line = ts.lines().find(|l| l.trim_start().starts_with(&format!("{name}: {{ name: '{name}', radiusK"))).unwrap_or_else(|| panic!("no {name} crater preset in src/surface.ts"));
        let got: Real = line.split("radiusK: ").nth(1).unwrap().split(',').next().unwrap().trim().parse().unwrap();
        assert!((got - k * scale).abs() < 1e-4, "{name}: {got}, the law gives {}", k * scale);
    }
}
