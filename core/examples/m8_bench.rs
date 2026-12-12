//! The milestone 8 benchmark against the performance budget (Plan 008, "The performance budget",
//! phase 8.13): replays recordings (`.rcrd`, see `src/recording.ts`) natively on a chosen number of
//! threads and reports, per file, nodes, beams, islands, craft pairs, substeps and milliseconds per
//! step, plus the contact search's own share (`StepStats::search_nanos`).
//!
//! Scenes (B1 to B5 and the fallback) are recordings made by `scripts/m8-recordings.mjs` (B3, B4)
//! and the committed ones (`test/fixtures/collide-hopper.rcrd` for B2), plus the 7.11 scenes of
//! `scripts/m7-recordings.mjs` for B1. Each file is replayed `--runs` times (default 3) and the
//! fastest run's mean is the number reported, with the spread of the runs beside it, so machine
//! noise is stated.
//!
//! Flags: `--threads N` (the world's thread count, default 1); `--collide` sends collide flags for
//! every node and beam after the setup (B1: a craft with collision on; the recording's own hash then
//! no longer applies); `--from S` averages only steps S and later (skips settling; default 0);
//! `--steps N` stops after N steps; `--runs R`; `--profile` adds the mean time of each part of a
//! step (`StepStats::profile`: forces, search, touch, island build, tasks with their sum and
//! longest one, merge, the passes after it) for the fastest run.
//!
//! "contact ms" is the mean over the steps that listed at least one craft pair (B2's window).
//!
//! Usage: cargo run --release -p beam-core --example m8_bench -- [--threads N] [--collide] [--from S] [--steps N] [--runs R] <file.rcrd>...
//! Debug builds are far slower; only a release number means anything.

use beam_core::command::{apply_commands, Command, CMD_SET_COLLIDE, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use std::fs;
use std::time::Instant;

const HEADER_BYTES: usize = 40;
const SLOTS: usize = 144;

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn command_at(b: &[u8]) -> Command {
    let w = std::mem::size_of::<Real>();
    let mut f = [0.0; 6];
    for (i, x) in f.iter_mut().enumerate() {
        *x = Real::from_le_bytes(b[16 + i * w..16 + (i + 1) * w].try_into().unwrap());
    }
    Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
}

/// The command lists of a recording (`steps + 1` of them) and its final hash.
fn read_recording(bytes: &[u8]) -> (Vec<Vec<Command>>, u64) {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let hash = u64::from_le_bytes(bytes[32..40].try_into().unwrap());
    let mut o = HEADER_BYTES + cps * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push((0..n).map(|i| command_at(&bytes[o + i * COMMAND_BYTES..])).collect());
        o += n * COMMAND_BYTES;
    }
    assert_eq!(o, bytes.len(), "extra bytes at the end");
    (lists, hash)
}

/// `CMD_SET_COLLIDE` records that flag every one of `count` slots (nodes, or beams when `beams`).
fn collide_all(beams: bool, count: usize) -> Vec<Command> {
    let mut out = Vec::new();
    for start in (0..count).step_by(SLOTS) {
        let mut f = [0.0; 6];
        for i in 0..SLOTS.min(count - start) {
            f[i / 24] += (1u32 << (i % 24)) as Real;
        }
        out.push(Command { kind: CMD_SET_COLLIDE, a: beams as u32, b: start as u32, reserved: 0, f });
    }
    out
}

/// One replay: the mean step time over steps `from..`, over contact steps, and the other means.
struct Run {
    mean_ms: f64,
    contact_ms: f64,
    contact_steps: usize,
    max_ms: f64,
    search_ms: f64,
    islands: f64,
    pairs: f64,
    substeps: f64,
    hash: u64,
    nodes: usize,
    beams: usize,
    /// Mean milliseconds per step of each profile part, in `PARTS` order.
    parts: [f64; 10],
}

const PARTS: [&str; 10] = ["forces", "search", "touch", "build", "tasks", "task sum", "task max", "merge", "after", "damp"];

fn replay(lists: &[Vec<Command>], threads: u32, collide: bool, from: usize, limit: usize) -> Run {
    let mut world = World::new();
    world.threads = threads;
    let mut results = Vec::new();
    apply_commands(&mut world, &lists[0], &mut results);
    if collide {
        let mut flags = collide_all(false, world.node_count() as usize);
        flags.extend(collide_all(true, world.beam_count() as usize));
        apply_commands(&mut world, &flags, &mut results);
    }
    let (mut ms, mut cms, mut max_ms, mut search) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let (mut islands, mut pairs, mut sub) = (0u64, 0u64, 0u64);
    let (mut n, mut nc) = (0usize, 0usize);
    let mut parts = [0.0f64; 10];
    for (s, list) in lists[1..].iter().take(limit).enumerate() {
        apply_commands(&mut world, list, &mut results);
        let t = Instant::now();
        let st = step_with_rule(&mut world, SubstepRule::DEFAULT);
        let e = t.elapsed().as_secs_f64() * 1e3;
        if s >= from {
            ms += e;
            max_ms = max_ms.max(e);
            search += st.search_nanos as f64 / 1e6;
            islands += st.islands as u64;
            pairs += st.craft_pairs as u64;
            sub += st.max_substeps as u64;
            n += 1;
            let p = st.profile;
            for (acc, v) in parts.iter_mut().zip([p.forces, p.search, p.touch, p.build, p.tasks, p.task_sum, p.task_max, p.merge, p.after, p.damp]) {
                *acc += v as f64 / 1e6;
            }
            if st.craft_pairs > 0 {
                cms += e;
                nc += 1;
            }
        }
    }
    let d = n.max(1) as f64;
    Run {
        mean_ms: ms / d,
        contact_ms: if nc > 0 { cms / nc as f64 } else { 0.0 },
        contact_steps: nc,
        max_ms,
        search_ms: search / d,
        islands: islands as f64 / d,
        pairs: pairs as f64 / d,
        substeps: sub as f64 / d,
        hash: state_hash(&world),
        nodes: world.node_count() as usize,
        beams: world.beam_count() as usize,
        parts: parts.map(|v| v / d),
    }
}

fn main() {
    let mut files: Vec<String> = Vec::new();
    let (mut threads, mut from, mut limit, mut runs) = (1u32, 0usize, usize::MAX, 3usize);
    let mut collide = false;
    let mut profile = false;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut num = |what: &str| -> usize { args.next().and_then(|v| v.parse().ok()).unwrap_or_else(|| panic!("{what} needs a number")) };
        match a.as_str() {
            "--threads" => threads = num("--threads") as u32,
            "--from" => from = num("--from"),
            "--steps" => limit = num("--steps"),
            "--runs" => runs = num("--runs").max(1),
            "--collide" => collide = true,
            "--profile" => profile = true,
            _ => files.push(a),
        }
    }
    if files.is_empty() {
        eprintln!("usage: m8_bench [--threads N] [--collide] [--from S] [--steps N] [--runs R] <file.rcrd>...");
        std::process::exit(2);
    }
    if cfg!(debug_assertions) {
        println!("[DEBUG BUILD: numbers meaningless]");
    }
    println!(
        "{:<22} {:>3} {:>5} {:>5} {:>7} {:>7} {:>5} {:>8} {:>8} {:>8} {:>8} {:>8} {:>13} {:>7}",
        "run", "thr", "nodes", "beams", "islands", "pairs", "sub", "step ms", "max ms", "search", "search %", "contact", "runs (spread)", "hash"
    );
    let total_runs = files.len() * runs;
    let mut done_runs = 0usize;
    for f in &files {
        let bytes = fs::read(f).expect("cannot read file");
        let (lists, want) = read_recording(&bytes);
        // One progress line per finished replay (outside the timed section) for `daxur queue run`.
        let all: Vec<Run> = (0..runs)
            .map(|_| {
                let run = replay(&lists, threads, collide, from, limit);
                done_runs += 1;
                eprintln!(r#"{{"type":"progress","done":{done_runs},"total":{total_runs},"unit":"runs","message":"{f}"}}"#);
                run
            })
            .collect();
        let best = all.iter().min_by(|a, b| a.mean_ms.total_cmp(&b.mean_ms)).unwrap();
        let worst = all.iter().map(|r| r.mean_ms).fold(0.0f64, f64::max);
        let full = limit >= lists.len() - 1 && !collide;
        let hash = if full {
            if all.iter().all(|r| r.hash == want) { "equal" } else { "DIFFERS" }
        } else {
            "-"
        };
        let name = f.rsplit(['/', '\\']).next().unwrap_or(f).trim_end_matches(".rcrd");
        println!(
            "{:<22} {:>3} {:>5} {:>5} {:>7.1} {:>7.1} {:>5.1} {:>8.3} {:>8.3} {:>8.4} {:>7.1}% {:>8} {:>13} {:>7}",
            format!("{name}{}", if collide { "+collide" } else { "" }),
            threads,
            best.nodes,
            best.beams,
            best.islands,
            best.pairs,
            best.substeps,
            best.mean_ms,
            best.max_ms,
            best.search_ms,
            100.0 * best.search_ms / best.mean_ms,
            if best.contact_steps > 0 { format!("{:.3}", best.contact_ms) } else { "-".to_string() },
            format!("{runs}x ({:.0}%)", 100.0 * (worst / best.mean_ms - 1.0)),
            hash,
        );
        if profile {
            let line: Vec<String> = PARTS.iter().zip(best.parts).map(|(k, v)| format!("{k} {v:.3}")).collect();
            println!("{:<22} profile ms: {}", "", line.join(", "));
        }
        let mut means: Vec<f64> = all.iter().map(|r| r.mean_ms).collect();
        means.sort_by(f64::total_cmp);
        println!("{:<22} median ms {:.3} of {} runs (the budget is judged on the median, Plan 015)", "", means[means.len() / 2], means.len());
        if best.contact_steps > 0 {
            println!("{:<22} contact window: {} of the steps timed list a craft pair", "", best.contact_steps);
        }
    }
}
