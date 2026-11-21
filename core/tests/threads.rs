//! Island tasks on threads (plan 008, phase 8.1). The solve phase runs one pure task per island
//! on `World::threads` threads; outputs are stored by island index and merged in island order, so
//! the thread count and the order the tasks start in change no bit.
//!
//! - Every golden recording replays to its checkpoints and final hash on 2 and 8 threads and with
//!   the tasks reversed and permuted (one thread, forward, is what the golden tests already run).
//! - The 16-hopper scene (16 copies of the rigid hard-landing craft dropped on sand, 16 islands)
//!   gives one hash over 600 steps for every thread count and order; `test/threads.test.ts`
//!   checks the WebAssembly build gives the same [`HOPPERS_HASH`].
//! - The task code takes no world: a compile-time signature check plus a scan of the source of
//!   the modules a task runs.

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::island::Island;
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::task::{solve_island_task, IslandOut, Shared, TaskOrder};
use beam_core::world::World;

const HEADER_BYTES: usize = 40;

/// The 16-hopper scene's hash after 600 steps, on any thread count, in any task order, natively
/// and in WebAssembly.
const HOPPERS_HASH: u64 = 0x2425_7a32_91b1_4aea;
const HOPPER_STEPS: usize = 600;

/// Thread counts and orders every golden and the hopper scene are run with.
const CONFIGS: [(u32, TaskOrder); 5] = [
    (2, TaskOrder::Forward),
    (8, TaskOrder::Forward),
    (1, TaskOrder::Reversed),
    (1, TaskOrder::Permuted(0x5eed_0801)),
    (8, TaskOrder::Permuted(0x5eed_0802)),
];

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

fn replay_on(name: &str, bytes: &[u8]) {
    let rec = read_recording(bytes);
    for (threads, order) in CONFIGS {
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
        assert_eq!(checkpoints, rec.checkpoints, "{name}: checkpoints differ on {threads} threads, {order:?}");
        assert_eq!(state_hash(&world), rec.hash, "{name}: final hash differs on {threads} threads, {order:?}");
    }
}

#[test]
fn weak_bridge_replays_on_every_thread_count_and_order() {
    replay_on("weak-bridge", include_bytes!("../../test/fixtures/weak-bridge.rcrd"));
}

#[test]
fn tower_collapse_replays_on_every_thread_count_and_order() {
    replay_on("tower-collapse", include_bytes!("../../test/fixtures/tower-collapse.rcrd"));
}

#[test]
fn hard_landing_replays_on_every_thread_count_and_order() {
    replay_on("hard-landing", include_bytes!("../../test/fixtures/hard-landing.rcrd"));
}

#[test]
fn hard_landing_rigid_replays_on_every_thread_count_and_order() {
    replay_on("hard-landing-rigid", include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
}

#[test]
fn plane_circuit_replays_on_every_thread_count_and_order() {
    replay_on("plane-circuit", include_bytes!("../../test/fixtures/plane-circuit.rcrd"));
}

#[test]
fn raft_breach_replays_on_every_thread_count_and_order() {
    replay_on("raft-breach", include_bytes!("../../test/fixtures/raft-breach.rcrd"));
}

// ---- The 16-hopper scene ----------------------------------------------------------------------

const NONE: u32 = u32::MAX;
const HOPPER_SPOTS: [Real; 4] = [-12.0, -4.0, 4.0, 12.0];

fn cmd(kind: u32, a: u32, b: u32, f: &[Real]) -> Command {
    let mut ff = [0.0; 6];
    ff[..f.len()].copy_from_slice(f);
    Command { kind, a, b, reserved: 0, f: ff }
}

/// The scene's commands, built the same way as `hopperScene` in `test/threads.test.ts`: a flat
/// 65 × 65 ground (0.5 m cells from −16 m), all sand with the deform grid over it, then 16 copies
/// of the rigid hard-landing craft on a 4 × 4 grid of spots 8 m apart, copy `k` raised
/// `1 + k/4` m, then air and sleeping once.
fn hopper_scene() -> Vec<Command> {
    let rec = read_recording(include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
    let craft: Vec<&Command> = rec.lists[0].iter().filter(|c| !matches!(c.kind, 7 | 8 | 17 | 19)).collect();
    let air = rec.lists[0].iter().find(|c| c.kind == 19).expect("the craft has air").clone();
    let count = |kind| craft.iter().filter(|c| c.kind == kind).count() as u32;
    let (nodes, segments, elements) = (count(1), count(11), count(20));

    let mut out = vec![cmd(7, 65, 65, &[-16.0, -16.0, 0.5, 0.8])];
    out.push(cmd(24, 1, 0, &[5.0e6, 2.0e4, 0.55, 50e3, 0.5]));
    // Every cell sand (id 1): base-8 digits, 16 to a number, 96 to a record.
    let cells = 64 * 64;
    let mut start = 0;
    while start < cells {
        let n = (cells - start).min(96);
        let mut f = [0.0; 6];
        for k in 0..n {
            f[k / 16] += (8.0 as Real).powi((k % 16) as i32);
        }
        out.push(Command { kind: 25, a: start as u32, b: n as u32, reserved: 0, f });
        start += n;
    }
    out.push(cmd(26, 0, 0, &[-16.0, -16.0]));

    for k in 0..16u32 {
        let (x, z) = (HOPPER_SPOTS[(k % 4) as usize], HOPPER_SPOTS[(k / 4) as usize]);
        let lift = 1.0 + 0.25 * k as Real;
        let node = |i: u32| if i == NONE { NONE } else { i + k * nodes };
        let seg = |i: u32| if i == NONE { NONE } else { i + k * segments };
        let el = |i: u32| i + k * elements;
        let node_f = |v: Real| if v as u32 == NONE { v } else { (v as u32 + k * nodes) as Real };
        for c in &craft {
            let mut c = (*c).clone();
            match c.kind {
                1 => {
                    c.f[0] += x;
                    c.f[1] += lift;
                    c.f[2] += z;
                }
                2 | 9 => {
                    c.a = node(c.a);
                    c.b = node(c.b);
                }
                11 => c.a = seg(c.a),
                12 => {
                    c.a = node(c.a);
                    c.b = seg(c.b);
                }
                13 => {
                    c.a = seg(c.a);
                    c.b = seg(c.b);
                }
                20 => {}
                21 => {
                    c.a = el(c.a);
                    c.b = node(c.b);
                }
                22 => {
                    c.a = el(c.a);
                    c.b = node(c.b);
                    for v in &mut c.f[0..3] {
                        *v = node_f(*v);
                    }
                }
                other => panic!("the hopper craft has a command kind {other} this scene does not copy"),
            }
            out.push(c);
        }
    }
    out.push(air);
    out.push(cmd(17, 1, 0, &[]));
    out
}

fn run_hoppers(threads: u32, order: TaskOrder) -> (u64, u32) {
    let mut world = World::new();
    world.threads = threads;
    world.task_order = order;
    let mut results = Vec::new();
    apply_commands(&mut world, &hopper_scene(), &mut results);
    assert!(results.iter().all(|&r| r != beam_core::command::REJECTED), "a scene command was rejected");
    let mut islands = 0;
    let t = std::time::Instant::now();
    for _ in 0..HOPPER_STEPS {
        let stats = beam_core::sim::step_with_rule(&mut world, beam_core::solver::SubstepRule::DEFAULT);
        islands = islands.max(stats.islands);
    }
    println!("  {threads} threads, {order:?}: {:.2} s", t.elapsed().as_secs_f64());
    (state_hash(&world), islands)
}

#[test]
fn sixteen_hoppers_give_one_hash_on_every_thread_count_and_order() {
    // The runs are independent worlds, so they run side by side (each with its own task threads).
    let mut runs = vec![(1, TaskOrder::Forward)];
    runs.extend(CONFIGS);
    let results: Vec<(u64, u32)> = std::thread::scope(|s| {
        let handles: Vec<_> = runs.iter().map(|&(t, o)| s.spawn(move || run_hoppers(t, o))).collect();
        handles.into_iter().map(|h| h.join().expect("a hopper run panicked")).collect()
    });
    let (one, islands) = results[0];
    assert!(islands >= 16, "the scene should solve at least 16 islands at once, got {islands}");
    println!("16 hoppers: {HOPPER_STEPS} steps, up to {islands} islands, hash {one:016x}");
    for (&(threads, order), &(hash, _)) in runs.iter().zip(&results) {
        assert_eq!(hash, one, "hash differs on {threads} threads, {order:?}");
    }
    assert_eq!(one, HOPPERS_HASH, "the 16-hopper hash moved (it is also checked in WebAssembly)");
}

// ---- The task takes no world ------------------------------------------------------------------

#[test]
fn the_task_code_takes_no_world() {
    // The signature, checked by the compiler: an island and the shared settings, nothing else.
    let task: fn(&mut Island, &Shared) -> IslandOut = solve_island_task;
    let _ = task;
    // The source of what a task runs: the task module, contact finding, the solver and its
    // failure check (test modules excluded). None takes or names a world. (The body and joint
    // helpers the solver calls live beside `impl World` blocks; the signature above and the core's
    // rule of no global state are what keep a task from reaching the world through them.)
    let sources = [
        ("task.rs", include_str!("../src/task.rs")),
        ("contact.rs", include_str!("../src/contact.rs")),
        ("solver.rs", include_str!("../src/solver.rs")),
        ("failure.rs", include_str!("../src/failure.rs")),
    ];
    for (name, src) in sources {
        let code = src.split("#[cfg(test)]").next().unwrap();
        for bad in ["&mut World", "&World", ": World", "World::", "world::World", "use crate::world::{World"] {
            assert!(!code.contains(bad), "{name} mentions `{bad}`: an island task must not see the world");
        }
    }
}
