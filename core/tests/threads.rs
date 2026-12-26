//! Island tasks on threads (plan 008, phase 8.1). The solve phase runs one pure task per island
//! on `World::threads` threads; outputs are stored by island index and merged in island order, so
//! the thread count and the order the tasks start in change no bit.
//!
//! - Every golden recording replays to its checkpoints and final hash on 2 and 8 threads and with
//!   the tasks reversed and permuted (one thread, forward, is what the golden tests already run).
//! - The 16-hopper scene (16 copies of the rigid hard-landing craft dropped on sand, 16 islands)
//!   gives one hash over 600 steps for every thread count and order; `test/threads.test.ts`
//!   checks the WebAssembly build gives the same [`HOPPERS_HASH`].
//! - Two rovers through one mud patch and two hoppers landing on one sand patch (phase 8.2): two
//!   islands lower the same grid vertices, and the state and grid hashes are the same everywhere;
//!   one step's requests from four islands give one grid in all 24 orders.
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
/// and in WebAssembly. Moved in phase 15.13 (from `0xf7b1_e369_15a2_1ad6`): the soft-ground cap holds
/// the landing hoppers' ends to the recovery speed where sand sprang them out at up to 2.96 m/s.
const HOPPERS_HASH: u64 = 0xd415_84c1_b2b2_ab2f;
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
    // Plan 027 phase 23.3: the configurations are independent worlds, so they run side by side.
    std::thread::scope(|s| {
        let handles: Vec<_> = CONFIGS
            .iter()
            .map(|&(threads, order)| {
                let rec = &rec;
                s.spawn(move || {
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
                })
            })
            .collect();
        for h in handles {
            h.join().expect("a replay panicked");
        }
    });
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

/// A flat 65 × 65 ground (0.5 m cells from −16 m, friction 0.8) whose cells take the surface
/// `material(i, j)` (cell `i` along x, `j` along z; 0 is rock), surface 1 set to `surface`
/// (kp, cp, friction, bearing, max depth), and the deform grid over all of it.
fn flat_ground(surface: [Real; 5], material: impl Fn(usize, usize) -> u32) -> Vec<Command> {
    let mut out = vec![cmd(7, 65, 65, &[-16.0, -16.0, 0.5, 0.8])];
    out.push(cmd(24, 1, 0, &surface));
    // Base-8 digits, 16 to a number, 96 to a record.
    let cells = 64 * 64;
    let mut start = 0;
    while start < cells {
        let n = (cells - start).min(96);
        let mut f = [0.0; 6];
        for k in 0..n {
            let c = start + k;
            f[k / 16] += material(c % 64, c / 64) as Real * (8.0 as Real).powi((k % 16) as i32);
        }
        out.push(Command { kind: 25, a: start as u32, b: n as u32, reserved: 0, f });
        start += n;
    }
    out.push(cmd(26, 0, 0, &[-16.0, -16.0]));
    out
}

const SAND: [Real; 5] = [5.0e6, 2.0e4, 0.55, 50e3, 0.5];
const MUD: [Real; 5] = [1.0e6, 1.0e5, 0.3, 14e3, 1.0];

/// The rigid hard-landing craft (craft commands of list 0) and its air command.
fn hopper_craft() -> (Vec<Command>, Command) {
    let rec = read_recording(include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
    let craft = rec.lists[0].iter().filter(|c| !matches!(c.kind, 7 | 8 | 17 | 19)).cloned().collect();
    let air = rec.lists[0].iter().find(|c| c.kind == 19).expect("the craft has air").clone();
    (craft, air)
}

/// Copy `k` of the hopper craft, moved by `(x, lift, z)`, its indices after `k` earlier copies.
fn copy_hopper(out: &mut Vec<Command>, craft: &[Command], k: u32, x: Real, z: Real, lift: Real) {
    let count = |kind| craft.iter().filter(|c| c.kind == kind).count() as u32;
    let (nodes, segments, elements) = (count(1), count(11), count(20));
    let (beams, groups) = (count(2), count(37));
    let node = |i: u32| if i == NONE { NONE } else { i + k * nodes };
    let seg = |i: u32| if i == NONE { NONE } else { i + k * segments };
    let el = |i: u32| i + k * elements;
    let node_f = |v: Real| if v as u32 == NONE { v } else { (v as u32 + k * nodes) as Real };
    for c in craft {
        let mut c = c.clone();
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
            36 => c.a = node(c.a), // structural damping (13.4)
            37 => {} // a break group (13.5b): the copy numbers its own
            38 => {
                c.a += k * groups;
                for v in &mut c.f[0..c.b as usize] {
                    *v += (k * beams) as Real;
                }
            }
            other => panic!("the hopper craft has a command kind {other} this scene does not copy"),
        }
        out.push(c);
    }
}

/// The scene's commands, built the same way as `hopperScene` in `test/threads.test.ts`: a flat
/// 65 × 65 ground (0.5 m cells from −16 m), all sand with the deform grid over it, then 16 copies
/// of the rigid hard-landing craft on a 4 × 4 grid of spots 8 m apart, copy `k` raised
/// `1 + k/4` m, then air and sleeping once.
fn hopper_scene() -> Vec<Command> {
    let (craft, air) = hopper_craft();
    let mut out = flat_ground(SAND, |_, _| 1);
    for k in 0..16u32 {
        let (x, z) = (HOPPER_SPOTS[(k % 4) as usize], HOPPER_SPOTS[(k / 4) as usize]);
        copy_hopper(&mut out, &craft, k, x, z, 1.0 + 0.25 * k as Real);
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

// ---- Two islands on one patch (phase 8.2) ----------------------------------------------------

/// The rover of the milestone 7 ground scenes at the origin, compiled with its drive commands
/// last (`roverFixture` in `src/ground-scenes.ts`; `test/threads.test.ts` checks the file).
const ROVER: &[u8] = include_bytes!("../../test/fixtures/rover.cmds");
const ROVER_DRIVE: usize = 4;
const ROVERS_SETTLE: usize = 120;
const ROVERS_STEPS: usize = 1020;
const ROVER_X: Real = -6.0;
/// The rovers' centres: each one's inner wheels run 0.1 m from z = 0, both nearest the grid's
/// z = 0 row of vertices, so both islands lower the same vertices.
const ROVER_Z: [Real; 2] = [0.85, -0.85];
const HOPPERS2_STEPS: usize = 600;
/// The second hopper sits so that its foot 2 lands where the first one's foot 0 does.
const HOPPER2_AT: (Real, Real) = (4.48, 1.86);

/// The two-rover scene's state hash and deform-grid hash, the same on every thread count and order.
const ROVERS_HASH: (u64, u64) = (0x3171_50be_4793_fc5b, 0x3bfa_0db6_3152_2c71);
/// The two-hopper scene's state hash and deform-grid hash.
const HOPPERS2_HASH: (u64, u64) = (0x48c9_4952_8cef_5cd6, 0x0b06_dc10_2a0d_7e48);

fn rover_records() -> Vec<Command> {
    assert_eq!(ROVER.len() % COMMAND_BYTES, 0);
    (0..ROVER.len() / COMMAND_BYTES).map(|i| command_at(&ROVER[i * COMMAND_BYTES..])).collect()
}

/// Copy `k` of the rover, moved by `(x, z)`, its indices after `k` earlier copies; the setup and
/// the drive commands apart.
fn copy_rover(k: u32, x: Real, z: Real) -> (Vec<Command>, Vec<Command>) {
    let all = rover_records();
    let count = |kind| all.iter().filter(|c| c.kind == kind).count() as u32;
    let (nodes, segments, joints) = (count(1), count(11), count(15));
    let node = |i: u32| i + k * nodes;
    let seg = |i: u32| if i == NONE { NONE } else { i + k * segments };
    let mut out = Vec::new();
    for c in &all {
        let mut c = c.clone();
        match c.kind {
            1 => {
                c.f[0] += x;
                c.f[2] += z;
            }
            2 => {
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
            15 => {
                c.a = node(c.a);
                c.b = node(c.b);
                for v in &mut c.f[0..4] {
                    *v = node(*v as u32) as Real;
                }
            }
            16 => c.a += k * joints,
            other => panic!("the rover has a command kind {other} this scene does not copy"),
        }
        out.push(c);
    }
    let drive = out.split_off(out.len() - ROVER_DRIVE);
    assert!(drive.iter().all(|c| c.kind == 16), "the rover's last commands should be its drive");
    (out, drive)
}

/// Rock with one 6 m × 8 m patch of mud around the origin (cells whose centre is within
/// |x| ≤ 3 m, |z| ≤ 4 m).
fn mud_patch() -> Vec<Command> {
    let centre = |i: usize| -16.0 + 0.5 * (i as Real + 0.5);
    flat_ground(MUD, |i, j| (centre(i).abs() <= 3.0 && centre(j).abs() <= 4.0) as u32)
}

/// Two rovers side by side from x = −6 m, settled, then driven through the mud.
fn rovers_scene(which: &[u32]) -> (Vec<Command>, Vec<Command>) {
    let mut setup = mud_patch();
    let mut drive = Vec::new();
    for (n, &k) in which.iter().enumerate() {
        let (s, d) = copy_rover(n as u32, ROVER_X, ROVER_Z[k as usize]);
        setup.extend(s);
        drive.extend(d);
    }
    (setup, drive)
}

/// Two hoppers dropped on sand, one foot each on one spot: the first from 1 m, the second from 1.5 m.
fn hoppers2_scene(which: &[u32]) -> Vec<Command> {
    let (craft, air) = hopper_craft();
    let mut out = flat_ground(SAND, |_, _| 1);
    let spots = [(0.0, 0.0, 1.0), (HOPPER2_AT.0, HOPPER2_AT.1, 1.5)];
    for (n, &k) in which.iter().enumerate() {
        let (x, z, lift) = spots[k as usize];
        copy_hopper(&mut out, &craft, n as u32, x, z, lift);
    }
    out.push(air);
    out.push(cmd(17, 1, 0, &[]));
    out
}

/// FNV-1a over the deform grid's height bits.
fn grid_hash(world: &World) -> u64 {
    let grid = world.terrain.as_ref().and_then(|t| t.grid.as_ref()).expect("the scene has a deform grid");
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for v in &grid.heights {
        for b in v.to_bits().to_le_bytes() {
            h = (h ^ b as u64).wrapping_mul(0x100_0000_01b3);
        }
    }
    h
}

struct Run {
    state: u64,
    grid: u64,
    /// The grid vertices lowered from where they began.
    dented: Vec<usize>,
    /// Requests to lower the grid over the run.
    stamps: u32,
    max_islands: u32,
}

/// Runs a scene: `setup` at the start, `drive` before step `settle`, `steps` steps in all.
fn run_scene(setup: &[Command], drive: &[Command], settle: usize, steps: usize, threads: u32, order: TaskOrder) -> Run {
    let mut world = World::new();
    world.threads = threads;
    world.task_order = order;
    let mut results = Vec::new();
    apply_commands(&mut world, setup, &mut results);
    assert!(results.iter().all(|&r| r != beam_core::command::REJECTED), "a scene command was rejected");
    let before = world.terrain.as_ref().unwrap().grid.as_ref().unwrap().heights.clone();
    let (mut stamps, mut max_islands) = (0, 0);
    for s in 0..steps {
        if s == settle {
            results.clear();
            apply_commands(&mut world, drive, &mut results);
            assert!(results.iter().all(|&r| r != beam_core::command::REJECTED), "a drive command was rejected");
        }
        let stats = beam_core::sim::step_with_rule(&mut world, beam_core::solver::SubstepRule::DEFAULT);
        stamps += stats.stamp_requests;
        max_islands = max_islands.max(stats.islands);
    }
    let after = &world.terrain.as_ref().unwrap().grid.as_ref().unwrap().heights;
    let dented = (0..before.len()).filter(|&v| after[v] < before[v]).collect();
    Run { state: state_hash(&world), grid: grid_hash(&world), dented, stamps, max_islands }
}

/// Runs a scene with both crafts on one thread forward and on every configuration, side by side,
/// and with each craft alone; checks one state and grid hash everywhere and that the two crafts
/// lower some of the same vertices.
fn check_shared_patch<F>(name: &str, scene: F, settle: usize, steps: usize, pinned: (u64, u64))
where
    F: Fn(&[u32]) -> (Vec<Command>, Vec<Command>) + Sync,
{
    let mut runs = vec![(1, TaskOrder::Forward)];
    runs.extend(CONFIGS);
    let scene = &scene;
    let (both, solo): (Vec<Run>, Vec<Run>) = std::thread::scope(|s| {
        let both: Vec<_> = runs
            .iter()
            .map(|&(t, o)| {
                s.spawn(move || {
                    let (setup, drive) = scene(&[0, 1]);
                    run_scene(&setup, &drive, settle, steps, t, o)
                })
            })
            .collect();
        let solo: Vec<_> = [0u32, 1]
            .iter()
            .map(|&k| {
                s.spawn(move || {
                    let (setup, drive) = scene(&[k]);
                    run_scene(&setup, &drive, settle, steps, 1, TaskOrder::Forward)
                })
            })
            .collect();
        (
            both.into_iter().map(|h| h.join().expect("a run panicked")).collect(),
            solo.into_iter().map(|h| h.join().expect("a run panicked")).collect(),
        )
    });
    let one = &both[0];
    let shared = solo[0].dented.iter().filter(|v| solo[1].dented.contains(v)).count();
    println!(
        "{name}: state {:016x}, grid {:016x}, {} stamp requests, up to {} islands, {} vertices lowered ({}, {} alone, {} by both alone)",
        one.state,
        one.grid,
        one.stamps,
        one.max_islands,
        one.dented.len(),
        solo[0].dented.len(),
        solo[1].dented.len(),
        shared
    );
    assert!(one.max_islands >= 2, "{name}: the crafts should be separate islands");
    assert!(one.stamps > 0, "{name}: the crafts should ask to lower the grid");
    assert!(shared > 0, "{name}: the two crafts should lower some of the same vertices");
    for (&(threads, order), run) in runs.iter().zip(&both) {
        assert_eq!((run.state, run.grid), (one.state, one.grid), "{name}: differs on {threads} threads, {order:?}");
    }
    assert_eq!((one.state, one.grid), pinned, "{name}: the state or grid hash moved");
}

#[test]
fn two_rovers_through_one_mud_patch_give_one_grid_on_every_thread_count_and_order() {
    check_shared_patch("two rovers", rovers_scene, ROVERS_SETTLE, ROVERS_STEPS, ROVERS_HASH);
}

#[test]
fn two_hoppers_on_one_sand_patch_give_one_grid_on_every_thread_count_and_order() {
    check_shared_patch("two hoppers", |w| (hoppers2_scene(w), Vec::new()), usize::MAX, HOPPERS2_STEPS, HOPPERS2_HASH);
}

/// One step's requests from four islands, overlapping on shared vertices (wide and narrow
/// footprints, a footprint between vertices, a target past the sink limit, a target past the
/// depth floor, equal targets), applied as one list in all 24 orders of the islands: one grid.
#[test]
fn four_islands_requests_in_all_24_orders_give_one_grid() {
    use beam_core::terrain::{Stamp, Terrain};
    let st = |x, z, radius, target, max_depth| Stamp { x, z, radius, target, max_depth };
    let islands: [Vec<Stamp>; 4] = [
        vec![st(0.0, 0.0, 0.4, -0.03, 0.5), st(0.5, 0.0, 0.3, -0.2, 0.5)],
        vec![st(0.1, 0.05, 0.3, -0.02, 0.5), st(0.13, 0.12, 0.05, -0.04, 0.5), st(0.5, 0.0, 0.05, -0.2, 0.5)],
        vec![st(-0.25, 0.0, 0.6, -0.01, 1.0), st(0.0, 0.25, 0.25, -0.03, 0.5)],
        vec![st(0.25, 0.25, 0.4, -0.9, 0.3), st(0.0, 0.0, 0.25, -0.03, 0.5), st(-0.5, -0.5, 0.2, -0.045, 0.5)],
    ];
    let mut ground = Terrain::flat(65, 65, -16.0, -16.0, 0.5, 0.8);
    ground.set_grid(-16.0, -16.0);
    let apply = |perm: &[usize; 4]| {
        let mut t = ground.clone();
        let list: Vec<Stamp> = perm.iter().flat_map(|&i| islands[i].iter().copied()).collect();
        t.apply_stamps(&list);
        t.grid.expect("the grid stays").heights
    };
    // Heap's algorithm: every one of the 24 orders once.
    let mut perm = [0usize, 1, 2, 3];
    let mut grids = vec![apply(&perm)];
    let mut c = [0usize; 4];
    let mut i = 0;
    while i < 4 {
        if c[i] < i {
            if i % 2 == 0 {
                perm.swap(0, i);
            } else {
                perm.swap(c[i], i);
            }
            grids.push(apply(&perm));
            c[i] += 1;
            i = 0;
        } else {
            c[i] = 0;
            i += 1;
        }
    }
    assert_eq!(grids.len(), 24);
    let flat = &ground.grid.as_ref().unwrap().heights;
    let lowered = (0..flat.len()).filter(|&v| grids[0][v] < flat[v]).count();
    assert!(lowered >= 10, "the requests should lower many vertices, lowered {lowered}");
    for g in &grids {
        assert!(g.iter().zip(&grids[0]).all(|(a, b)| a.to_bits() == b.to_bits()), "an order gave a different grid");
    }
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

/// Rover commands from [`copy_rover`] moved past `nodes` earlier nodes and `segments` earlier
/// segments (joints keep their numbers: nothing before the rovers has any).
fn shift_rover(cmds: &mut [Command], nodes: u32, segments: u32) {
    let seg = |i: u32| if i == NONE { NONE } else { i + segments };
    for c in cmds {
        match c.kind {
            1 | 16 => {}
            2 => {
                c.a += nodes;
                c.b += nodes;
            }
            11 => c.a = seg(c.a),
            12 => {
                c.a += nodes;
                c.b = seg(c.b);
            }
            13 => {
                c.a = seg(c.a);
                c.b = seg(c.b);
            }
            15 => {
                c.a += nodes;
                c.b += nodes;
                for v in &mut c.f[0..4] {
                    *v += nodes as Real;
                }
            }
            other => panic!("unexpected rover command kind {other}"),
        }
    }
}

/// B3's layout (Plan 008, "The performance budget"), for the contact search only: 8 hoppers and
/// 8 rovers parked apart, plus 40 loose wreck cubes in 20 touching pairs between them. Every node
/// and beam is a surface feature (the fixtures carry no flags; all flagged is the worst case), and
/// each vessel gets one coarse capsule over its farthest pair of nodes holding all its spheres.
fn b3_search_world() -> World {
    use beam_core::real::Vec3;
    use beam_core::world::BeamSpec;
    let (craft, _) = hopper_craft();
    let mut out = Vec::new();
    for k in 0..8u32 {
        let (x, z) = (HOPPER_SPOTS[(k % 4) as usize], -12.0 + 8.0 * (k / 4) as Real);
        copy_hopper(&mut out, &craft, k, x, z, 0.0);
    }
    let count = |kind| out.iter().filter(|c: &&Command| c.kind == kind).count() as u32;
    let (nodes, segments) = (count(1), count(11));
    for k in 0..8u32 {
        let (x, z) = (HOPPER_SPOTS[(k % 4) as usize], 4.0 + 8.0 * (k / 4) as Real);
        let (mut setup, _) = copy_rover(k, x, z);
        shift_rover(&mut setup, nodes, segments);
        out.extend(setup);
    }
    let mut w = World::new();
    let mut results = Vec::new();
    apply_commands(&mut w, &out, &mut results);
    assert!(results.iter().all(|&r| r != beam_core::command::REJECTED), "a layout command was rejected");
    let spec = BeamSpec { rest: 0.4, compliance: 1e-8, damping: 0.0, yield_strain: 1.0, break_strain: 2.0 };
    for p in 0..20 {
        let base = Vec3::new(-15.0 + 1.5 * p as Real, 0.5, if p % 2 == 0 { -0.5 } else { 0.5 });
        for c in 0..2 {
            let o = base + Vec3::new(0.0, 0.0, c as Real * (0.4 + 0.1 - 0.004));
            let n0 = w.node_count();
            for i in 0..8 {
                let d = Vec3::new((i & 1) as Real, (i >> 1 & 1) as Real, (i >> 2 & 1) as Real) * 0.4;
                w.add_node(o + d, 1.0, 0.05);
            }
            for (a, b) in [(0, 1), (2, 3), (4, 5), (6, 7), (0, 2), (1, 3), (4, 6), (5, 7), (0, 4), (1, 5), (2, 6), (3, 7), (0, 7), (1, 6), (2, 5), (3, 4)] {
                w.add_beam(n0 + a, n0 + b, spec);
            }
        }
    }
    let flag_all = |w: &mut World, beams: bool| {
        let n = if beams { w.beam_count() } else { w.node_count() };
        for start in (0..n).step_by(24) {
            let mut m = 0u32;
            for k in 0..24.min(n - start) {
                let i = start + k;
                if if beams { w.beam_alive(i) } else { w.node_alive(i) } {
                    m |= 1 << k;
                }
            }
            assert!(w.set_collide(beams, start, &[m]));
        }
    };
    flag_all(&mut w, false);
    flag_all(&mut w, true);
    w.find_craft_pairs(); // vessel ids
    for v in 0..w.vessel_ids() {
        let mine: Vec<u32> = (0..w.node_count()).filter(|&i| w.node_alive(i) && w.node_vessel(i) == v).collect();
        let (mut best, mut ab) = (-1.0, (0, 0));
        for (x, &i) in mine.iter().enumerate() {
            for &j in &mine[x + 1..] {
                let d = (w.pos[i as usize] - w.pos[j as usize]).length();
                if d > best {
                    best = d;
                    ab = (i, j);
                }
            }
        }
        if best <= 0.0 {
            continue;
        }
        let (a, b) = (w.pos[ab.0 as usize], w.pos[ab.1 as usize]);
        let mut r: Real = 0.0;
        for &i in &mine {
            let t = beam_core::collide::closest_on_segment(w.pos[i as usize], a, b);
            r = r.max((w.pos[i as usize] - (a + (b - a) * t)).length() + w.radius[i as usize]);
        }
        w.add_coarse_shape(ab.0, ab.1, r * 1.001, v).expect("a shape");
    }
    w
}

/// Phase 8.4: on B3's layout the cell size changes only the time, never the pairs; prints each
/// size's search time (run with `--release --nocapture` for the numbers ER 008 logs).
#[test]
fn b3_layout_cell_sizes_give_one_pair_list() {
    let mut w = b3_search_world();
    let runs = if cfg!(debug_assertions) { 3 } else { 300 };
    let mut lists = Vec::new();
    // Warm the caches first so the first size timed is not the slowest by order alone.
    for _ in 0..runs {
        w.find_craft_pairs();
    }
    for size in [0.5, 1.0, 2.0] {
        w.set_cell_size(size);
        w.find_craft_pairs();
        let t = std::time::Instant::now();
        for _ in 0..runs {
            w.find_craft_pairs();
        }
        let us = t.elapsed().as_secs_f64() * 1e6 / runs as f64;
        let s = w.craft_search_stats();
        println!(
            "  cell {size} m: {us:.0} us per search; {} nodes, {} features, {} vessel pairs, {} coarse pairs, {} kept, {} candidates, {} pairs",
            w.node_count(), s.features, s.vessel_pairs, s.coarse_pairs, s.kept, s.candidates, s.pairs
        );
        lists.push(w.craft_pairs().iter().map(|p| (p.kind, p.a, p.b, p.gap.to_bits())).collect::<Vec<_>>());
    }
    assert_eq!(lists[0], lists[1]);
    assert_eq!(lists[1], lists[2]);
    assert!(!lists[0].is_empty(), "the touching wreck pairs should be listed");
}

/// The contact search runs its per-item parts on the pool (B3 serial-share follow-up): on B3's
/// layout the pair list and the search counts are bit for bit the same on 1, 2, 3 and 8 threads,
/// every field of every pair.
#[test]
fn b3_layout_search_gives_one_pair_list_on_every_thread_count() {
    let mut w = b3_search_world();
    let mut lists = Vec::new();
    for threads in [1u32, 2, 3, 8, 1] {
        w.threads = threads;
        w.find_craft_pairs();
        let s = w.craft_search_stats();
        let pairs: Vec<_> = w
            .craft_pairs()
            .iter()
            .map(|p| {
                let bits = |v: beam_core::real::Vec3| (v.x.to_bits(), v.y.to_bits(), v.z.to_bits());
                (p.kind, p.a, p.b, p.gap.to_bits(), p.margin.to_bits(), bits(p.pa), bits(p.pb))
            })
            .collect();
        lists.push((s.features, s.vessel_pairs, s.coarse_pairs, s.kept, s.candidates, s.pairs, pairs));
    }
    assert!(!lists[0].6.is_empty(), "the touching wreck pairs should be listed");
    for l in &lists[1..] {
        assert!(*l == lists[0], "the pair list changed with the thread count");
    }
}

// ---- Craft that join and separate (phase 8.6) ------------------------------------------------

/// The join-and-separate scene's state hash after [`JOIN_STEPS`], on any thread count, in any task
/// order, natively and in WebAssembly (`test/threads.test.ts`).
const JOIN_HASH: u64 = 0x59ac_4f0b_2d2e_a944;
const JOIN_STEPS: usize = 1200;
const JOIN_SETTLE: usize = 120;
/// The step the drives reverse: about 4 s after they start, so each pair has met and pushed.
const JOIN_BACK: usize = 360;
/// Four rovers on rock, two pairs along x: each pair's two rovers start 5 m (5.4 m) apart centre
/// to centre, about 2 m (2.4 m) of clear ground between their wheels, so the second pair meets
/// later. Even ones drive forward (+x), odd ones in reverse; after [`JOIN_BACK`] all reverse.
const JOIN_AT: [(Real, Real); 4] = [(-2.5, 3.0), (2.5, 3.0), (-2.7, -3.0), (2.7, -3.0)];

/// `CMD_SET_COLLIDE` records flagging slots `0..count` of nodes or beams, 144 to a record (the
/// bytes `CommandBatch.allCollide` writes).
fn collide_all(beams: bool, count: u32) -> Vec<Command> {
    (0..count)
        .step_by(144)
        .map(|start| {
            let mut f = [0.0; 6];
            for i in start..count.min(start + 144) {
                f[((i - start) / 24) as usize] += (2.0 as Real).powi(((i - start) % 24) as i32);
            }
            Command { kind: 32, a: beams as u32, b: start, reserved: 0, f }
        })
        .collect()
}

/// Flat rock (65 × 65, 0.5 m cells from −16 m, friction 0.8), the listed rovers of [`JOIN_AT`]
/// (copy `n` at spot `which[n]`), then every node and beam flagged for craft contact. Returns the
/// setup, the drive towards the partner and the drive back.
fn join_scene(which: &[usize], at: &[(Real, Real)], toward: &[Real]) -> (Vec<Command>, Vec<Command>, Vec<Command>) {
    let mut setup = vec![cmd(7, 65, 65, &[-16.0, -16.0, 0.5, 0.8])];
    let (mut go, mut back) = (Vec::new(), Vec::new());
    for (n, &k) in which.iter().enumerate() {
        let (s, d) = copy_rover(n as u32, at[k].0, at[k].1);
        setup.extend(s);
        for c in d {
            let (mut g, mut b) = (c.clone(), c.clone());
            g.f[0] *= toward[k];
            b.f[0] *= -toward[k];
            go.push(g);
            back.push(b);
        }
    }
    let count = |kind| setup.iter().filter(|c| c.kind == kind).count() as u32;
    let (nodes, beams) = (count(1), count(2));
    setup.extend(collide_all(false, nodes));
    setup.extend(collide_all(true, beams));
    (setup, go, back)
}

struct JoinRun {
    world: World,
    /// Islands per step.
    islands: Vec<u32>,
    contacts: u32,
    began: u32,
}

fn run_join(setup: &[Command], go: &[Command], back: &[Command], steps: usize, threads: u32, order: TaskOrder) -> JoinRun {
    let mut world = World::new();
    world.threads = threads;
    world.task_order = order;
    let mut results = Vec::new();
    apply_commands(&mut world, setup, &mut results);
    assert!(results.iter().all(|&r| r != beam_core::command::REJECTED), "a scene command was rejected");
    let (mut islands, mut contacts, mut began) = (Vec::new(), 0, 0);
    for s in 0..steps {
        let list = if s == JOIN_SETTLE { go } else if s == JOIN_BACK { back } else { &[][..] };
        if !list.is_empty() {
            results.clear();
            apply_commands(&mut world, list, &mut results);
            assert!(results.iter().all(|&r| r != beam_core::command::REJECTED), "a drive command was rejected");
        }
        let stats = beam_core::sim::step_with_rule(&mut world, beam_core::solver::SubstepRule::DEFAULT);
        islands.push(stats.islands);
        contacts += stats.craft_contacts;
        began += world.events.iter().filter(|e| e.kind == beam_core::event::EVENT_CONTACT_BEGAN).count() as u32;
    }
    JoinRun { world, islands, contacts, began }
}

/// Four rovers driven into each other in pairs and backed apart: while a pair pushes, its two
/// rovers are one island (four islands become two), and apart again they are two. One hash on 1,
/// 2 and 8 threads and every order over 1,200 steps.
#[test]
fn rovers_that_join_and_separate_give_one_hash_on_every_thread_count_and_order() {
    let mut runs = vec![(1, TaskOrder::Forward)];
    runs.extend(CONFIGS);
    let toward = [1.0, -1.0, 1.0, -1.0];
    let results: Vec<JoinRun> = std::thread::scope(|s| {
        let handles: Vec<_> = runs
            .iter()
            .map(|&(t, o)| {
                s.spawn(move || {
                    let (setup, go, back) = join_scene(&[0, 1, 2, 3], &JOIN_AT, &toward);
                    run_join(&setup, &go, &back, JOIN_STEPS, t, o)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().expect("a join run panicked")).collect()
    });
    let one = &results[0];
    let hash = state_hash(&one.world);
    let isl = &one.islands;
    let first_two = isl.iter().position(|&n| n == 2);
    let last_two = isl.iter().rposition(|&n| n == 2);
    println!(
        "join and separate: {JOIN_STEPS} steps, hash {hash:016x}, {} craft contacts solved, {} contact_began events, \
         islands {}..{}, two islands from step {first_two:?} to {last_two:?}, {} at the end",
        one.contacts,
        one.began,
        isl.iter().min().unwrap(),
        isl.iter().max().unwrap(),
        isl[JOIN_STEPS - 1]
    );
    assert_eq!(isl[JOIN_SETTLE - 1], 4, "four rovers apart are four islands");
    assert!(first_two.is_some(), "both pairs should be joined at once (two islands)");
    assert!(first_two.unwrap() < JOIN_BACK, "the pairs should meet before the drives reverse");
    assert_eq!(isl[JOIN_STEPS - 1], 4, "backed apart, the rovers are four islands again");
    assert!(one.contacts > 0 && one.began >= 2, "both pairs should touch");
    for (&(threads, order), run) in runs.iter().zip(&results) {
        assert_eq!(state_hash(&run.world), hash, "join and separate: hash differs on {threads} threads, {order:?}");
        assert_eq!(&run.islands, isl, "join and separate: islands differ on {threads} threads, {order:?}");
    }
    assert_eq!(hash, JOIN_HASH, "the join-and-separate hash moved (it is also checked in WebAssembly)");
}

/// FNV-1a over the position and velocity bits of nodes `from..to` and the angles of joints
/// `jfrom..jto`: one craft's state, comparable between worlds that number it differently.
fn craft_hash(w: &World, from: u32, to: u32, jfrom: u32, jto: u32) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |x: Real| {
        for b in x.to_bits().to_le_bytes() {
            h = (h ^ b as u64).wrapping_mul(0x100_0000_01b3);
        }
    };
    for i in from..to {
        let (p, v) = (w.pos[i as usize], w.vel[i as usize]);
        for x in [p.x, p.y, p.z, v.x, v.y, v.z] {
            eat(x);
        }
    }
    for j in jfrom..jto {
        eat(w.joint_angle[j as usize]);
    }
    h
}

/// Two flagged rovers driven side by side 0.2 m apart (wheel to wheel) never touch: each one's
/// state is bit for bit what it is when it runs alone.
#[test]
fn craft_that_never_touch_give_the_same_hash_as_each_alone() {
    let at = [(-6.0, 1.05), (-6.0, -1.05)];
    let toward = [1.0, 1.0];
    let (both, alone): (JoinRun, Vec<JoinRun>) = std::thread::scope(|s| {
        let both = s.spawn(|| {
            let (setup, go, back) = join_scene(&[0, 1], &at, &toward);
            run_join(&setup, &go, &back, JOIN_STEPS, 2, TaskOrder::Forward)
        });
        let alone: Vec<_> = [0usize, 1]
            .iter()
            .map(|&k| {
                s.spawn(move || {
                    let (setup, go, back) = join_scene(&[k], &at, &toward);
                    run_join(&setup, &go, &back, JOIN_STEPS, 1, TaskOrder::Forward)
                })
            })
            .collect();
        (both.join().unwrap(), alone.into_iter().map(|h| h.join().unwrap()).collect())
    });
    let nodes = alone[0].world.node_count();
    let joints = alone[0].world.joint_count() as u32;
    assert_eq!(both.world.node_count(), 2 * nodes);
    assert_eq!(both.contacts, 0, "the rovers should never touch");
    assert_eq!(both.islands.iter().max(), Some(&2));
    for k in 0..2u32 {
        let together = craft_hash(&both.world, k * nodes, (k + 1) * nodes, k * joints, (k + 1) * joints);
        let solo = craft_hash(&alone[k as usize].world, 0, nodes, 0, joints);
        println!("never touch: rover {k} {together:016x} together, {solo:016x} alone");
        assert_eq!(together, solo, "rover {k} moved differently next to the other");
    }
}

// ---- Islands as copies (phase 8.11) ----------------------------------------------------------

/// One step the way the browser's simulation worker takes it with `lanes − 1` pool workers:
/// island `i` is solved in place when `i % lanes == 0`, else from a packed copy whose reply is
/// unpacked over the island. With `check`, every copied island is also solved in place from a
/// second copy and the two islands must pack to the same bytes: the reply carries every field the
/// solve writes. Returns the largest substep count.
fn step_copied(world: &mut World, lanes: usize, check: bool) -> u32 {
    use beam_core::wire::{pack_island, pack_task, run_task, unpack_island, unpack_reply, In, Out};
    let mut b = beam_core::sim::begin_step(world, beam_core::task::Substeps::Rule(beam_core::solver::SubstepRule::DEFAULT));
    let shared = Shared { ground: world.ground(), max_speed: world.max_speed, estimate: world.est.on, substeps: b.substeps, ground_waves: &world.ground_waves, step: world.step_count };
    let mut outs = Vec::new();
    for (i, isl) in b.islands.iter_mut().enumerate() {
        if isl.skipped {
            outs.push(IslandOut::default());
            continue;
        }
        beam_core::task::prepare_island(isl, &shared);
        if i % lanes == 0 {
            outs.push(beam_core::task::solve_prepared(isl, shared.max_speed, shared.substeps));
            continue;
        }
        let (mut task, mut reply) = (Out::default(), Out::default());
        pack_task(isl, shared.max_speed, shared.substeps, &mut task);
        run_task(&task.bytes, &mut reply).expect("the task packet should read back");
        let local = check.then(|| {
            let mut whole = Out::default();
            pack_island(isl, &mut whole);
            let mut copy = unpack_island(&mut In::new(&whole.bytes)).unwrap();
            let out = beam_core::task::solve_prepared(&mut copy, shared.max_speed, shared.substeps);
            (copy, out)
        });
        let out = unpack_reply(&reply.bytes, isl).expect("the reply should read back");
        if let Some((copy, local_out)) = local {
            let (mut a, mut c) = (Out::default(), Out::default());
            pack_island(isl, &mut a);
            pack_island(&copy, &mut c);
            assert!(a.bytes == c.bytes, "island {i}: solved from a copy differs from solved in place");
            assert_eq!(out, local_out, "island {i}: the report differs");
        }
        outs.push(out);
    }
    if let Some(terrain) = world.terrain.as_ref().filter(|t| t.grid.is_some()) {
        for (isl, out) in b.islands.iter().zip(outs.iter_mut()) {
            if out.solved {
                out.stamps = beam_core::task::stamp_requests(isl, &beam_core::terrain::Ground::Flat(terrain));
            }
        }
    }
    beam_core::sim::finish_step(world, b, outs).max_substeps
}

/// The 16-hopper scene stepped through copies with 1, 2 and 4 lanes, the estimate on for one run
/// (it sizes the contact impulses the reply carries): the same hash as on threads.
#[test]
fn sixteen_hoppers_solved_from_copies_give_the_same_hash() {
    let runs: [(usize, bool); 3] = [(2, false), (5, true), (1, false)];
    let hashes: Vec<u64> = std::thread::scope(|s| {
        let handles: Vec<_> = runs
            .iter()
            .map(|&(lanes, estimate)| {
                s.spawn(move || {
                    let mut world = World::new();
                    let mut results = Vec::new();
                    apply_commands(&mut world, &hopper_scene(), &mut results);
                    world.est.on = estimate;
                    for k in 0..HOPPER_STEPS {
                        step_copied(&mut world, lanes, k % 50 == 0);
                    }
                    state_hash(&world)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().expect("a copy run panicked")).collect()
    });
    for (&(lanes, est), &h) in runs.iter().zip(&hashes) {
        if est {
            continue; // the estimate is output only, but checked for bytes, not against the pin
        }
        assert_eq!(h, HOPPERS_HASH, "16 hoppers from copies on {lanes} lanes");
    }
}

/// Four rovers that join and separate, stepped through copies: the join-and-separate hash, with
/// every copied island checked byte for byte every 20th step.
#[test]
fn join_and_separate_solved_from_copies_gives_the_same_hash() {
    let (setup, go, back) = join_scene(&[0, 1, 2, 3], &JOIN_AT, &[1.0, -1.0, 1.0, -1.0]);
    let mut world = World::new();
    let mut results = Vec::new();
    apply_commands(&mut world, &setup, &mut results);
    for s in 0..JOIN_STEPS {
        let list = if s == JOIN_SETTLE { &go[..] } else if s == JOIN_BACK { &back[..] } else { &[][..] };
        apply_commands(&mut world, list, &mut results);
        step_copied(&mut world, 3, s % 20 == 0);
    }
    assert_eq!(state_hash(&world), JOIN_HASH);
}

/// The committed collision recordings replayed through copies on 2 and 4 lanes: their final
/// hashes, every copied island checked byte for byte every 10th step.
#[test]
fn collision_recordings_solved_from_copies_give_their_hashes() {
    for (name, bytes) in [
        ("collide-hopper", &include_bytes!("../../test/fixtures/collide-hopper.rcrd")[..]),
        ("collide-head-on", &include_bytes!("../../test/fixtures/collide-head-on.rcrd")[..]),
    ] {
        let rec = read_recording(bytes);
        for lanes in [2, 4] {
            let mut world = World::new();
            let mut results = Vec::new();
            apply_commands(&mut world, &rec.lists[0], &mut results);
            let mut checkpoints = Vec::new();
            for (k, list) in rec.lists.iter().enumerate().skip(1) {
                apply_commands(&mut world, list, &mut results);
                step_copied(&mut world, lanes, k % 10 == 0);
                if k % rec.interval == 0 {
                    checkpoints.push(state_hash(&world));
                }
            }
            assert_eq!(checkpoints, rec.checkpoints, "{name}: checkpoints differ on {lanes} lanes");
            assert_eq!(state_hash(&world), rec.hash, "{name}: final hash differs on {lanes} lanes");
        }
    }
}

/// A damaged packet is refused, never half read.
#[test]
fn a_damaged_packet_is_refused() {
    use beam_core::wire::{pack_task, run_task, Out};
    let mut world = World::new();
    let mut results = Vec::new();
    apply_commands(&mut world, &hopper_scene(), &mut results);
    let b = beam_core::sim::begin_step(&mut world, beam_core::task::Substeps::Fixed(4));
    let mut task = Out::default();
    pack_task(&b.islands[0], world.max_speed, b.substeps, &mut task);
    let mut reply = Out::default();
    assert!(run_task(&task.bytes, &mut reply).is_ok());
    assert!(run_task(&task.bytes[..task.bytes.len() - 1], &mut reply).is_err(), "short");
    let mut long = task.bytes.clone();
    long.push(0);
    assert!(run_task(&long, &mut reply).is_err(), "trailing");
    let mut bad = task.bytes.clone();
    bad[0] ^= 1;
    assert!(run_task(&bad, &mut reply).is_err(), "magic");
}

/// Phase 20.1: the planet travels in the island settings. Six lone nodes falling toward a 100 m
/// planet, a dumbbell, and a rigid cube (its riders' gravity summed per step, brief D3), stepped
/// through copies on 2 lanes with every copied island checked byte for byte: the hash of the same
/// scene stepped in place, and different from the flat run.
#[test]
fn a_planet_scene_solved_from_copies_gives_the_same_hash() {
    use beam_core::command::{CMD_ADD_BEAM, CMD_ADD_NODE, CMD_ADD_SEGMENT, CMD_MAKE_RIGID, CMD_SET_NODE_SEGMENT, CMD_SET_PLANET};
    let rec = |kind, a, b, f| Command { kind, a, b, reserved: 0, f };
    let scene = |planet: bool| {
        let mut cmds = Vec::new();
        if planet {
            cmds.push(rec(CMD_SET_PLANET, 0, 0, [0.0, -100.0, 0.0, 100.0, 9.81, 0.0]));
        }
        for k in 0..6u32 {
            let x = 30.0 * k as f64 - 75.0;
            cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, 20.0 + 5.0 * k as f64, 0.0, 1.0, 0.1, 0.0]));
        }
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [-1.0, 10.0, 5.0, 0.5, 0.1, 0.0]));
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [1.0, 10.5, 5.0, 0.5, 0.1, 0.0]));
        cmds.push(rec(CMD_ADD_BEAM, 6, 7, [4.25_f64.sqrt(), 1e-6, 5.0, 5.0, 10.0, 0.0]));
        for k in 0..8u32 {
            let x = if k & 1 != 0 { 20.5 } else { 19.5 };
            let y = if k & 2 != 0 { 30.5 } else { 29.5 };
            let z = if k & 4 != 0 { 0.5 } else { -0.5 };
            cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, y, z, 0.1, 0.1, 0.0]));
        }
        for i in 0..8u32 {
            for bit in [1u32, 2, 4] {
                if i & bit == 0 {
                    cmds.push(rec(CMD_ADD_BEAM, 8 + i, 8 + (i | bit), [1.0, 1e-5, 20.0, 5.0, 10.0, 0.0]));
                }
            }
        }
        cmds.push(rec(CMD_ADD_SEGMENT, u32::MAX, 0, [0.0; 6]));
        for n in 8..16u32 {
            cmds.push(rec(CMD_SET_NODE_SEGMENT, n, 0, [0.0; 6]));
        }
        cmds.push(rec(CMD_MAKE_RIGID, 0, u32::MAX, [0.0; 6]));
        cmds
    };
    let run = |planet: bool, copied: bool| {
        let mut world = World::new();
        let mut results = Vec::new();
        apply_commands(&mut world, &scene(planet), &mut results);
        assert!(!results.contains(&u32::MAX), "a record was rejected: {results:?}");
        assert_eq!(world.body_count(), 1, "the cube is a rigid body");
        for _ in 0..300 {
            if copied {
                step_copied(&mut world, 2, true);
            } else {
                step(&mut world);
            }
        }
        state_hash(&world)
    };
    let in_place = run(true, false);
    assert_eq!(run(true, true), in_place, "solved from copies on a planet");
    assert_ne!(run(false, false), in_place, "the planet changes the run");
}
