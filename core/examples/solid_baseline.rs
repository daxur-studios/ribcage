//! Plan 031, phase 31.0: the baseline a solid must beat. A pile of lattice-built boxes, as a game
//! makes a crate today, falls onto flat terrain, and the cost of each step is timed natively.
//!
//! Each box is 1 m on a side: eight 25 kg nodes (0.1 m spheres), every pair of them joined by a
//! stiff, lightly damped beam (12 edges, 12 face diagonals, 4 body diagonals). Its collision surface
//! is what a rigid part has today: the eight node spheres and the twelve edge capsules, twenty
//! features, with hollow faces between them. The boxes start in a 5 by 5 grid, `layers` high,
//! 1.6 m apart across and 1.5 m apart up, each layer shifted 0.3 m so the pile tumbles.
//!
//! Reported per thread count: the mean milliseconds per step over the fall (steps 1 to 60), the
//! landing and piling (61 to 240) and the rest (481 to 600), the craft pairs at the end, the
//! fastest of `--runs` runs, and the final hash (equal across thread counts).
//!
//! Usage: cargo run --release -p beam-core --example solid_baseline -- [--boxes N] [--runs R] [--sleep] [--threads 1,8]
//! Prints one progress line per run (`{"type":"progress",...}`) for the machine's queue.

use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::terrain::Terrain;
use beam_core::world::{BeamSpec, World};
use std::time::Instant;

const SIDE: Real = 1.0;
const NODE_MASS: Real = 25.0;
const RADIUS: Real = 0.1;
const STEPS: usize = 600;
const WINDOWS: [(usize, usize, &str); 3] = [(1, 60, "fall"), (61, 240, "landing"), (481, 600, "rest")];

fn pack(flags: &[bool]) -> Vec<u32> {
    flags
        .chunks(24)
        .map(|c| c.iter().enumerate().fold(0u32, |m, (k, &on)| if on { m | 1 << k } else { m }))
        .collect()
}

fn build(boxes: usize, sleep: bool, threads: u32) -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.5));
    w.threads = threads;
    w.set_sleeping(sleep);
    let mut edge = Vec::new();
    for k in 0..boxes {
        let (layer, cell) = (k / 25, k % 25);
        let shift = if layer % 2 == 1 { 0.3 } else { 0.0 };
        let base = Vec3::new(
            (cell % 5) as Real * 1.6 - 3.2 + shift,
            RADIUS + 0.05 + layer as Real * 1.5,
            (cell / 5) as Real * 1.6 - 3.2 + shift,
        );
        let mut ids = Vec::new();
        for c in 0..8u32 {
            let p = Vec3::new((c & 1) as Real, ((c >> 1) & 1) as Real, ((c >> 2) & 1) as Real) * SIDE;
            ids.push(w.add_node(base + p, 1.0 / NODE_MASS, RADIUS).index);
        }
        for i in 0..8 {
            for j in i + 1..8 {
                let d = w.pos[ids[j] as usize] - w.pos[ids[i] as usize];
                let rest = d.length();
                let spec = BeamSpec { rest, compliance: rest / 2e8, damping: 2000.0, yield_strain: 1.0, break_strain: 2.0 };
                w.add_beam(ids[i], ids[j], spec);
                // An edge: the two corners differ in one coordinate only.
                edge.push(((i ^ j) as u32).count_ones() == 1);
            }
        }
    }
    let nodes = vec![true; w.node_count() as usize];
    assert!(w.set_collide(false, 0, &pack(&nodes)), "node collide flags");
    assert!(w.set_collide(true, 0, &pack(&edge)), "beam collide flags");
    w
}

struct Run {
    window_ms: [f64; 3],
    pairs: usize,
    hash: u64,
}

fn run(boxes: usize, sleep: bool, threads: u32) -> Run {
    let mut w = build(boxes, sleep, threads);
    let mut ms = vec![0.0f64; STEPS + 1];
    for s in 1..=STEPS {
        let t = Instant::now();
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        ms[s] = t.elapsed().as_secs_f64() * 1e3;
    }
    let mut window_ms = [0.0; 3];
    for (k, &(a, b, _)) in WINDOWS.iter().enumerate() {
        window_ms[k] = ms[a..=b].iter().sum::<f64>() / (b - a + 1) as f64;
    }
    Run { window_ms, pairs: w.craft_pairs().len(), hash: state_hash(&w) }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let boxes: usize = arg("--boxes").map_or(200, |v| v.parse().expect("--boxes"));
    let runs: usize = arg("--runs").map_or(3, |v| v.parse().expect("--runs"));
    let threads: Vec<u32> = arg("--threads").map_or(vec![1, 8], |v| v.split(',').map(|t| t.parse().expect("--threads")).collect());
    let sleep = args.iter().any(|a| a == "--sleep");
    let total = threads.len() * runs;
    println!("boxes {boxes}, nodes {}, beams {}, sleeping {sleep}, {STEPS} steps", boxes * 8, boxes * 28);
    let mut done = 0;
    let mut first_hash = None;
    for &t in &threads {
        let mut best: Option<Run> = None;
        for _ in 0..runs {
            println!("{{\"type\":\"progress\",\"done\":{done},\"total\":{total},\"unit\":\"steps\",\"message\":\"steps: {t} threads\"}}");
            let r = run(boxes, sleep, t);
            done += 1;
            if best.as_ref().map_or(true, |b| r.window_ms.iter().sum::<f64>() < b.window_ms.iter().sum::<f64>()) {
                best = Some(r);
            }
        }
        let b = best.expect("at least one run");
        if let Some(h) = first_hash {
            assert_eq!(h, b.hash, "hash differs on {t} threads");
        }
        first_hash = Some(b.hash);
        println!(
            "threads {t}: fall {:.2} ms, landing {:.2} ms, rest {:.2} ms per step; craft pairs at end {}; hash {:016x}",
            b.window_ms[0], b.window_ms[1], b.window_ms[2], b.pairs, b.hash
        );
    }
}
