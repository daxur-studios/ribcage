//! Plan 016, phase 16.5, L6: every self-collision scene, recorded in WebAssembly by
//! `test/self-collision-l6.test.ts` (a broken leg, a soft wing crash, a hard landing, a seam cut
//! and a seam crushed, a wing fold, the gear's stroke and a leg sliding down a hull wall), replays
//! to its checkpoints and final hash here on 1, 2 and 8 threads in any task order, with every
//! command accepted.

use beam_core::command::*;
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::task::TaskOrder;
use beam_core::world::World;

const HEADER_BYTES: usize = 40;
/// The fixtures carry the current ABI (their header is patched on each bump).
use beam_core::ffi::ABI_VERSION;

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
    abi: u32,
    lists: Vec<Vec<Command>>,
    interval: usize,
    checkpoints: Vec<u64>,
    hash: u64,
}

fn read_recording(bytes: &[u8]) -> Recording {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES);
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
    assert_eq!(o, bytes.len());
    Recording { abi: u32_at(bytes, 8), lists, interval, checkpoints, hash: u64_at(bytes, 32) }
}

const CONFIGS: [(u32, TaskOrder); 6] = [
    (1, TaskOrder::Forward),
    (2, TaskOrder::Forward),
    (8, TaskOrder::Forward),
    (1, TaskOrder::Reversed),
    (1, TaskOrder::Permuted(0x5eed_0801)),
    (8, TaskOrder::Permuted(0x5eed_0802)),
];

// Plan 027 phase 23.3: one test per scene, with its six configurations running side by side.
// Every scene still runs on every config and ends on the same checkpoints and hash.
fn replay_config(name: &str, rec: &Recording, threads: u32, order: TaskOrder) {
    let mut w = World::new();
    w.threads = threads;
    w.task_order = order;
    let mut results = Vec::new();
    assert_eq!(apply_commands(&mut w, &rec.lists[0], &mut results), 0, "{name}: the setup");
    let mut cps = Vec::new();
    for (k, list) in rec.lists.iter().enumerate().skip(1) {
        let refused = apply_commands(&mut w, list, &mut results);
        assert_eq!(refused, 0, "{name}: commands before step {k} accepted");
        step(&mut w);
        if k % rec.interval == 0 {
            cps.push(state_hash(&w));
        }
    }
    assert_eq!(cps, rec.checkpoints, "{name}: checkpoints on {threads} threads, {order:?}");
    assert_eq!(state_hash(&w), rec.hash, "{name}: final hash on {threads} threads, {order:?}");
}

fn replay_all(name: &str, bytes: &[u8]) {
    let rec = read_recording(bytes);
    assert_eq!(rec.abi, ABI_VERSION, "{name}");
    let selfs = rec.lists.iter().flatten().filter(|c| c.kind == CMD_SET_SELF_COLLIDE).count();
    assert!(selfs > 0, "{name} turns self-collision on");
    std::thread::scope(|s| {
        let handles: Vec<_> = CONFIGS
            .iter()
            .map(|&(threads, order)| {
                let rec = &rec;
                s.spawn(move || replay_config(name, rec, threads, order))
            })
            .collect();
        for h in handles {
            h.join().expect("a replay panicked");
        }
    });
}

macro_rules! fixture {
    ($name:literal) => {
        ($name, include_bytes!(concat!("../../test/fixtures/", $name)) as &[u8])
    };
}

const SCENES: [(&str, &[u8]); 8] = [
    fixture!("self-leg.rcrd"),
    fixture!("self-wing.rcrd"),
    fixture!("self-hopper.rcrd"),
    fixture!("self-seam.rcrd"),
    fixture!("self-crush.rcrd"),
    fixture!("self-fold.rcrd"),
    fixture!("self-gear.rcrd"),
    fixture!("self-slide.rcrd"),
];

macro_rules! scene_tests {
    ($($test:ident => $idx:literal),* $(,)?) => {
        $(
            #[test]
            fn $test() {
                let (name, bytes) = SCENES[$idx];
                replay_all(name, bytes);
            }
        )*
    };
}

scene_tests! {
    self_leg_replays_to_one_hash_on_any_thread_count => 0,
    self_wing_replays_to_one_hash_on_any_thread_count => 1,
    self_hopper_replays_to_one_hash_on_any_thread_count => 2,
    self_seam_replays_to_one_hash_on_any_thread_count => 3,
    self_crush_replays_to_one_hash_on_any_thread_count => 4,
    self_fold_replays_to_one_hash_on_any_thread_count => 5,
    self_gear_replays_to_one_hash_on_any_thread_count => 6,
    self_slide_replays_to_one_hash_on_any_thread_count => 7,
}
