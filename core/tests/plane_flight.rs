//! Phase 6.10: the plane flies and is steered.
//!
//! `test/fixtures/plane-circuit.rcrd` is the reference plane (`test/fixtures/plane.craft.json`)
//! started in the air at trim and flown round a circuit of four right turns by the simple pilot of
//! `src/plane-flight.ts`, recorded in WebAssembly by `scripts/plane-circuit.mjs`. Replayed here,
//! natively, it must give the recording's checkpoint hashes and final hash, and at no step may a
//! node be frozen or speed-clamped, the air's Mach clamp act, or a beam yield or break.

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::world::{World, BEAM_BROKEN, BEAM_YIELDED, NODE_FROZEN};

const FIXTURE: &[u8] = include_bytes!("../../test/fixtures/plane-circuit.rcrd");
const HEADER_BYTES: usize = 40;

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn u64_at(b: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(b[o..o + 8].try_into().unwrap())
}

fn command_at(b: &[u8]) -> Command {
    let w = std::mem::size_of::<Real>();
    let mut f = [0.0; 6];
    for (i, x) in f.iter_mut().enumerate() {
        *x = Real::from_le_bytes(b[16 + i * w..16 + (i + 1) * w].try_into().unwrap());
    }
    Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
}

struct Recording {
    lists: Vec<Vec<Command>>,
    interval: usize,
    checkpoints: Vec<u64>,
    hash: u64,
}

fn read_recording(bytes: &[u8]) -> Recording {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let interval = u32_at(bytes, 20) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let checkpoints = (0..cps).map(|i| u64_at(bytes, HEADER_BYTES + i * 8)).collect();
    let mut o = HEADER_BYTES + cps * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push((0..n).map(|i| command_at(&bytes[o + i * COMMAND_BYTES..])).collect());
        o += n * COMMAND_BYTES;
    }
    assert_eq!(o, bytes.len(), "extra bytes at the end");
    Recording { lists, interval, checkpoints, hash: u64_at(bytes, 32) }
}

#[test]
fn the_circuit_replays_natively_without_freeze_clamp_or_yield() {
    let rec = read_recording(FIXTURE);
    assert!(rec.lists.len() > 5000, "the circuit is a long flight");
    let mut world = World::new();
    let mut results = Vec::new();
    apply_commands(&mut world, &rec.lists[0], &mut results);
    let mut checkpoints = Vec::new();
    let mut max_substeps = 0;
    for (k, list) in rec.lists.iter().enumerate().skip(1) {
        apply_commands(&mut world, list, &mut results);
        max_substeps = max_substeps.max(step(&mut world));
        assert_eq!(world.clamped_nodes, 0, "a node was speed-clamped at step {k}");
        assert_eq!(world.aero_mach_clamped, 0, "the air's Mach clamp acted at step {k}");
        assert!(world.node_flags.iter().all(|f| f & NODE_FROZEN == 0), "a node froze at step {k}");
        assert!(world.beam_flags.iter().all(|f| f & (BEAM_YIELDED | BEAM_BROKEN) == 0), "a beam yielded or broke at step {k}");
        if k % rec.interval == 0 {
            checkpoints.push(state_hash(&world));
        }
    }
    assert_eq!(checkpoints, rec.checkpoints, "checkpoint hashes differ from the WebAssembly recording");
    assert_eq!(state_hash(&world), rec.hash, "final hash differs from the WebAssembly recording");
    assert!(max_substeps <= 24, "substeps {max_substeps} over the budget of 24");
    println!("plane circuit: {} steps, max substeps {max_substeps}, hash {:016x}", rec.lists.len() - 1, rec.hash);
}
