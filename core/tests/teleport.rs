//! Plan 015, phase 15.7: the teleport command (`CMD_SET_MOVE`, `CMD_MOVE_VESSEL`, ABI 32).
//!
//! The refusals change nothing; a pure shift is exact for nodes and bodies; a turned move keeps
//! every distance; the velocity modes; the staging ends with its step. K9: the teleport recording
//! (made by `test/teleport.test.ts` in WebAssembly) replays to its hash on 1, 2 and 8 threads in
//! any task order. And the game's rebase recipe on terrain with a deform grid: the ground re-sent
//! at the destination in the same batch as one staged shift and the move (mode 2, keep), the
//! frame velocity added with `CMD_ADD_FORCE`.

use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::task::TaskOrder;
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

fn set_move(shift: [Real; 3], rot: [Real; 3]) -> Command {
    cmd(CMD_SET_MOVE, 0, 0, &[shift[0], shift[1], shift[2], rot[0], rot[1], rot[2]])
}

fn move_vessel(node: u32, pivot: [Real; 3], mode: u32) -> Command {
    cmd(CMD_MOVE_VESSEL, node, mode, &pivot)
}

/// The rigid hard-landing hopper (bodies, sleep off) with its air, from the committed recording.
fn hopper() -> Vec<Command> {
    let rec = read_recording(include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
    rec.lists[0].iter().filter(|c| !matches!(c.kind, 7 | 8 | 17)).cloned().collect()
}

/// Flat ground, 65 × 65 heights at 0.5 m from `corner`, all of it soft snow (bearing 5 kPa, so the
/// hopper dents it), the deform grid at `corner`.
fn sand_ground(corner: [Real; 2]) -> Vec<Command> {
    let mut out = vec![cmd(CMD_SET_TERRAIN, 65, 65, &[corner[0], corner[1], 0.5, 0.8])];
    out.push(cmd(CMD_SET_SURFACE, 1, 0, &[5.0e5, 1.0e4, 0.15, 5e3, 1.0]));
    // Every cell material 1: base-8 digits, 16 to a number, 96 cells to a record.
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
    let mut setup = sand_ground(CORNER);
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

// ---- the commands --------------------------------------------------------------------------------

#[test]
fn refusals_return_zero_and_change_nothing() {
    let mut w = hopper_world();
    for _ in 0..5 {
        step(&mut w);
    }
    let h0 = state_hash(&w);
    let r = apply(
        &mut w,
        &[
            move_vessel(0, [0.0; 3], MOVE_KEEP_MODE), // nothing staged
            set_move([Real::NAN, 0.0, 0.0], [0.0; 3]),
            set_move([0.0; 3], [0.0, Real::INFINITY, 0.0]),
            set_move([0.0; 3], [0.0, 3.2, 0.0]), // not below pi
        ],
    );
    assert_eq!(r, vec![0, 0, 0, 0]);
    assert_eq!(state_hash(&w), h0, "only refusals: the hash is as before");
    let n = w.node_count();
    let r = apply(
        &mut w,
        &[
            set_move([1.0, 2.0, 3.0], [0.0; 3]),
            move_vessel(n, [0.0; 3], MOVE_KEEP_MODE),
            move_vessel(0, [0.0; 3], 3),
            move_vessel(0, [0.0, Real::NAN, 0.0], MOVE_KEEP_MODE),
            move_vessel(0, [0.0; 3], MOVE_KEEP_MODE),
            move_vessel(1, [0.0; 3], MOVE_KEEP_MODE), // the same vessel again
        ],
    );
    assert_eq!(r, vec![1, 0, 0, 0, 1, 0]);
    assert!(w.teleport.staged.is_some());
    step(&mut w);
    assert!(w.teleport.staged.is_none() && w.teleport.moved.is_empty(), "the staging ends with its step");
    assert_eq!(apply(&mut w, &[move_vessel(0, [0.0; 3], MOVE_KEEP_MODE)]), vec![0]);
}

const MOVE_KEEP_MODE: u32 = 2;

#[test]
fn a_pure_shift_is_exact() {
    let mut w = hopper_world();
    for _ in 0..30 {
        step(&mut w);
    }
    let (pos, vel) = (w.pos.clone(), w.vel.clone());
    let (centre, bvel, rot) = (w.body_centre.clone(), w.body_vel.clone(), w.body_rot.clone());
    let s = [1.0e6, -3.5, -1.0e6];
    assert_eq!(apply(&mut w, &[set_move(s, [0.0; 3]), move_vessel(0, [7.0, 7.0, 7.0], 0)]), vec![1, 1]);
    let sv = Vec3::new(s[0], s[1], s[2]);
    for i in live(&w) {
        assert_eq!(w.pos[i], pos[i] + sv, "node {i}");
        assert_eq!(w.vel[i], vel[i], "node {i} velocity");
    }
    assert!(!centre.is_empty(), "the hopper has bodies");
    for b in 0..centre.len() {
        if w.body_alive(b as u32) {
            assert_eq!(w.body_centre[b], centre[b] + sv);
            assert_eq!(w.body_vel[b], bvel[b]);
            assert_eq!(w.body_rot[b], rot[b], "no rotation: the frame is untouched");
        }
    }
}

#[test]
fn a_turned_move_keeps_every_distance_and_the_modes_set_velocity() {
    let run = |mode: u32| -> (World, Vec<Vec3>, Vec<Vec3>) {
        let mut w = hopper_world();
        for _ in 0..30 {
            step(&mut w);
        }
        let (pos, vel) = (w.pos.clone(), w.vel.clone());
        let rot = [0.0, core::f64::consts::FRAC_PI_2 as Real, 0.0];
        assert_eq!(apply(&mut w, &[set_move([10.0, 0.0, -7.0], rot), move_vessel(0, [0.0, 3.0, 0.0], mode)]), vec![1, 1]);
        (w, pos, vel)
    };
    let (w, pos, vel) = run(0);
    let n = live(&w);
    let mut worst: Real = 0.0;
    for &i in &n {
        for &j in &n {
            let (d0, d1) = ((pos[i] - pos[j]).length(), (w.pos[i] - w.pos[j]).length());
            worst = worst.max((d1 - d0).abs());
        }
        // 90 degrees about y about (0, 3, 0), then (10, 0, -7): (x, y, z) -> (z + 10, y, -x - 7).
        let want = Vec3::new(pos[i].z + 10.0, pos[i].y, -pos[i].x - 7.0);
        assert!((w.pos[i] - want).length() < 1e-12, "node {i}");
        let turned = Vec3::new(vel[i].z, vel[i].y, -vel[i].x);
        assert!((w.vel[i] - turned).length() < 1e-12, "node {i} velocity turned");
    }
    assert!(worst < 1e-12, "a distance changed by {worst}");
    let (w, _, _) = run(1);
    assert!(n.iter().all(|&i| w.vel[i] == Vec3::ZERO), "mode 1 stops the craft");
    let (w, _, vel) = run(2);
    assert!(n.iter().all(|&i| w.vel[i] == vel[i]), "mode 2 keeps world velocities");
}

// ---- K9 ------------------------------------------------------------------------------------------

/// The leg hopper moved nearby at step 200 of 450 (a shift: its ground is mixed), recorded in
/// WebAssembly by
/// `test/teleport.test.ts`.
const TELEPORT_LEGS: &[u8] = include_bytes!("../../test/fixtures/teleport-legs.rcrd");

#[test]
fn the_teleport_recording_replays_on_every_thread_count_and_order() {
    let rec = read_recording(TELEPORT_LEGS);
    assert_eq!(rec.abi, ABI_VERSION);
    assert!(rec.lists.iter().flatten().any(|c| c.kind == CMD_MOVE_VESSEL), "the recording moves a craft");
    let configs = [
        (1, TaskOrder::Forward),
        (2, TaskOrder::Forward),
        (8, TaskOrder::Forward),
        (1, TaskOrder::Reversed),
        (1, TaskOrder::Permuted(0x5eed_0801)),
        (8, TaskOrder::Permuted(0x5eed_0802)),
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
            step(&mut w);
            if k % rec.interval == 0 {
                cps.push(state_hash(&w));
            }
        }
        assert_eq!(cps, rec.checkpoints, "checkpoints on {threads} threads, {order:?}");
        assert_eq!(state_hash(&w), rec.hash, "final hash on {threads} threads, {order:?}");
    }
}

/// Re-recorded at ABI 35 (phase 16.3: the assembler sends part tags and self-collision on).
/// The fixtures carry the current ABI (their header is patched on each bump).
use beam_core::ffi::ABI_VERSION;

// ---- the rebase recipe ---------------------------------------------------------------------------

/// The game's rebase: the whole ground re-sent at `corner + shift`, one staged shift, one move per
/// craft (mode 2, keep), all in one batch before the step.
fn rebase(w: &mut World, shift: [Real; 3]) -> Vec<u32> {
    let mut b = sand_ground([CORNER[0] + shift[0], CORNER[1] + shift[2]]);
    b.push(set_move(shift, [0.0; 3]));
    b.push(move_vessel(0, [0.0; 3], MOVE_KEEP_MODE));
    apply(w, &b)
}

/// A whole number of grid cells, so the ground lies on the same lattice relative to the craft.
const REBASE: [Real; 3] = [-40.0, 0.0, 30.0];

#[test]
fn a_rebase_in_flight_tells_the_same_story() {
    let mut home = hopper_world();
    let mut there = hopper_world();
    for _ in 0..5 {
        step(&mut home);
        step(&mut there);
    }
    let r = rebase(&mut there, REBASE);
    assert!(r.iter().all(|&x| x == 1), "every command of the rebase is accepted: {r:?}");
    let s = Vec3::new(REBASE[0], REBASE[1], REBASE[2]);
    let mut worst: Real = 0.0;
    for k in 0..600 {
        step(&mut home);
        step(&mut there);
        for i in live(&home) {
            worst = worst.max((there.pos[i] - s - home.pos[i]).length());
        }
        if k == 599 {
            let (a, b) = (grid(&home), grid(&there));
            assert!(a.iter().any(|&h| h < 0.0), "the landing dents the sand");
            let dent: Real = a.iter().zip(&b).map(|(x, y)| (x - y).abs()).fold(0.0, Real::max);
            println!("rebase in flight: worst node {worst:e} m, worst grid {dent:e} m");
            assert!(dent < 1e-6, "the dents differ by {dent}");
        }
    }
    assert!(worst < 1e-6, "the rebased landing differs by {worst} m");
}

#[test]
fn a_rebase_after_landing_loses_the_dents() {
    // The finding for phase 15.9 (answered by CMD_SHIFT_GROUND, core/tests/ground_shift.rs):
    // re-sending the ground resets the deform grid, so a rebase while
    // a craft rests in its dents loses them (no command writes grid heights or moves the ground
    // origin; CMD_MOVE_DEFORM_GRID keeps a dent at its world place, which is the opposite).
    let mut w = hopper_world();
    for _ in 0..600 {
        step(&mut w);
    }
    assert!(grid(&w).iter().any(|&h| h < -1e-3), "the hopper rests in dents");
    let r = rebase(&mut w, REBASE);
    assert!(r.iter().all(|&x| x == 1), "{r:?}");
    assert!(grid(&w).iter().all(|&h| h == 0.0), "the re-sent grid is flat: the dents are lost");
    let before = w.pos.clone();
    for _ in 0..120 {
        step(&mut w);
    }
    let lift = live(&w).iter().map(|&i| w.pos[i].y - before[i].y).fold(0.0 as Real, Real::max);
    println!("rebase after landing: the craft rose {lift:e} m out of its lost dents");
    assert!(lift.is_finite());
}

#[test]
fn the_frame_velocity_is_added_with_forces() {
    // The host adds a frame velocity dv with existing commands: F = m dv / dt on every node for the
    // step of the rebase. Bodies take their riders' forces, so the whole craft gains dv.
    // The hopper alone, in free fall (no ground to touch, so only the added force differs).
    let dv = Vec3::new(3.0, 0.0, -2.0);
    let alone = || {
        let mut w = World::new();
        assert!(apply(&mut w, &hopper()).iter().all(|&x| x != REJECTED));
        w
    };
    let mut home = alone();
    let mut there = alone();
    for _ in 0..5 {
        step(&mut home);
        step(&mut there);
    }
    let dt: Real = 1.0 / 60.0;
    let mut b = vec![set_move([0.0; 3], [0.0; 3]), move_vessel(0, [0.0; 3], MOVE_KEEP_MODE)];
    for i in live(&there) {
        let m = 1.0 / there.inv_mass[i];
        if m.is_finite() {
            b.push(cmd(CMD_ADD_FORCE, i as u32, 0, &[m * dv.x / dt, m * dv.y / dt, m * dv.z / dt]));
        }
    }
    let r = apply(&mut there, &b);
    assert!(r.iter().all(|&x| x == 1));
    step(&mut home);
    step(&mut there);
    let mut worst: Real = 0.0;
    let (mut p, mut m) = (Vec3::ZERO, 0.0);
    for i in live(&home) {
        worst = worst.max(((there.vel[i] - home.vel[i]) - dv).length());
        let mi = 1.0 / home.inv_mass[i];
        if mi.is_finite() {
            p = p + (there.vel[i] - home.vel[i]) * mi;
            m += mi;
        }
    }
    println!("frame velocity: momentum gain / mass {:?}", p * (1.0 / m));
    println!("frame velocity: worst node off by {worst:e} m/s");
    assert!(worst < 1e-6 * dv.length() + 1e-9, "the craft gained a different velocity: {worst}");
}

