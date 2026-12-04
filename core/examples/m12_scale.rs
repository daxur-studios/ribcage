//! The milestone 12 scale sweep (Plan 015, phases 15.0 and 15.1): replays the recordings of
//! `scripts/scale-recordings.mjs` natively and prints one JSON line per file and thread count: the
//! counts, every run's mean milliseconds per step over the timed window (`--from` to the end), their
//! median and fastest, the hash against the recording's, and the profile parts of the fastest run.
//!
//! Usage: cargo run --release -p beam-core --example m12_scale -- [--threads N] [--runs R] [--from S] <file.rcrd>...
//! `--from` overrides the window start for every file; without it the file's `.json` sibling is not
//! read and the window is the whole run (the sweep driver passes `--from` per file).

use beam_core::command::{apply_commands, Command, CMD_SET_COLLIDE, CMD_SET_SELF_COLLIDE, COMMAND_BYTES};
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
    /// Mean number of nodes with a stored active flag over the timed steps (plan 016, 16.6).
    active: f64,
    /// Mean milliseconds per step of each profile part, in `PARTS` order.
    parts: [f64; 9],
}

const PARTS: [&str; 9] = ["forces", "search", "touch", "build", "tasks", "task sum", "task max", "merge", "after"];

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
    let mut parts = [0.0f64; 9];
    let mut active = 0u64;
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
            active += world.collide.active_count() as u64;
            let p = st.profile;
            for (acc, v) in parts.iter_mut().zip([p.forces, p.search, p.touch, p.build, p.tasks, p.task_sum, p.task_max, p.merge, p.after]) {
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
        active: active as f64 / d,
        parts: parts.map(|v| v / d),
    }
}

fn main() {
    let mut files: Vec<String> = Vec::new();
    let (mut threads, mut runs, mut from, mut collide, mut self_off) = (1u32, 5usize, 0usize, false, false);
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut num = |what: &str| -> usize { args.next().and_then(|v| v.parse().ok()).unwrap_or_else(|| panic!("{what} needs a number")) };
        match a.as_str() {
            "--threads" => threads = num("--threads") as u32,
            "--runs" => runs = num("--runs").max(1),
            "--from" => from = num("--from"),
            "--collide" => collide = true,
            "--self-off" => self_off = true,
            _ => files.push(a),
        }
    }
    if files.is_empty() || cfg!(debug_assertions) {
        eprintln!("usage (release only): m12_scale [--threads N] [--runs R] [--from S] [--collide] [--self-off] <file.rcrd>...");
        std::process::exit(2);
    }
    for f in &files {
        let bytes = fs::read(f).expect("cannot read file");
        let (mut lists, want) = read_recording(&bytes);
        if self_off {
            // The same commands with self-collision turned off (plan 016, 16.6): the comparison row.
            for c in lists.iter_mut().flatten().filter(|c| c.kind == CMD_SET_SELF_COLLIDE) {
                c.a = 0;
            }
        }
        let all: Vec<Run> = (0..runs).map(|_| replay(&lists, threads, collide, from, usize::MAX)).collect();
        let mut ms: Vec<f64> = all.iter().map(|r| r.mean_ms).collect();
        ms.sort_by(|a, b| a.total_cmp(b));
        let best = all.iter().min_by(|a, b| a.mean_ms.total_cmp(&b.mean_ms)).unwrap();
        let name = f.rsplit(['/', '\\']).next().unwrap_or(f).trim_end_matches(".rcrd");
        let parts: Vec<String> = PARTS.iter().zip(best.parts).map(|(k, v)| format!("\"{k}\":{v:.4}")).collect();
        let runs_json: Vec<String> = ms.iter().map(|v| format!("{v:.4}")).collect();
        println!(
            "{{\"name\":\"{name}\",\"target\":\"native\",\"threads\":{threads},\"nodes\":{},\"beams\":{},\"islands\":{:.1},\"pairs\":{:.1},\"substeps\":{:.2},\"median_ms\":{:.4},\"fastest_ms\":{:.4},\"max_step_ms\":{:.3},\"search_ms\":{:.4},\"contact_ms\":{:.4},\"contact_steps\":{},\"collide\":{},\"self_off\":{},\"active_nodes\":{:.1},\"runs_ms\":[{}],\"hash_equal\":{},\"hash\":\"{:x}\",\"parts\":{{{}}}}}",
            best.nodes,
            best.beams,
            best.islands,
            best.pairs,
            best.substeps,
            ms[ms.len() / 2],
            ms[0],
            best.max_ms,
            best.search_ms,
            best.contact_ms,
            best.contact_steps,
            collide,
            self_off,
            best.active,
            runs_json.join(","),
            all.iter().all(|r| r.hash == want),
            best.hash,
            parts.join(",")
        );
    }
}
