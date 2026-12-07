//! Debug view cost, phase 26.3 (plan 026): what the core writer adds to B3's 16 craft.
//!
//! Replays the B3 recording (`artifacts/timing-m8/b3.rcrd`, made by `scripts/m8-recordings.mjs`)
//! and, after every step, times `write_debug` with every core category on (`CAT_CORE`, forces kept,
//! one reused buffer) and with mask 0. A second replay with no call at all gives the step time to
//! compare against. Each case runs `--runs` times (default 5, fresh world each time, the cases
//! alternating so drift falls on all alike) and the median is reported.
//! Usage: cargo run --release -p beam-core --example debug_cost -- [--threads N] [--runs R] [b3.rcrd]

#[path = "../tests/support/parts.rs"]
#[allow(dead_code)]
mod parts;

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::debug::{write_debug, CAT_CORE, RECORD_F32};
use beam_core::real::Vec3;
use beam_core::sim::step_with_rule;
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use parts::{records, u32_at};
use std::time::Instant;

fn read(bytes: &[u8]) -> Vec<Vec<Command>> {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let mut o = 40 + u32_at(bytes, 24) as usize * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push(records(&bytes[o..o + n * COMMAND_BYTES]));
        o += n * COMMAND_BYTES;
    }
    lists
}

/// Mean ms per step, mean ms per `write_debug` call, and the mean primitives per call.
fn run(lists: &[Vec<Command>], threads: u32, mask: Option<u32>) -> (f64, f64, f64) {
    let mut w = World::new();
    w.threads = threads;
    w.debug_keep_forces = mask.is_some_and(|m| m & beam_core::debug::CAT_FORCES != 0);
    let mut res = Vec::new();
    let mut buf: Vec<f32> = Vec::new();
    apply_commands(&mut w, &lists[0], &mut res);
    let (mut step_ms, mut write_ms, mut prims) = (0.0, 0.0, 0.0);
    let steps = (lists.len() - 1) as f64;
    for l in &lists[1..] {
        apply_commands(&mut w, l, &mut res);
        let t = Instant::now();
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        step_ms += t.elapsed().as_secs_f64() * 1e3;
        if let Some(m) = mask {
            let t = Instant::now();
            let n = write_debug(std::hint::black_box(&w), std::hint::black_box(m), Vec3::ZERO, &mut buf);
            write_ms += t.elapsed().as_secs_f64() * 1e3;
            prims += n as f64;
            debug_assert!(buf.len() == n as usize * RECORD_F32 || n == 0);
        }
    }
    (step_ms / steps, write_ms / steps, prims / steps)
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    v[v.len() / 2]
}

fn spread(v: &[f64]) -> f64 {
    let (lo, hi) = v.iter().fold((f64::MAX, f64::MIN), |(l, h), &x| (l.min(x), h.max(x)));
    hi - lo
}

fn main() {
    let mut threads = 4u32;
    let mut runs = 5usize;
    let mut file = String::from("artifacts/timing-m8/b3.rcrd");
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--threads" => threads = args.next().and_then(|v| v.parse().ok()).expect("--threads N"),
            "--runs" => runs = args.next().and_then(|v| v.parse().ok()).expect("--runs R"),
            _ => file = a,
        }
    }
    let lists = read(&std::fs::read(&file).unwrap_or_else(|e| panic!("{file}: {e}")));
    println!("{{\"type\":\"progress\",\"done\":0,\"total\":{runs},\"unit\":\"runs\",\"message\":\"runs: debug_cost\"}}");
    let (mut none, mut all_step, mut all_write, mut off_step, mut off_write) = (vec![], vec![], vec![], vec![], vec![]);
    let mut prims = 0.0;
    for r in 0..runs {
        let (s, _, _) = run(&lists, threads, None);
        none.push(s);
        let (s, wr, p) = run(&lists, threads, Some(CAT_CORE));
        all_step.push(s);
        all_write.push(wr);
        prims = p;
        let (s, wr, _) = run(&lists, threads, Some(0));
        off_step.push(s);
        off_write.push(wr);
        println!("{{\"type\":\"progress\",\"done\":{},\"total\":{runs},\"unit\":\"runs\",\"message\":\"runs: debug_cost\"}}", r + 1);
    }
    let base = median(none.clone());
    println!("26.3 native B3 {threads} threads, {} steps, median of {runs}", lists.len() - 1);
    println!("  step, no call: {base:.3} ms (runs {none:.3?}, spread {:.3} ms)", spread(&none));
    println!("  step, mask 0 called: {:.3} ms (runs {off_step:.3?}); the call itself {:.6} ms", median(off_step.clone()), median(off_write.clone()));
    println!("  step, every core category written: {:.3} ms (runs {all_step:.3?})", median(all_step.clone()));
    println!("  write_debug CAT_CORE per frame: {:.3} ms (runs {all_write:.3?}), {prims:.0} primitives a frame", median(all_write.clone()));
}
