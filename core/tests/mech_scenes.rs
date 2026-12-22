//! Plan 014, phase 14.7 (J7): the mechanism scenes of the craft page end on one hash on 1, 2 and 8
//! threads in any task order.
//!
//! `scripts/mech-recordings.mjs` records four scenes of `src/mech-scenes.ts` in WebAssembly, with
//! their buttons pressed, and writes them to `test/fixtures/mech-*.rcrd`: the wheel-unit rover on
//! sand (drive, circle, brake), the three-hinge arm (reach, lock, lower), the hopper on compact legs
//! (drop, retract, deploy) and the plane with gear (retract, deploy). Each replays here, natively,
//! and must give the recording's checkpoint hashes and final hash on every configuration.

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::task::TaskOrder;
use beam_core::world::World;

const SCENES: [(&str, &[u8]); 8] = [
    ("unit rover", include_bytes!("../../test/fixtures/mech-unit.rcrd")),
    ("arm", include_bytes!("../../test/fixtures/mech-arm.rcrd")),
    ("hopper legs", include_bytes!("../../test/fixtures/mech-legs.rcrd")),
    ("plane gear", include_bytes!("../../test/fixtures/mech-gear.rcrd")),
    ("catch tower", include_bytes!("../../test/fixtures/mech-catch.rcrd")),
    ("catch ram bump", include_bytes!("../../test/fixtures/catch-ram-bump.rcrd")),
    ("catch ram crush", include_bytes!("../../test/fixtures/catch-ram-crush.rcrd")),
    ("catch ram break", include_bytes!("../../test/fixtures/catch-ram-break.rcrd")),
];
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

fn replay(name: &str, rec: &Recording, threads: u32, order: TaskOrder) {
    let mut world = World::new();
    world.threads = threads;
    world.task_order = order;
    let mut results = Vec::new();
    apply_commands(&mut world, &rec.lists[0], &mut results);
    let mut checkpoints = Vec::new();
    for (k, list) in rec.lists.iter().enumerate().skip(1) {
        apply_commands(&mut world, list, &mut results);
        step(&mut world);
        if k % rec.interval == 0 {
            checkpoints.push(state_hash(&world));
        }
    }
    assert_eq!(checkpoints, rec.checkpoints, "{name}: checkpoints differ from the WebAssembly recording on {threads} threads, {order:?}");
    assert_eq!(state_hash(&world), rec.hash, "{name}: final hash differs from the WebAssembly recording on {threads} threads, {order:?}");
    println!("{name} on {threads} threads, {order:?}: hash {:016x}", state_hash(&world));
}

// Plan 027 phase 23.3: one test per scene, so the harness runs them side by side. Each scene still
// runs on all six configurations and ends on the recorded checkpoints and hash.
const CONFIGS: [(u32, TaskOrder); 6] = [
    (1, TaskOrder::Forward),
    (2, TaskOrder::Forward),
    (8, TaskOrder::Forward),
    (1, TaskOrder::Reversed),
    (1, TaskOrder::Permuted(0x5eed_1407)),
    (8, TaskOrder::Permuted(0x5eed_1408)),
];

fn every_config(idx: usize) {
    let (name, bytes) = SCENES[idx];
    let rec = read_recording(bytes);
    std::thread::scope(|s| {
        let handles: Vec<_> = CONFIGS
            .iter()
            .map(|&(threads, order)| {
                let rec = &rec;
                s.spawn(move || replay(name, rec, threads, order))
            })
            .collect();
        for h in handles {
            h.join().expect("a replay panicked");
        }
    });
}

macro_rules! scene_tests {
    ($($test:ident => $idx:literal),* $(,)?) => { $( #[test] fn $test() { every_config($idx); } )* };
}

scene_tests! {
    mechanism_scene_0_ends_on_one_hash_on_every_thread_count_and_order => 0,
    mechanism_scene_1_ends_on_one_hash_on_every_thread_count_and_order => 1,
    mechanism_scene_2_ends_on_one_hash_on_every_thread_count_and_order => 2,
    mechanism_scene_3_ends_on_one_hash_on_every_thread_count_and_order => 3,
    mechanism_scene_4_ends_on_one_hash_on_every_thread_count_and_order => 4,
    mechanism_scene_5_ends_on_one_hash_on_every_thread_count_and_order => 5,
    mechanism_scene_6_ends_on_one_hash_on_every_thread_count_and_order => 6,
    mechanism_scene_7_ends_on_one_hash_on_every_thread_count_and_order => 7,
}
