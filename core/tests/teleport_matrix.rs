//! Plan 015, phase 15.8: K9 for the teleport matrix. Each recording, made in WebAssembly by
//! `test/teleport-k7-near.test.ts` (one per K7 part type: a move nearby, a far there and back, a far
//! move and the way back, in the three velocity modes) and `test/teleport-k8.test.ts` (K8's hard
//! cases: a group, a split, sleep, overlaps, contact after a move), replays to its hash here on 1, 2
//! and 8 threads in any task order. Every staging and every move in them is accepted, and the catch
//! tower's booster stays caught when the group moves and falls when the tower moves alone.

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

/// Replays `bytes` on every configuration; calls `probe` after each step of the first, with the
/// step count. Asserts the ABI, that the recording moves a craft, that every staging and move was
/// accepted, and the checkpoints and final hash.
fn replay(name: &str, bytes: &[u8], mut probe: impl FnMut(usize, &World)) {
    let rec = read_recording(bytes);
    assert_eq!(rec.abi, ABI_VERSION, "{name}");
    let moves = rec.lists.iter().flatten().filter(|c| c.kind == CMD_MOVE_VESSEL).count();
    assert!(moves > 0, "{name} moves a craft");
    // Plan 027 phase 23.3: the configurations are independent worlds. The first runs here (it feeds
    // `probe`); the rest run side by side with it.
    let one = |n: usize, probe: &mut dyn FnMut(usize, &World)| {
        let (threads, order) = CONFIGS[n];
        let mut w = World::new();
        w.threads = threads;
        w.task_order = order;
        let mut results = Vec::new();
        assert_eq!(apply_commands(&mut w, &rec.lists[0], &mut results), 0, "{name}: the setup");
        let mut cps = Vec::new();
        for (k, list) in rec.lists.iter().enumerate().skip(1) {
            apply_commands(&mut w, list, &mut results);
            for (c, r) in list.iter().zip(&results) {
                if c.kind == CMD_SET_MOVE || c.kind == CMD_MOVE_VESSEL {
                    assert_eq!(*r, 1, "{name}: command {} before step {k} accepted", c.kind);
                }
            }
            step(&mut w);
            probe(k, &w);
            if k % rec.interval == 0 {
                cps.push(state_hash(&w));
            }
        }
        assert_eq!(cps, rec.checkpoints, "{name}: checkpoints on {threads} threads, {order:?}");
        assert_eq!(state_hash(&w), rec.hash, "{name}: final hash on {threads} threads, {order:?}");
    };
    std::thread::scope(|s| {
        let handles: Vec<_> = (1..CONFIGS.len()).map(|n| s.spawn(move || one(n, &mut |_, _| {}))).collect();
        one(0, &mut probe);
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

/// K7: one recording per part type.
const K7: [(&str, &[u8]); 8] = [
    fixture!("teleport-k7-arm.rcrd"),
    fixture!("teleport-k7-slider.rcrd"),
    fixture!("teleport-k7-unit.rcrd"),
    fixture!("teleport-k7-legs.rcrd"),
    fixture!("teleport-k7-gear.rcrd"),
    fixture!("teleport-k7-rotor.rcrd"),
    fixture!("teleport-k7-catch.rcrd"),
    fixture!("teleport-k7-dock.rcrd"),
];

/// K8: the hard cases other than the catch group.
const K8: [(&str, &[u8]); 6] = [
    fixture!("teleport-k8-dock-split.rcrd"),
    fixture!("teleport-k8-landing-split.rcrd"),
    fixture!("teleport-k8-legs-sleep.rcrd"),
    fixture!("teleport-k8-overlap-craft.rcrd"),
    fixture!("teleport-k8-overlap-ground.rcrd"),
    fixture!("teleport-k8-contact.rcrd"),
];

// Plan 027 phase 23.3: one test per recording, so the harness runs them side by side. Each recording
// still runs on every configuration and ends on the same checkpoints and hash.
macro_rules! one_test_each {
    ($table:ident: $($test:ident => $idx:literal),* $(,)?) => {
        $(
            #[test]
            fn $test() {
                let (name, bytes) = $table[$idx];
                replay(name, bytes, |_, _| {});
            }
        )*
    };
}

one_test_each! { K7:
    k7_arm_replays => 0, k7_slider_replays => 1, k7_unit_replays => 2, k7_legs_replays => 3,
    k7_gear_replays => 4, k7_rotor_replays => 5, k7_catch_replays => 6, k7_dock_replays => 7,
}

one_test_each! { K8:
    k8_dock_split_replays => 0, k8_landing_split_replays => 1, k8_legs_sleep_replays => 2,
    k8_overlap_craft_replays => 3, k8_overlap_ground_replays => 4, k8_contact_replays => 5,
}

/// The catch tower's booster: its last 46 nodes, moved at step 400 of 4000.
const BOOSTER: std::ops::Range<usize> = 88..134;
const CATCH_MOVE: usize = 400;

/// The booster's mean height over the tower's node 0.
fn hang(w: &World) -> Real {
    let y: Real = BOOSTER.map(|i| w.pos[i].y).sum();
    y / BOOSTER.len() as Real - w.pos[0].y
}

fn catch_drop(name: &str, bytes: &[u8]) -> Real {
    let (mut at_move, mut end) = (0.0, 0.0);
    replay(name, bytes, |k, w| {
        if k == CATCH_MOVE {
            at_move = hang(w);
        }
        end = hang(w);
    });
    at_move - end
}

#[test]
fn the_catch_group_stays_caught() {
    let (name, bytes) = fixture!("teleport-k8-catch-group.rcrd");
    let drop = catch_drop(name, bytes);
    assert!(drop.abs() < 0.05, "{name}: the booster moved {drop} m against the tower in 60 s");
}

#[test]
fn the_catch_far_stays_caught() {
    let (name, bytes) = fixture!("teleport-k8-catch-far.rcrd");
    let drop = catch_drop(name, bytes);
    assert!(drop.abs() < 0.05, "{name}: the booster moved {drop} m against the tower in 60 s");
}

#[test]
fn the_tower_alone_drops_the_booster() {
    let (name, bytes) = fixture!("teleport-k8-catch-alone.rcrd");
    let drop = catch_drop(name, bytes);
    assert!(drop > 5.0, "{name}: the booster fell only {drop} m");
}
