//! Plan 013, phase 13.7 (Plan 025's 25.3): the debug energy monitor over recorded scenes. Replays
//! each recording (`.rcrd`) with the monitor on and prints its flags, and checks the run still ends
//! on the recording's hash (the monitor reads only).
//!
//! Usage: cargo run --release -p beam-core --example energy_scan -- <file.rcrd>...

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use std::fs;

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

fn main() {
    let files: Vec<String> = std::env::args().skip(1).collect();
    let mut bad = 0;
    for (k, f) in files.iter().enumerate() {
        println!("{{\"type\":\"progress\",\"done\":{k},\"total\":{},\"unit\":\"files\",\"message\":\"files: {}\"}}", files.len(), f.replace('\\', "/"));
        let (lists, hash) = read_recording(&fs::read(f).expect("read recording"));
        let mut w = World::new();
        w.energy_monitor.on = true;
        let mut made = Vec::new();
        apply_commands(&mut w, &lists[0], &mut made);
        for list in &lists[1..] {
            apply_commands(&mut w, list, &mut made);
            step(&mut w);
        }
        let m = &w.energy_monitor;
        let same = state_hash(&w) == hash;
        if !same {
            bad += 1;
        }
        let name = std::path::Path::new(f).file_name().unwrap().to_string_lossy();
        println!("{name}: steps {}, flags {}, hash {}", lists.len() - 1, m.flag_count, if same { "same" } else { "DIFFERS" });
        for fl in m.flags.iter().take(5) {
            println!("  step {} node {}: {:.4} -> {:.4} J (tolerance {:.2e})", fl.step, fl.node, fl.before, fl.after, fl.tolerance);
        }
    }
    std::process::exit(bad);
}
