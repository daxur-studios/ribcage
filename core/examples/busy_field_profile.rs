//! Busy field profile (plan 038, phase 38.2): replays a field of resting blocks saved by
//! `scripts/busy-field-cost.mjs` (`BUSY_DUMP=1`) natively on one thread, settles it, then prints
//! the mean time of each part of the step and the final hash, so a change that should not move
//! results can be checked against the hash printed before it. Native timing only.
//!
//! Usage: cargo run --release -p beam-core --example busy_field_profile -- <setup.bin> [settle] [timed]

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step_with_rule, Profile};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use std::time::Instant;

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

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let file = args.first().expect("usage: busy_field_profile <setup.bin> [settle] [timed]");
    let settle: usize = args.get(1).map_or(360, |s| s.parse().unwrap());
    let timed: usize = args.get(2).map_or(240, |s| s.parse().unwrap());
    let bytes = std::fs::read(file).unwrap();
    let cmds: Vec<Command> = (0..bytes.len() / COMMAND_BYTES).map(|i| command_at(&bytes[i * COMMAND_BYTES..])).collect();
    let mut world = World::new();
    let mut res = Vec::new();
    apply_commands(&mut world, &cmds, &mut res);
    for s in 0..settle {
        step_with_rule(&mut world, SubstepRule::DEFAULT);
        if s % 120 == 0 {
            println!("{{\"type\":\"progress\",\"done\":{s},\"total\":{settle},\"unit\":\"steps\",\"message\":\"steps: settle\"}}");
        }
    }
    let mut sum = Profile::default();
    let mut islands = 0u64;
    let t0 = Instant::now();
    for _ in 0..timed {
        let st = step_with_rule(&mut world, SubstepRule::DEFAULT);
        islands += st.islands as u64;
        let p = st.profile;
        sum.forces += p.forces;
        sum.fuel += p.fuel;
        sum.search += p.search;
        sum.touch += p.touch;
        sum.build += p.build;
        sum.tasks += p.tasks;
        sum.merge += p.merge;
        sum.after += p.after;
    }
    let wall = t0.elapsed().as_secs_f64() * 1e3 / timed as f64;
    let ms = |n: u64| n as f64 / 1e6 / timed as f64;
    println!(
        "wall {wall:.3} ms/step; forces {:.3} fuel {:.3} search {:.3} touch {:.3} build {:.3} tasks {:.3} merge {:.3} after {:.3}; solved islands/step {:.1}; hash {:016x}",
        ms(sum.forces), ms(sum.fuel), ms(sum.search), ms(sum.touch), ms(sum.build), ms(sum.tasks), ms(sum.merge), ms(sum.after),
        islands as f64 / timed as f64, state_hash(&world)
    );
    println!("search {:?}", world.craft_search_stats());
}
