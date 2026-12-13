//! Plan 030, phase 30.5: every erosion preset inside its stated bands under two scripted loads.
//!
//! The bands, their sources and the scripts are in ER 030 (2026-12-13, "Tune and cost"). Both
//! scripts are one straight-down disk on flat ground at the deform grid's centre, one load a step:
//!
//! - **Descent:** 12 kN for 20 s (1,200 steps) while the nozzle drops from 10 m to 1 m at a
//!   steady rate; the footprint radius is `0.75 + 0.5 h` m, so 5.75 m down to 1.25 m.
//! - **Launch:** 16 kN for 5 s (300 steps) on a 1.5 m disk.
//!
//! The stresses (115 Pa to 2.4 kPa) stay under the compaction row's bearing (sand's, 50 kPa), so
//! the ground only erodes, through the pressure share `κ`. Measured: the kilograms in the erosion
//! tables, the deepest `removed`, and the farthest vertex from the axis with 1 mm or more removed.
//!
//! The presets are `EROSION_PRESETS` of `src/surface.ts`; [`PRESETS`] repeats them and the first
//! test reads that file so the two never part. Each script's final hash is pinned per material,
//! and each runs twice to the same bits.

use beam_core::command::*;
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::surface_load::MAX_ERODE_PER_STEP;
use beam_core::terrain::GRID_N;
use beam_core::world::World;

/// `SAND` of `src/surface.ts`: stiffness, damping, friction, bearing (Pa), max depth (m).
const SAND_ROW: [Real; 5] = [5.0e6, 2.0e4, 0.55, 50e3, 0.5];
/// A hard row for the pad: max depth zero, so it never compacts either.
const HARD_ROW: [Real; 5] = [5.0e7, 1.0e5, 0.8, 1.0e6, 0.0];
const CORNER: Real = -16.0;
const CELL: Real = 0.25;
const A_V: Real = CELL * CELL;

/// A preset: name, loose depth (m), density (kg/m³), scour threshold (Pa), rate (m/s/Pa), `κ`.
struct Preset {
    name: &'static str,
    e: [Real; 5],
}

/// `EROSION_PRESETS` of `src/surface.ts`, in its order.
const PRESETS: [Preset; 7] = [
    Preset { name: "regolith", e: [0.3, 1500.0, 2.0, 1.0e-5, 0.3] },
    Preset { name: "sand", e: [1.0, 1600.0, 5.0, 2.4e-5, 0.2] },
    Preset { name: "soil", e: [0.2, 1300.0, 50.0, 1.0e-5, 0.1] },
    Preset { name: "gravel", e: [0.3, 1800.0, 120.0, 8.0e-6, 0.1] },
    Preset { name: "snow", e: [1.5, 300.0, 3.0, 1.5e-4, 0.2] },
    Preset { name: "mud", e: [0.3, 1700.0, 50.0, 6.0e-6, 0.05] },
    Preset { name: "pad", e: [0.0, 2400.0, 0.0, 0.0, 0.0] },
];

/// A band, inclusive: mass (kg), depth (m), radius (m).
#[derive(Clone, Copy)]
struct Band {
    mass: (Real, Real),
    depth: (Real, Real),
    radius: (Real, Real),
}

const fn band(mass: (Real, Real), depth_cm: (Real, Real), radius: (Real, Real)) -> Band {
    Band { mass, depth: (depth_cm.0 / 100.0, depth_cm.1 / 100.0), radius }
}

const NONE: Band = band((0.0, 0.0), (0.0, 0.0), (0.0, 0.0));

/// ER 030's bands, per preset in [`PRESETS`] order: (descent, launch).
const BANDS: [(Band, Band); 7] = [
    (band((500.0, 3000.0), (1.0, 10.0), (2.0, 15.0)), band((100.0, 1500.0), (1.0, 10.0), (1.0, 3.0))),
    (band((1000.0, 5000.0), (3.0, 20.0), (3.0, 15.0)), band((300.0, 2000.0), (3.0, 20.0), (1.0, 3.0))),
    (band((20.0, 300.0), (0.2, 2.0), (0.5, 5.0)), band((10.0, 200.0), (0.2, 2.0), (1.0, 3.0))),
    (band((2.0, 100.0), (0.02, 0.5), (0.0, 2.0)), band((10.0, 150.0), (0.1, 1.0), (0.0, 3.0))),
    (band((500.0, 4000.0), (10.0, 60.0), (3.0, 15.0)), band((200.0, 2000.0), (10.0, 60.0), (1.0, 3.0))),
    (band((1.0, 50.0), (0.02, 0.5), (0.0, 2.0)), band((5.0, 100.0), (0.1, 1.0), (0.0, 3.0))),
    (NONE, NONE),
];

/// Each script's state hash at its end, per preset in [`PRESETS`] order: (descent, launch).
const HASHES: [(u64, u64); 7] = [
    (0x3686_02dd_a1e3_78b4, 0xe57a_7c1e_8ed8_1097),
    (0x6a9a_b41d_7a13_c36a, 0x0ef9_c249_52f8_04b9),
    (0x57d6_f355_403b_27ca, 0xaa09_759d_f75d_9fcd),
    (0xfb74_ee3d_859a_70b1, 0x1563_0374_f06f_4dc6),
    (0x1504_ae43_f54f_e8e9, 0x7c8b_55b8_a257_994e),
    (0x059d_66cb_2f1b_4bdd, 0x345a_aa8b_a018_e93e),
    (0xbeae_bdc3_e3ae_0c24, 0x507f_8422_ce4d_14db),
];

const DESCENT_STEPS: usize = 1200;
const LAUNCH_STEPS: usize = 300;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Script {
    Descent,
    Launch,
}

/// The script's load at step `n`: force down (N), radius (whole millimetres).
fn script_load(s: Script, n: usize) -> (Real, u32) {
    match s {
        Script::Descent => {
            let h = 10.0 - 9.0 * n as Real / (DESCENT_STEPS - 1) as Real;
            (12.0e3, ((0.75 + 0.5 * h) * 1000.0).round() as u32)
        }
        Script::Launch => (16.0e3, 1500),
    }
}

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn ok(w: &mut World, cmds: &[Command]) {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    for (c, r) in cmds.iter().zip(&r) {
        assert_ne!(*r, REJECTED, "a command of kind {} was rejected", c.kind);
    }
}

/// One 200 m cell of row 1 under the grid at (-16, -16): `p`'s erosion on sand's compaction, or
/// on a hard row for the pad.
fn world(p: &Preset) -> World {
    let s = if p.e[0] > 0.0 { SAND_ROW } else { HARD_ROW };
    let e = p.e;
    let mut w = World::new();
    ok(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0]),
            rec(CMD_SET_SURFACE, 1, 0, [s[0], s[1], s[2], s[3], s[4], 0.0]),
            rec(CMD_SURFACE_CELLS, 0, 1, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_EROSION, 1, 0, [e[0], e[1], e[2], e[3], e[4], 0.0]),
        ],
    );
    w
}

struct Outcome {
    mass: Real,
    depth: Real,
    radius: Real,
    /// The deepest one vertex lost in one step.
    step_max: Real,
    compaction: Real,
    hash: u64,
}

fn run(p: &Preset, s: Script) -> Outcome {
    let mut w = world(p);
    let steps = if s == Script::Descent { DESCENT_STEPS } else { LAUNCH_STEPS };
    let centre = 64 + 64 * GRID_N;
    let (mut mass, mut step_max, mut before) = (0.0, 0.0 as Real, 0.0);
    for n in 0..steps {
        let (f, mm) = script_load(s, n);
        ok(&mut w, &[rec(CMD_SURFACE_LOAD, mm, 0, [0.0, 0.0, 0.0, 0.0, -f, 0.0])]);
        step(&mut w);
        mass += w.loads.rows.iter().map(|r| r.mass).sum::<Real>();
        let g = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
        step_max = step_max.max(g.removed[centre] - before);
        before = g.removed[centre];
    }
    let g = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
    let mut depth: Real = 0.0;
    let mut radius: Real = 0.0;
    for (v, &d) in g.removed.iter().enumerate() {
        depth = depth.max(d);
        if d >= 0.001 {
            let (x, z) = (((v % GRID_N) as Real - 64.0) * CELL, ((v / GRID_N) as Real - 64.0) * CELL);
            radius = radius.max((x * x + z * z).sqrt());
        }
    }
    let gone: Real = g.removed.iter().map(|d| d * A_V * p.e[1]).sum();
    assert!((mass - gone).abs() <= 1e-9 * gone.max(1.0), "{}: {mass} kg in the tables, {gone} kg gone", p.name);
    let compaction = g.compaction.iter().cloned().fold(0.0, Real::max);
    Outcome { mass, depth, radius, step_max, compaction, hash: state_hash(&w) }
}

fn inside(x: Real, (lo, hi): (Real, Real)) -> bool {
    x >= lo && x <= hi
}

/// The number after `key:` in `line`.
fn field(line: &str, key: &str) -> Real {
    let at = line.find(&format!("{key}:")).unwrap_or_else(|| panic!("no {key} in {line}")) + key.len() + 1;
    let rest = line[at..].trim_start();
    let end = rest.find([',', ' ', '}']).unwrap();
    rest[..end].parse().unwrap()
}

#[test]
fn the_presets_match_the_typescript_ones() {
    let ts = include_str!("../../src/surface.ts");
    for p in &PRESETS {
        let line = ts.lines().find(|l| l.trim_start().starts_with(&format!("{}: {{ name: '{}'", p.name, p.name))).unwrap_or_else(|| panic!("no {} preset in src/surface.ts", p.name));
        let got = [field(line, "looseDepth"), field(line, "density"), field(line, "scourThreshold"), field(line, "erosionRate"), field(line, "pressureShare")];
        assert_eq!(got, p.e, "{} differs from src/surface.ts", p.name);
    }
}

#[test]
fn every_preset_erodes_inside_its_bands() {
    let mut out = Vec::new();
    let mut bad = Vec::new();
    for (k, p) in PRESETS.iter().enumerate() {
        for (s, b, pin) in [(Script::Descent, BANDS[k].0, HASHES[k].0), (Script::Launch, BANDS[k].1, HASHES[k].1)] {
            let o = run(p, s);
            let again = run(p, s);
            assert_eq!(o.hash, again.hash, "{} {s:?}: the same script gave two hashes", p.name);
            out.push(format!(
                "{:<9} {:<8} {:>9.1} kg  {:>6.2} cm  {:>5.2} m  (most in a step {:.2} mm, compaction {}, hash {:#018x})",
                p.name,
                format!("{s:?}"),
                o.mass,
                o.depth * 100.0,
                o.radius,
                o.step_max * 1000.0,
                o.compaction,
                o.hash
            ));
            if !(inside(o.mass, b.mass) && inside(o.depth, b.depth) && inside(o.radius, b.radius)) {
                bad.push(format!("{} {s:?}", p.name));
            }
            assert_eq!(o.compaction, 0.0, "{} {s:?}: the scripts should not compact", p.name);
            assert!(o.step_max < MAX_ERODE_PER_STEP, "{} {s:?}: the step cap bound", p.name);
            if pin != 0 && o.hash != pin {
                bad.push(format!("{} {s:?} hash {:#018x}, pinned {pin:#018x}", p.name, o.hash));
            }
        }
    }
    println!("{}", out.join("\n"));
    assert!(bad.is_empty(), "outside the bands or off their pins: {bad:?}");
    assert!(HASHES.iter().all(|&(a, b)| a != 0 && b != 0), "pin the hashes printed above");
}
