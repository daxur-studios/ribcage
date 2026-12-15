//! Benchmark runner (milestone 1, phase 1.7): beams, substeps and milliseconds per step on the
//! fixed scene in `beam_core::bench`, at the default substep rule and at `c = 0.5` for the cost
//! comparison. Native timing only; the core itself never reads a clock.
//!
//! Usage: cargo run --release -p beam-core --example bench -- [--steps N] [--repeats N] [--small]
//! Prints a table and writes artifacts/bench/bench.json (gitignored, regenerable).
//! Debug builds are far slower; only a release number means anything. Native only: the
//! WebAssembly cost is measured when the core first runs in the browser (milestone 2).

use beam_core::bench::{bench_scene, BenchSpec};
use beam_core::island::{build_islands, copy_back};
use beam_core::sim::{state_hash, step_with_rule, StepStats};
use beam_core::solver::SubstepRule;
use std::fmt::Write as _;
use std::fs;
use std::time::Instant;

const WARMUP_STEPS: u32 = 120;

struct Run {
    stats: StepStats,
    /// Milliseconds per step, in step order.
    ms: Vec<f64>,
    build_ms: f64,
    copy_ms: f64,
    hash: u64,
    /// Mean drop of the top ring below its spawned height, metres.
    sag: f64,
}

/// Top-ring node indices, by the scene's own packing (column, ring, side). The scene keeps its
/// node list private, and the load only reads it, so the benchmark recomputes the same indices.
fn top_ring(spec: BenchSpec) -> Vec<u32> {
    let per_column = spec.rings * spec.sides;
    let mut v = Vec::new();
    for c in 0..spec.columns {
        for k in 0..spec.sides {
            v.push(c * per_column + (spec.rings - 1) * spec.sides + k);
        }
    }
    v
}

fn mean_top_y(world: &beam_core::world::World, top: &[u32]) -> f64 {
    let mut sum = 0.0;
    for i in top {
        sum += world.pos[*i as usize].y;
    }
    sum / top.len() as f64
}

fn run(spec: BenchSpec, rule: SubstepRule, steps: u32) -> Run {
    let mut s = bench_scene(spec);
    let top = top_ring(spec);
    let y0 = mean_top_y(&s.world, &top);
    let mut stats = StepStats::default();
    for _ in 0..WARMUP_STEPS {
        s.apply_load();
        stats = step_with_rule(&mut s.world, rule);
    }
    let mut ms = Vec::with_capacity(steps as usize);
    for _ in 0..steps {
        s.apply_load();
        let t = Instant::now();
        stats = step_with_rule(&mut s.world, rule);
        ms.push(t.elapsed().as_secs_f64() * 1e3);
    }
    // The two parts of a step that are not the solve, timed alone on the final state.
    let reps = 50;
    let t = Instant::now();
    for _ in 0..reps {
        std::hint::black_box(build_islands(&s.world));
    }
    let build_ms = t.elapsed().as_secs_f64() * 1e3 / reps as f64;
    let islands = build_islands(&s.world);
    let t = Instant::now();
    for _ in 0..reps {
        for isl in &islands {
            copy_back(&mut s.world, isl);
        }
    }
    let copy_ms = t.elapsed().as_secs_f64() * 1e3 / reps as f64;
    let hash = state_hash(&s.world);
    let sag = y0 - mean_top_y(&s.world, &top);
    Run { stats, ms, build_ms, copy_ms, hash, sag }
}

fn pct(sorted: &[f64], p: f64) -> f64 {
    sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

struct Summary {
    mean: f64,
    median: f64,
    p95: f64,
    max: f64,
}

fn summarize(ms: &[f64]) -> Summary {
    let mut v = ms.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    Summary { mean: ms.iter().sum::<f64>() / ms.len() as f64, median: pct(&v, 0.5), p95: pct(&v, 0.95), max: *v.last().unwrap() }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let num = |flag: &str, default: u32| {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
    };
    let steps = num("--steps", 600);
    let repeats = num("--repeats", 3);
    let spec = if args.iter().any(|a| a == "--small") { BenchSpec::SMALL } else { BenchSpec::STANDARD };
    // `--max N` (repeatable) prices a substep cap instead of the default pair, for the
    // substep-count curve: the scene asks for 17, so a cap of 8 shows what the stiffest islands
    // would cost and lose, and a cap of 32 is the same run as the default on this scene.
    let mut caps: Vec<u32> = Vec::new();
    for i in 0..args.len() {
        if args[i] == "--max" {
            if let Some(m) = args.get(i + 1).and_then(|v| v.parse::<u32>().ok()) {
                caps.push(m);
            }
        }
    }
    let rules: Vec<(String, SubstepRule)> = if caps.is_empty() {
        vec![
            ("c = 1 (default, max 32)".to_string(), SubstepRule::DEFAULT),
            ("c = 0.5 (max 64)".to_string(), SubstepRule { c: 0.5, max: 64 }),
        ]
    } else {
        caps.iter()
            .map(|m| (format!("c = 1 (max {m})"), SubstepRule { c: beam_core::solver::SUBSTEP_C, max: *m }))
            .collect()
    };

    println!(
        "scene: {} columns x {} rings x {} nodes: {} nodes, {} beams; {} steps timed after {} warm-up, {} repeats{}",
        spec.columns,
        spec.rings,
        spec.sides,
        spec.node_count(),
        spec.beam_count(),
        steps,
        WARMUP_STEPS,
        repeats,
        if cfg!(debug_assertions) { "  [DEBUG BUILD: numbers meaningless]" } else { "" }
    );
    println!();
    println!(
        "{:<24} {:>8} {:>10} {:>14} {:>9} {:>9} {:>9} {:>9} {:>14} {:>10}",
        "rule", "islands", "substeps", "beam solves", "mean ms", "median", "p95", "max", "ns / solve", "sag mm"
    );
    let mut json = String::new();
    let mut best_means = Vec::new();
    let mut done_repeats = 0u32;
    for (name, rule) in &rules {
        let mut best: Option<(Summary, Run)> = None;
        for repeat in 1..=repeats {
            let r = run(spec, *rule, steps);
            // One progress line per finished repeat (outside the timed section) for `daxur queue run`.
            done_repeats += 1;
            eprintln!(r#"{{"type":"progress","done":{done_repeats},"total":{},"unit":"repeats","message":"{name} {repeat}/{repeats}"}}"#, rules.len() as u32 * repeats);
            let s = summarize(&r.ms);
            if best.as_ref().map_or(true, |(b, _)| s.mean < b.mean) {
                best = Some((s, r));
            }
        }
        let (s, r) = best.unwrap();
        let ns_per_solve = s.mean * 1e6 / r.stats.beam_solves as f64;
        println!(
            "{:<24} {:>8} {:>10} {:>14} {:>9.3} {:>9.3} {:>9.3} {:>9.3} {:>14.1} {:>10.4}",
            name, r.stats.islands, r.stats.max_substeps, r.stats.beam_solves, s.mean, s.median, s.p95, s.max, ns_per_solve,
            r.sag * 1e3
        );
        println!(
            "{:<24} build islands {:.3} ms, copy back {:.3} ms ({:.1}% of the step outside the solve); end hash {:016x}",
            "",
            r.build_ms,
            r.copy_ms,
            100.0 * (r.build_ms + r.copy_ms) / s.mean,
            r.hash
        );
        best_means.push(s.mean);
        let _ = write!(
            json,
            "{}{{\"rule\":\"{}\",\"c\":{},\"max\":{},\"islands\":{},\"substeps\":{},\"beam_solves\":{},\"mean_ms\":{:.4},\"median_ms\":{:.4},\"p95_ms\":{:.4},\"max_ms\":{:.4},\"build_ms\":{:.4},\"copy_ms\":{:.4},\"sag_m\":{:.6}}}",
            if json.is_empty() { "" } else { "," },
            name,
            rule.c,
            rule.max,
            r.stats.islands,
            r.stats.max_substeps,
            r.stats.beam_solves,
            s.mean,
            s.median,
            s.p95,
            s.max,
            r.build_ms,
            r.copy_ms,
            r.sag
        );
    }
    println!();
    if caps.is_empty() {
        println!("c = 0.5 costs {:.2}x the step time of c = 1 on this scene.", best_means[1] / best_means[0]);
    } else {
        println!("substep caps {} at c = 1: sag shown on the top ring (mm).", caps.iter().map(|m| m.to_string()).collect::<Vec<_>>().join(", "));
    }

    let doc = format!(
        "{{\"beams\":{},\"nodes\":{},\"steps\":{},\"rules\":[{}]}}\n",
        spec.beam_count(),
        spec.node_count(),
        steps,
        json
    );
    let _ = fs::create_dir_all("artifacts/bench");
    let _ = fs::write("artifacts/bench/bench.json", doc);
}
