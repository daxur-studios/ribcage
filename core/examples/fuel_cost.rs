//! Fuel and staging, phase 21.6 (plan 021): what fuel flow costs the tall rocket's step.
//!
//! Replays the fuelled tall rocket's burn (`fuel-tall-rocket-burn.rcrd`, taped in WebAssembly by
//! `test/fuel-threads.test.ts`: 2 s on the clamp at full throttle, then free to the flameout) as
//! taped, and again with its tank and feed records left out (`CMD_ADD_TANK`, `CMD_ADD_FEED`). The
//! second rocket burns at the same throttle with the same node masses, but nothing drains and no
//! mass changes, so the difference is what the fuel's draw, the node masses it sets and the body
//! refreshes cost. Mean milliseconds per step over the whole replay; the two cases alternate so
//! drift in the machine's speed falls on both, and each reports its median of `--runs`.
//!
//! The step is about 0.35 ms and one run's mean moves by 15% from run to run on a shared machine,
//! so that difference cannot show 1%. The check is the step's own fuel timer instead
//! (`Profile::fuel`: the feeds' draw, the tank nodes' new masses and the bodies refreshed), summed
//! over the fuelled replay and divided by the steps' wall time, in the same runs: under 1%.
//!
//! Usage: cargo run --release -p beam-core --example fuel_cost -- [--threads N] [--runs R] <tape.rcrd>

#[path = "../tests/support/parts.rs"]
#[allow(dead_code)]
mod parts;

use beam_core::command::{apply_commands, Command, CMD_ADD_FEED, CMD_ADD_TANK, COMMAND_BYTES, REJECTED};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use parts::{records, u32_at};
use std::time::Instant;

fn read(bytes: &[u8]) -> (Vec<Vec<Command>>, u64) {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let hash = u64::from_le_bytes(bytes[32..40].try_into().unwrap());
    let mut o = 40 + u32_at(bytes, 24) as usize * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push(records(&bytes[o..o + n * COMMAND_BYTES]));
        o += n * COMMAND_BYTES;
    }
    (lists, hash)
}

/// One replay: mean ms per step, the final hash, and the fuel timer's share of the steps' time.
fn replay(lists: &[Vec<Command>], threads: u32) -> (f64, u64, f64) {
    let mut w = World::new();
    w.threads = threads;
    let mut res = Vec::new();
    apply_commands(&mut w, &lists[0], &mut res);
    assert!(!res.contains(&REJECTED), "a setup command was rejected");
    let (mut ms, mut fuel) = (0.0, 0.0);
    for l in &lists[1..] {
        apply_commands(&mut w, l, &mut res);
        let t = Instant::now();
        let st = step_with_rule(&mut w, SubstepRule::DEFAULT);
        ms += t.elapsed().as_secs_f64() * 1e3;
        fuel += st.profile.fuel as f64 / 1e6;
    }
    (ms / (lists.len() - 1) as f64, state_hash(&w), fuel / ms)
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    v[v.len() / 2]
}

fn main() {
    let mut threads = 1u32;
    let mut runs = 9usize;
    let mut file = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--threads" => threads = args.next().and_then(|v| v.parse().ok()).expect("--threads N"),
            "--runs" => runs = args.next().and_then(|v| v.parse().ok()).expect("--runs R"),
            _ => file = Some(a),
        }
    }
    let file = file.expect("the tall rocket's tape");
    let (lists, want) = read(&std::fs::read(&file).unwrap_or_else(|e| panic!("{file}: {e}")));
    let dry: Vec<Vec<Command>> = lists.iter().map(|l| l.iter().filter(|c| c.kind != CMD_ADD_TANK && c.kind != CMD_ADD_FEED).copied().collect()).collect();
    let stripped: usize = lists.iter().zip(&dry).map(|(a, b)| a.len() - b.len()).sum();
    assert!(stripped > 0, "the tape has no tank or feed records");
    // One warm-up run of each, untimed.
    let (_, got, _) = replay(&lists, threads);
    assert_eq!(got, want, "the fuelled replay leaves the tape's hash");
    replay(&dry, threads);
    let (mut fuel, mut none, mut share) = (Vec::new(), Vec::new(), Vec::new());
    for k in 0..runs {
        println!("{{\"type\":\"progress\",\"done\":{k},\"total\":{runs},\"unit\":\"runs\",\"message\":\"runs: pair {}\"}}", k + 1);
        none.push(replay(&dry, threads).0);
        let (m, _, sh) = replay(&lists, threads);
        fuel.push(m);
        share.push(sh * 100.0);
    }
    let (f, n) = (median(fuel.clone()), median(none.clone()));
    println!("21.6 cost: tall rocket, {} steps, {threads} thread(s), median of {runs}: fuel {f:.4} ms, no fuel {n:.4} ms per step, {:+.2}% ({stripped} tank and feed records left out)", lists.len() - 1, (f / n - 1.0) * 100.0);
    println!("  runs fuel {fuel:.4?}");
    println!("  runs none {none:.4?}");
    let sh = median(share.clone());
    println!("21.6 cost: the fuel timer's share of the fuelled step, median of {runs}: {sh:.3}% (under 1%: {})", if sh < 1.0 { "yes" } else { "NO" });
    println!("  runs share {share:.3?}");
    assert!(sh < 1.0, "fuel flow takes {sh:.3}% of the tall rocket's step");
}
