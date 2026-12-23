//! Plan 031, phase 31.3: the pile of `solid_baseline.rs` made of solids. 200 boxes of 1 m and
//! 200 kg in the same grid, falling onto the same flat ground, timed in the same windows.
//! `scripts/solid-pile.mjs` runs the same pile in WebAssembly and must end on the same hash.
//!
//! Usage: cargo run --release -p beam-core --example solid_pile -- [--boxes N] [--runs R] [--sleep] [--threads 1,8]
//! Prints one progress line per run (`{"type":"progress",...}`) for the machine's queue.

use beam_core::command::{apply_commands, Command, CMD_SET_SLEEPING};
use beam_core::maths::Quat;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::solid::{ShapeSpec, SHAPE_BOX};
use beam_core::terrain::Terrain;
use beam_core::world::World;
use std::time::Instant;

const STEPS: usize = 600;
const WINDOWS: [(usize, usize, &str); 3] = [(1, 60, "fall"), (61, 240, "landing"), (481, 600, "rest")];

fn build(boxes: usize, sleep: bool, threads: u32) -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.5));
    w.threads = threads;
    if sleep {
        // Parking on: a pile at rest is in no island.
        apply_commands(&mut w, &[Command { kind: CMD_SET_SLEEPING, a: 2, b: 0, reserved: 0, f: [0.0; 6] }], &mut Vec::new());
    }
    for k in 0..boxes {
        let (layer, cell) = (k / 25, k % 25);
        let shift = if layer % 2 == 1 { 0.3 } else { 0.0 };
        let at = Vec3::new(
            (cell % 5) as Real * 1.6 - 3.2 + shift + 0.5,
            0.05 + layer as Real * 1.5 + 0.5,
            (cell / 5) as Real * 1.6 - 3.2 + shift + 0.5,
        );
        let shape = ShapeSpec {
            kind: SHAPE_BOX,
            at,
            rot: Quat::IDENTITY,
            size: Vec3::new(0.5, 0.5, 0.5),
            amount: 200.0,
            by_mass: true,
            points: Vec::new(),
        };
        w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[shape]).expect("a box");
    }
    w
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let boxes: usize = arg("--boxes").map_or(200, |v| v.parse().expect("--boxes"));
    let runs: usize = arg("--runs").map_or(3, |v| v.parse().expect("--runs"));
    let threads: Vec<u32> = arg("--threads").map_or(vec![1, 8], |v| v.split(',').map(|t| t.parse().expect("--threads")).collect());
    let sleep = args.iter().any(|a| a == "--sleep");
    let total = threads.len() * runs;
    let (mut done, mut first) = (0, None);
    for &t in &threads {
        let mut best: Option<([f64; 3], f64)> = None;
        let mut end = None;
        for _ in 0..runs {
            println!("{{\"type\":\"progress\",\"done\":{done},\"total\":{total},\"unit\":\"steps\",\"message\":\"steps: {t} threads\"}}");
            let mut w = build(boxes, sleep, t);
            let mut ms = vec![0.0f64; STEPS + 1];
            for x in &mut ms[1..] {
                let from = Instant::now();
                step(&mut w);
                *x = from.elapsed().as_secs_f64() * 1e3;
            }
            let window = WINDOWS.map(|(a, b, _)| ms[a..=b].iter().sum::<f64>() / (b - a + 1) as f64);
            let worst = ms.iter().fold(0.0, |m: f64, &x| m.max(x));
            if best.is_none_or(|b| window.iter().sum::<f64>() < b.0.iter().sum::<f64>()) {
                best = Some((window, worst));
            }
            done += 1;
            end = Some(w);
        }
        let (w, (ms, worst)) = (end.expect("a run"), best.expect("a run"));
        let hash = state_hash(&w);
        assert_eq!(*first.get_or_insert(hash), hash, "hash differs on {t} threads");
        let speed = w.body_vel.iter().map(|v| v.length()).fold(0.0, Real::max);
        println!(
            "boxes {boxes}, sleeping {sleep}, threads {t}: fall {:.2} ms, landing {:.2} ms, rest {:.2} ms per step, worst step {worst:.2} ms; contacts at end {}, fastest {speed:.1e} m/s, parked {}; hash {hash:016x}",
            ms[0], ms[1], ms[2],
            w.solids.contacts.len(),
            w.shapes.iter().filter(|s| s.parked).count(),
        );
    }
}
