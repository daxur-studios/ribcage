//! The air pass's own cost (milestone 6, phase 6.13): replays recordings (`.rcrd`, see
//! `src/recording.ts`) natively and reports nodes, beams, aero elements, substeps, milliseconds per
//! step and the part of it the air pass takes.
//!
//! The air pass is timed by itself, on the world as the step will see it: after the step's commands
//! and before the step. It is run three times (the fastest is kept, to shed cache and clock noise)
//! and each run is undone (the forces it added, its per-element results and its clamp counter are
//! put back), so the step that follows is exactly the recording's step and the hash is unchanged.
//! The core itself never reads a clock; only this example does.
//!
//! Usage: cargo run --release -p beam-core --example aero_share -- [--steps N] <file.rcrd>...
//! `--steps N` stops each run after N steps (the final hash is then not compared). Debug builds are
//! far slower; only a release number means anything.

use beam_core::aero::apply_aero;
use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use std::fs;
use std::time::Instant;

const HEADER_BYTES: usize = 40;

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

/// Times the air pass on `world` and puts everything it touched back.
fn time_air(world: &mut World) -> f64 {
    let force = world.force.clone();
    let env = world.env_force.clone();
    let (af, aw, clamped) = (world.aero_force.clone(), world.aero_flow.clone(), world.aero_mach_clamped);
    let mut best = f64::INFINITY;
    for _ in 0..3 {
        let t = Instant::now();
        apply_aero(world);
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
        world.force.clone_from(&force);
        world.env_force.clone_from(&env);
        world.aero_force.clone_from(&af);
        world.aero_flow.clone_from(&aw);
        world.aero_mach_clamped = clamped;
    }
    best
}

fn main() {
    let mut files: Vec<String> = Vec::new();
    let mut limit = usize::MAX;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--steps" {
            limit = args.next().and_then(|v| v.parse().ok()).expect("--steps needs a number");
        } else {
            files.push(a);
        }
    }
    if files.is_empty() {
        eprintln!("usage: aero_share [--steps N] <file.rcrd>...");
        std::process::exit(2);
    }
    if cfg!(debug_assertions) {
        println!("[DEBUG BUILD: numbers meaningless]");
    }
    println!(
        "{:<24} {:>6} {:>6} {:>6} {:>6} {:>8} {:>9} {:>9} {:>9} {:>8} {:>7}",
        "run", "nodes", "beams", "aero", "steps", "max sub", "mean sub", "step ms", "air ms", "air %", "hash"
    );
    for f in &files {
        let bytes = fs::read(f).expect("cannot read file");
        let (lists, want) = read_recording(&bytes);
        let mut world = World::new();
        let mut results = Vec::new();
        apply_commands(&mut world, &lists[0], &mut results);
        let (mut step_ms, mut air_ms, mut sub_sum, mut max_sub) = (0.0f64, 0.0f64, 0u64, 0u32);
        let mut n = 0usize;
        for list in lists[1..].iter().take(limit) {
            apply_commands(&mut world, list, &mut results);
            air_ms += time_air(&mut world);
            let t = Instant::now();
            let s = step_with_rule(&mut world, SubstepRule::DEFAULT);
            step_ms += t.elapsed().as_secs_f64() * 1e3;
            max_sub = max_sub.max(s.max_substeps);
            sub_sum += s.max_substeps as u64;
            n += 1;
        }
        let name = f.rsplit(['/', '\\']).next().unwrap_or(f).trim_end_matches(".rcrd");
        let hash = if n == lists.len() - 1 {
            if state_hash(&world) == want { "equal" } else { "DIFFERS" }
        } else {
            "-"
        };
        println!(
            "{:<24} {:>6} {:>6} {:>6} {:>6} {:>8} {:>9.1} {:>9.3} {:>9.4} {:>7.1}% {:>7}",
            name,
            world.node_count(),
            world.beam_count(),
            world.aero_element_count(),
            n,
            max_sub,
            sub_sum as f64 / n as f64,
            step_ms / n as f64,
            air_ms / n as f64,
            100.0 * air_ms / step_ms,
            hash,
        );
    }
}
