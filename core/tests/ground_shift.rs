//! Plan 015, phase 15.9: the ground shift (`CMD_SHIFT_GROUND`, ABI 33), the rebase after landing.
//!
//! The refusals change nothing; a shift moves both corners exactly and keeps every stored height
//! bit for bit; and the game's rebase after a landing: the rigid hopper dents soft snow, then one
//! batch shifts the ground, stages the same shift and moves every vessel (mode 2, keep). Run on, it
//! tells the same story as the run with no rebase: nodes and grid within 1e-6 m. The recording of
//! that rebase (made in WebAssembly by `test/ground-shift.test.ts`) replays to its hash on 1, 2
//! and 8 threads in any task order.

use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::task::TaskOrder;
use beam_core::terrain::GRID_CELL;
use beam_core::world::World;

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

fn cmd(kind: u32, a: u32, b: u32, f: &[Real]) -> Command {
    let mut ff = [0.0; 6];
    ff[..f.len()].copy_from_slice(f);
    Command { kind, a, b, reserved: 0, f: ff }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

/// The rigid hard-landing hopper (bodies, sleep off) with its air, from the committed recording.
fn hopper() -> Vec<Command> {
    let rec = read_recording(include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
    rec.lists[0].iter().filter(|c| !matches!(c.kind, 7 | 8 | 17)).cloned().collect()
}

/// Flat ground, 65 × 65 heights at 0.5 m from `corner`, all of it soft snow (bearing 5 kPa, so the
/// hopper dents it), the deform grid at `corner` (as core/tests/teleport.rs).
fn snow_ground(corner: [Real; 2]) -> Vec<Command> {
    let mut out = vec![cmd(CMD_SET_TERRAIN, 65, 65, &[corner[0], corner[1], 0.5, 0.8])];
    out.push(cmd(CMD_SET_SURFACE, 1, 0, &[5.0e5, 1.0e4, 0.15, 5e3, 1.0]));
    let ones: Real = (0..16).map(|k| (8.0 as Real).powi(k)).sum();
    let mut start = 0u32;
    while start < 64 * 64 {
        let n = (64 * 64 - start).min(96);
        let mut f = [0.0; 6];
        for k in 0..(n as usize).div_ceil(16) {
            let digits = (n as usize - 16 * k).min(16);
            f[k] = if digits == 16 { ones } else { (0..digits as i32).map(|d| (8.0 as Real).powi(d)).sum() };
        }
        out.push(Command { kind: CMD_SURFACE_CELLS, a: start, b: n, reserved: 0, f });
        start += n;
    }
    out.push(cmd(CMD_SET_DEFORM_GRID, 0, 0, &[corner[0], corner[1]]));
    out
}

const CORNER: [Real; 2] = [-16.0, -16.0];

fn hopper_world() -> World {
    let mut w = World::new();
    let mut setup = snow_ground(CORNER);
    setup.extend(hopper());
    let r = apply(&mut w, &setup);
    assert!(r.iter().all(|&x| x != REJECTED), "the setup");
    w
}

fn grid(w: &World) -> Vec<Real> {
    w.terrain.as_ref().unwrap().grid.as_ref().unwrap().heights.clone()
}

fn live(w: &World) -> Vec<usize> {
    (0..w.node_count()).filter(|&i| w.node_alive(i)).map(|i| i as usize).collect()
}

fn shift_ground(s: [Real; 3]) -> Command {
    cmd(CMD_SHIFT_GROUND, 0, 0, &s)
}

/// The game's rebase as one batch: the ground shifted first, then one staged shift and one move
/// (mode 2, keep) per vessel, each by its lowest live node, in vessel order.
fn rebase_batch(w: &World, s: [Real; 3]) -> Vec<Command> {
    let mut b = vec![shift_ground(s), cmd(CMD_SET_MOVE, 0, 0, &s)];
    let mut seen: Vec<u32> = Vec::new();
    let mut firsts: Vec<(u32, u32)> = Vec::new();
    for i in live(w) {
        let v = w.node_vessel(i as u32);
        if !seen.contains(&v) {
            seen.push(v);
            firsts.push((v, i as u32));
        }
    }
    firsts.sort_unstable();
    for (_, node) in firsts {
        b.push(cmd(CMD_MOVE_VESSEL, node, MOVE_KEEP_MODE, &[0.0; 3]));
    }
    b
}

const MOVE_KEEP_MODE: u32 = 2;

// ---- the command --------------------------------------------------------------------------------

#[test]
fn refusals_change_nothing() {
    let mut bare = World::new();
    assert_eq!(apply(&mut bare, &[shift_ground([1.0, 0.0, 0.0])]), vec![REJECTED], "no terrain");
    let mut w = hopper_world();
    for _ in 0..30 {
        step(&mut w);
    }
    let before = (w.terrain.clone(), state_hash(&w));
    let bad = [
        [0.1, 0.0, 0.0],      // not a whole cell along x
        [0.0, 0.0, 0.3],      // nor along z
        [Real::NAN, 0.0, 0.0],
        [0.0, Real::INFINITY, 0.0],
        [2.0e9, 0.0, 0.0],    // too far
        [0.0, -1.0e9, 0.0],
    ];
    for s in bad {
        assert_eq!(apply(&mut w, &[shift_ground(s)]), vec![REJECTED], "{s:?}");
    }
    assert_eq!((w.terrain.clone(), state_hash(&w)), before, "a refused shift changes nothing");
}

#[test]
fn a_shift_moves_the_corners_exactly_and_keeps_every_height() {
    let mut w = hopper_world();
    for _ in 0..600 {
        step(&mut w);
    }
    let t0 = w.terrain.clone().unwrap();
    let g0 = t0.grid.clone().unwrap();
    assert!(g0.heights.iter().any(|&h| h < -1e-3), "the hopper rests in dents");
    // Horizontal: corners exact, every height kept bit for bit.
    assert_eq!(apply(&mut w, &[shift_ground([-40.0, 0.0, 30.25])]), vec![1]);
    let t1 = w.terrain.clone().unwrap();
    let g1 = t1.grid.clone().unwrap();
    assert_eq!((t1.x0, t1.z0), (t0.x0 - 40.0, t0.z0 + 30.25));
    assert_eq!((g1.x0, g1.z0), (g0.x0 - 40.0, g0.z0 + 30.25));
    let bits = |v: &[Real]| v.iter().map(|h| h.to_bits()).collect::<Vec<_>>();
    assert_eq!(bits(&t1.heights), bits(&t0.heights));
    assert_eq!(bits(&g1.heights), bits(&g0.heights));
    assert_eq!((g1.x0 - t1.x0, g1.z0 - t1.z0), (g0.x0 - t0.x0, g0.z0 - t0.z0), "the grid stays on its lattice");
    assert_eq!(t1.cell_material, t0.cell_material);
    // A dent reads at its new place: the height under a grid vertex moved with the ground.
    let (i, _) = g0.heights.iter().enumerate().fold((0, 0.0), |m, (k, &h)| if h < m.1 { (k, h) } else { m });
    let (gi, gj) = ((i % 128) as Real, (i / 128) as Real);
    let at = |g: &beam_core::terrain::DeformGrid| (g.x0 + gi * GRID_CELL, g.z0 + gj * GRID_CELL);
    let (x0, z0) = at(&g0);
    let (x1, z1) = at(&g1);
    assert_eq!(t1.height_at(x1, z1).to_bits(), t0.height_at(x0, z0).to_bits(), "the deepest dent moved with it");
    // Vertical: every height by dy, nothing else; and the way back restores whole-metre values.
    assert_eq!(apply(&mut w, &[shift_ground([0.0, 8.0, 0.0])]), vec![1]);
    let t2 = w.terrain.clone().unwrap();
    let g2 = t2.grid.clone().unwrap();
    assert_eq!((t2.x0, t2.z0, g2.x0, g2.z0), (t1.x0, t1.z0, g1.x0, g1.z0));
    assert!(t2.heights.iter().zip(&t1.heights).all(|(a, b)| *a == *b + 8.0));
    assert!(g2.heights.iter().zip(&g1.heights).all(|(a, b)| *a == *b + 8.0));
}

// ---- the rebase after landing --------------------------------------------------------------------

/// Whole grid cells along x and z, no vertical part (air density depends on height; logged).
const REBASE: [Real; 3] = [-40.0, 0.0, 30.0];
/// Landed and resting in its dents by then.
const LAND_STEPS: usize = 600;
const AFTER_STEPS: usize = 300;

#[test]
fn a_rebase_after_landing_keeps_the_dents_and_tells_the_same_story() {
    let mut home = hopper_world();
    let mut there = hopper_world();
    for _ in 0..LAND_STEPS {
        step(&mut home);
        step(&mut there);
    }
    assert!(grid(&home).iter().any(|&h| h < -1e-3), "the hopper rests in dents");
    let b = rebase_batch(&there, REBASE);
    let r = apply(&mut there, &b);
    assert!(r.iter().all(|&x| x == 1), "every command of the rebase is accepted: {r:?}");
    assert_eq!(grid(&there), grid(&home), "the dents are kept");
    let s = Vec3::new(REBASE[0], REBASE[1], REBASE[2]);
    let (mut worst, mut dent): (Real, Real) = (0.0, 0.0);
    for _ in 0..AFTER_STEPS {
        step(&mut home);
        step(&mut there);
        assert_eq!(live(&home), live(&there), "the same nodes live");
        for i in live(&home) {
            worst = worst.max((there.pos[i] - s - home.pos[i]).length());
        }
        let d = grid(&home).iter().zip(&grid(&there)).map(|(a, b)| (a - b).abs()).fold(0.0, Real::max);
        dent = dent.max(d);
    }
    let (th, tt) = (home.terrain.as_ref().unwrap(), there.terrain.as_ref().unwrap());
    assert_eq!((tt.x0, tt.z0), (th.x0 + s.x, th.z0 + s.z));
    println!("rebase after landing: worst node {worst:e} m, worst grid {dent:e} m over {AFTER_STEPS} steps");
    assert!(worst < 1e-6, "the rebased craft differs by {worst} m");
    assert!(dent < 1e-6, "the dents differ by {dent} m");
}

// ---- recorded, on every thread count ------------------------------------------------------------

/// The landed rebase recorded in WebAssembly by `test/ground-shift.test.ts`.
const REBASE_LANDED: &[u8] = include_bytes!("../../test/fixtures/rebase-landed.rcrd");

#[test]
fn the_rebase_recording_replays_on_every_thread_count_and_order() {
    let rec = read_recording(REBASE_LANDED);
    assert_eq!(rec.abi, ABI_VERSION);
    assert!(rec.lists.iter().flatten().any(|c| c.kind == CMD_SHIFT_GROUND), "the recording shifts the ground");
    let configs = [
        (1, TaskOrder::Forward),
        (2, TaskOrder::Forward),
        (8, TaskOrder::Forward),
        (1, TaskOrder::Reversed),
        (1, TaskOrder::Permuted(0x5eed_0901)),
        (8, TaskOrder::Permuted(0x5eed_0902)),
    ];
    for (threads, order) in configs {
        let mut w = World::new();
        w.threads = threads;
        w.task_order = order;
        let mut results = Vec::new();
        apply_commands(&mut w, &rec.lists[0], &mut results);
        let mut cps = Vec::new();
        for (k, list) in rec.lists.iter().enumerate().skip(1) {
            results.clear();
            apply_commands(&mut w, list, &mut results);
            assert!(results.iter().all(|&x| x != REJECTED && x != 0), "step {k}: {results:?}");
            step(&mut w);
            if k % rec.interval == 0 {
                cps.push(state_hash(&w));
            }
        }
        assert_eq!(cps, rec.checkpoints, "checkpoints on {threads} threads, {order:?}");
        assert_eq!(state_hash(&w), rec.hash, "final hash on {threads} threads, {order:?}");
    }
}

/// The fixtures carry the current ABI (their header is patched on each bump).
use beam_core::ffi::ABI_VERSION;
