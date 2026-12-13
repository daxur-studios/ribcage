//! Plan 030, phase 30.5: what surface loads cost a step natively.
//!
//! The scene of `test/surface-load.test.ts`'s timing, with 2 m footprints: flat ground of one
//! eroding material (the regolith preset on sand's compaction row) under the 32 m deform grid, and
//! 1, 12 or 432 loads a step. 432 is a consuming game's worst fixture: 36 engines on a 6 × 6 lattice
//! 5 m apart, each 12 samples on a 0.8 m ring. A sample presses 1 kN down and 0.1 kN outward, so
//! the ground erodes through the whole measure (loose depth is never reached) and the cost includes
//! erosion and its table. 12 loads are one engine; 1 is its first sample.
//!
//! Each case: `WARM` steps first, then `MEASURE` steps timed, each step's time including building
//! and applying its load commands (as a host pays it); the same world with no loads is timed the
//! same way. Every case runs `--runs` times on a fresh world and the median is reported, in
//! milliseconds a step, against the plan's assumed budget of 0.5 ms for 432 loads.
//!
//! Phase 30.6 adds realistic footprints, the shape a consuming game sends: each engine's plume of
//! radius `R` is cut into 12 samples on a 4 × 4 grid less its corners (offsets ±0.25 R, ±0.75 R),
//! each of radius `R / √12` (equal area). Two plumes at their widest (hover height): sea level,
//! `R` = 2.07 m (0.60 m samples), and vacuum, `R` = 4.2 m (1.21 m samples); 12, 48, 72 and 432
//! loads (1, 4, 6 and 36 engines). The 0.5 ms budget applies to 48 loads (required) and 72 (aimed);
//! 432 is measured and must not grow.
//!
//! Usage: cargo run --release -p beam-core --example surface_cost -- [--runs R]

use beam_core::command::{apply_commands, Command, CMD_SET_DEFORM_GRID, CMD_SET_EROSION, CMD_SET_SURFACE, CMD_SET_TERRAIN, CMD_SURFACE_CELLS, CMD_SURFACE_LOAD, REJECTED};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use std::time::Instant;

const WARM: usize = 60;
const MEASURE: usize = 240;
const BUDGET_MS: f64 = 0.5;
/// `SAND` of `src/surface.ts` and `EROSION_PRESETS.regolith`.
const SAND_ROW: [Real; 5] = [5.0e6, 2.0e4, 0.55, 50e3, 0.5];
const REGOLITH: [Real; 5] = [0.3, 1500.0, 2.0, 1.0e-5, 0.3];

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn world() -> World {
    let (s, e) = (SAND_ROW, REGOLITH);
    let mut w = World::new();
    let cmds = [
        rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, 0.8, 0.0, 0.0]),
        rec(CMD_SET_SURFACE, 1, 0, [s[0], s[1], s[2], s[3], s[4], 0.0]),
        rec(CMD_SURFACE_CELLS, 0, 1, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_DEFORM_GRID, 0, 0, [-16.0, -16.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_EROSION, 1, 0, [e[0], e[1], e[2], e[3], e[4], 0.0]),
    ];
    let mut r = Vec::new();
    apply_commands(&mut w, &cmds, &mut r);
    assert!(r.iter().all(|&x| x != REJECTED));
    w
}

/// The first `count` loads of the 36 × 12 fixture.
fn loads(count: usize, out: &mut Vec<Command>) {
    out.clear();
    for e in 0..36 {
        let cx = -12.5 + 5.0 * (e % 6) as Real;
        let cz = -12.5 + 5.0 * (e / 6) as Real;
        for s in 0..12 {
            if out.len() == count {
                return;
            }
            let a = 2.0 * beam_core::maths::PI * s as Real / 12.0;
            let (c, sn) = (beam_core::maths::cos(a), beam_core::maths::sin(a));
            out.push(rec(CMD_SURFACE_LOAD, 2000, 0, [cx + 0.8 * c, 0.0, cz + 0.8 * sn, 100.0 * c, -1000.0, 100.0 * sn]));
        }
    }
}

/// Plume radii (m) of the realistic cases, sea level and vacuum at hover height, with their samples'
/// radii in mm (`R / √12`, rounded).
const PLUMES: [(&str, Real, u32); 2] = [("sea level", 2.07, 598), ("vacuum", 4.2, 1212)];
const GRID: [Real; 4] = [-0.75, -0.25, 0.25, 0.75];

/// The first `count` loads of 36 engines on the same lattice, each plume of radius `plume` cut into
/// 12 equal-area samples (the 4 × 4 grid less its corners). No trig, so wasm matches bit for bit.
fn plume_loads(count: usize, plume: Real, r: u32, out: &mut Vec<Command>) {
    out.clear();
    for e in 0..36 {
        let cx = -12.5 + 5.0 * (e % 6) as Real;
        let cz = -12.5 + 5.0 * (e / 6) as Real;
        for (i, &x) in GRID.iter().enumerate() {
            for (j, &z) in GRID.iter().enumerate() {
                if (i == 0 || i == 3) && (j == 0 || j == 3) {
                    continue;
                }
                if out.len() == count {
                    return;
                }
                out.push(rec(CMD_SURFACE_LOAD, r, 0, [cx + plume * x, 0.0, cz + plume * z, 100.0 * x, -1000.0, 100.0 * z]));
            }
        }
    }
}

/// Mean ms a step over `MEASURE` steps after `WARM`, and the world's hash and eroded kg at the end.
/// `plume` 0 is the 2 m ring fixture, otherwise the realistic footprint of that plume radius.
fn time(count: usize, plume: Real, r: u32) -> (f64, u64, Real) {
    let mut w = world();
    let mut cmds = Vec::new();
    let mut results = Vec::new();
    let mut ms = 0.0;
    let mut kg = 0.0;
    for n in 0..WARM + MEASURE {
        let t = Instant::now();
        if count > 0 {
            if plume == 0.0 {
                loads(count, &mut cmds);
            } else {
                plume_loads(count, plume, r, &mut cmds);
            }
            results.clear();
            apply_commands(&mut w, &cmds, &mut results);
        }
        step(&mut w);
        let dt = t.elapsed().as_secs_f64() * 1e3;
        if n >= WARM {
            ms += dt;
        }
        kg += w.loads.rows.iter().map(|r| r.mass).sum::<Real>();
    }
    assert!(results.iter().all(|&x| x != REJECTED));
    (ms / MEASURE as f64, state_hash(&w), kg)
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let runs = args.iter().position(|a| a == "--runs").map(|i| args[i + 1].parse().unwrap()).unwrap_or(5);
    let none = median((0..runs).map(|_| time(0, 0.0, 0).0).collect());
    println!("30.5 native, median of {runs}, {MEASURE} steps after {WARM}, 2 m footprints, regolith eroding");
    println!("  0 loads: {none:.4} ms a step");
    for count in [1, 12, 432] {
        let mut t = Vec::new();
        let mut last = (0, 0.0);
        for _ in 0..runs {
            let (ms, hash, kg) = time(count, 0.0, 0);
            t.push(ms);
            if last.0 != 0 {
                assert_eq!(last.0, hash, "{count} loads: two runs gave two hashes");
            }
            last = (hash, kg);
        }
        let ms = median(t);
        let verdict = if count == 432 { if ms - none <= BUDGET_MS { " (inside the 0.5 ms budget)" } else { " (OVER the 0.5 ms budget)" } } else { "" };
        println!("  {count} loads: {ms:.4} ms a step, {:.4} ms for the loads{verdict}; hash {:#018x}, {:.1} kg eroded", ms - none, last.0, last.1);
    }
    for (name, plume, r) in PLUMES {
        println!("30.6 realistic footprints, {name} plume {plume} m, samples {r} mm");
        for count in [12, 48, 72, 432] {
            let mut t = Vec::new();
            let mut last = 0;
            for _ in 0..runs {
                let (ms, hash, _) = time(count, plume, r);
                t.push(ms);
                assert!(last == 0 || last == hash, "{count} loads: two runs gave two hashes");
                last = hash;
            }
            let ms = median(t) - none;
            let verdict = match count {
                48 => if ms <= BUDGET_MS { " (inside the 0.5 ms budget)" } else { " (OVER the 0.5 ms budget)" },
                72 => if ms <= BUDGET_MS { " (inside the aimed 0.5 ms)" } else { " (over the aimed 0.5 ms)" },
                _ => "",
            };
            println!("  {count} loads ({} engines): {ms:.4} ms for the loads{verdict}; hash {last:#018x}", count / 12);
        }
    }
}
