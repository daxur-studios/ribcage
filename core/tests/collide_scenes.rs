//! Phase 8.10: two craft collide and damage each other.
//!
//! `scripts/collision-recordings.mjs` records three scenes of `src/collision-scenes.ts` in
//! WebAssembly and writes them to `test/fixtures/`:
//!
//! - `collide-hopper.rcrd`: the hopper dropped from 8 m onto the parked rover (benchmark B2);
//! - `collide-head-on.rcrd`: two rovers meeting head-on at 25 m/s each on rock, braked after;
//! - `collide-head-on-free.rcrd`: the pair at 25 and 15 m/s, 0.3 m off line, on rock of friction
//!   zero, for the momentum check.
//!
//! Replayed here, natively, on 1 and 8 threads, each must give the recording's checkpoint hashes and
//! final hash, with no node frozen or speed-clamped at any step, and beams yielded and broken by the
//! end. With friction zero on the rock and between the craft, nothing outside the pair pushes it
//! sideways, so no step after the launch changes its horizontal momentum by more than 1e-12 of
//! `sum m |v|` (see the momentum test for the angular momentum, kept only to the step).
//! Where the damage is on each craft, the hopper's legs, the stop distance, the plane's wing and the
//! raft's flooding are judged in WebAssembly (`test/collision-scenes.test.ts`).

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::{World, BEAM_BROKEN, BEAM_YIELDED, NODE_FROZEN};

const HOPPER: &[u8] = include_bytes!("../../test/fixtures/collide-hopper.rcrd");
const HEAD_ON: &[u8] = include_bytes!("../../test/fixtures/collide-head-on.rcrd");
const HEAD_ON_FREE: &[u8] = include_bytes!("../../test/fixtures/collide-head-on-free.rcrd");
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

/// Every live massive node's velocity (a rigid body's node from its body) and mass.
fn moving(w: &World) -> Vec<(Vec3, Vec3, Real)> {
    (0..w.node_count())
        .filter(|&i| w.node_alive(i) && w.inv_mass[i as usize] != 0.0)
        .map(|i| {
            let u = i as usize;
            let b = w.node_body[u];
            let vel = if b == beam_core::body::NO_BODY {
                w.vel[u]
            } else {
                let b = b as usize;
                w.body_vel[b] + w.body_omega[b].cross(w.pos[u] - w.body_centre[b])
            };
            (w.pos[u], vel, 1.0 / w.inv_mass[u])
        })
        .collect()
}

/// Horizontal momentum (x, z), angular momentum about the vertical axis through the origin, and
/// their scales: the sums of `m |v_h|` and `m |r_h| |v_h|` over the horizontal parts.
fn horizontal(w: &World) -> ([Real; 2], Real, Real, Real) {
    let (mut p, mut l, mut ps, mut ls) = ([0.0; 2], 0.0, 0.0, 0.0);
    for (r, v, m) in moving(w) {
        p[0] += m * v.x;
        p[1] += m * v.z;
        l += m * (r.z * v.x - r.x * v.z);
        let vh = (v.x * v.x + v.z * v.z).sqrt();
        ps += m * vh;
        ls += m * (r.x * r.x + r.z * r.z).sqrt() * vh;
    }
    (p, l, ps, ls)
}

/// What a replay saw.
struct Replay {
    yielded: usize,
    broken: usize,
    /// Largest one-step change of the horizontal momentum, over that step's `sum m |v_h|`.
    p_step: Real,
    /// Largest change of the horizontal momentum from step `from`, over that step's `sum m |v_h|`.
    p_total: Real,
    /// Largest change of the angular momentum about the vertical from step `from`, over the
    /// step's `sum m |r_h| |v_h|`.
    l_total: Real,
}

/// Replays `bytes` on `threads` threads with `rule` (to its hashes when `rule` is the default),
/// with no freeze or clamp at any step, and measures the momentum drift from step `from` on.
fn replay_with(name: &str, bytes: &[u8], threads: u32, from: usize, rule: SubstepRule, steps: usize) -> Replay {
    let rec = read_recording(bytes);
    let mut world = World::new();
    world.threads = threads;
    let mut results = Vec::new();
    apply_commands(&mut world, &rec.lists[0], &mut results);
    let mut checkpoints = Vec::new();
    let (mut first, mut prev) = (None, None);
    let mut out = Replay { yielded: 0, broken: 0, p_step: 0.0, p_total: 0.0, l_total: 0.0 };
    let gap = |a: [Real; 2], b: [Real; 2]| ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt();
    for (k, list) in rec.lists.iter().enumerate().skip(1).take(steps) {
        apply_commands(&mut world, list, &mut results);
        step_with_rule(&mut world, rule);
        assert_eq!(world.clamped_nodes, 0, "{name}: a node was speed-clamped at step {k} on {threads} threads");
        assert!(world.node_flags.iter().all(|f| f & NODE_FROZEN == 0), "{name}: a node froze at step {k} on {threads} threads");
        if k % rec.interval == 0 {
            checkpoints.push(state_hash(&world));
        }
        if k >= from {
            let (p, l, ps, ls) = horizontal(&world);
            let (p0, s0, l0) = *first.get_or_insert((p, ps, l));
            if let Some(q) = prev {
                out.p_step = out.p_step.max(gap(p, q) / ps);
            }
            out.p_total = out.p_total.max(gap(p, p0) / s0);
            out.l_total = out.l_total.max((l - l0).abs() / ls);
            prev = Some(p);
        }
    }
    if rule == SubstepRule::DEFAULT && steps >= rec.lists.len() - 1 {
        assert_eq!(checkpoints, rec.checkpoints, "{name}: checkpoints differ from the WebAssembly recording on {threads} threads");
        assert_eq!(state_hash(&world), rec.hash, "{name}: final hash differs from the WebAssembly recording on {threads} threads");
    }
    out.yielded = world.beam_flags.iter().filter(|f| **f & BEAM_YIELDED != 0).count();
    out.broken = world.beam_flags.iter().filter(|f| **f & BEAM_BROKEN != 0).count();
    println!("{name} on {threads} threads: {} yielded, {} broken, hash {:016x}", out.yielded, out.broken, state_hash(&world));
    out
}

fn replay(name: &str, bytes: &[u8], threads: u32) -> Replay {
    replay_with(name, bytes, threads, 2, SubstepRule::DEFAULT, usize::MAX)
}

#[test]
fn the_hopper_on_the_rover_replays_on_one_and_eight_threads() {
    for threads in [1, 8] {
        let r = replay("hopper on rover", HOPPER, threads);
        assert!(r.yielded > 0 && r.broken > 0, "the drop yields and breaks beams");
    }
}

#[test]
fn the_head_on_rovers_replay_on_one_and_eight_threads() {
    for threads in [1, 8] {
        let r = replay("head-on", HEAD_ON, threads);
        assert!(r.yielded > 0 && r.broken > 0, "the hit yields and breaks beams");
    }
}

/// From step 2 (step 1 carries the launch force) to the end, through the hit, the rebound and the
/// frames yielding, on both thread counts. Every step's forces are the pair's own, so no step
/// changes the horizontal momentum by more than 1e-12 of `sum m |v_h|`; the rounding of velocities
/// derived from positions 4 m from the origin adds up to 1.2e-12 of the launch momentum over the
/// 2 s, bounded at 1e-11.
///
/// The angular momentum about the vertical is kept only to the step: a push on a rigid wheel turns
/// it by a first-order rotation update and its spin is derived from the turn, so a hard hit at a
/// wheel's rim (the first touch here, 60 rad/s) loses 6e-3 of `sum m |r_h| |v_h|`. A missing reaction
/// would lose the same whatever the substep; this falls with it (four times the substeps, about a
/// fifth of the loss), so it is truncation, bounded at 1e-2 here, and checked to fall.
#[test]
fn on_frictionless_rock_the_head_on_pair_keeps_momentum() {
    for threads in [1, 8] {
        let r = replay("head-on, friction zero", HEAD_ON_FREE, threads);
        println!("  horizontal P: worst step {:e}, worst total {:e}; L about the vertical {:e}", r.p_step, r.p_total, r.l_total);
        assert!(r.yielded > 0, "the frames yield");
        assert!(r.p_step <= 1e-12, "a step changed the horizontal momentum by {:e} of sum m|v|", r.p_step);
        assert!(r.p_total <= 1e-11, "the horizontal momentum drifted by {:e} of the launch momentum", r.p_total);
        assert!(r.l_total <= 1e-2, "the angular momentum about the vertical drifted by {:e} of sum m|r||v|", r.l_total);
    }
    let coarse = replay_with("head-on, friction zero, 30 steps", HEAD_ON_FREE, 1, 2, SubstepRule::DEFAULT, 30);
    let fine = replay_with("head-on, friction zero, 30 steps, quarter substep", HEAD_ON_FREE, 1, 2, SubstepRule { c: SubstepRule::DEFAULT.c / 4.0, max: 4 * SubstepRule::DEFAULT.max }, 30);
    println!("  L about the vertical over the hit: {:e} at the default substep, {:e} at a quarter", coarse.l_total, fine.l_total);
    assert!(fine.l_total < coarse.l_total / 3.0, "the angular momentum loss falls with the substep");
}

/// FNV-1a over the craft pair read of every step of the hopper-on-rover recording (phase 8.12a).
/// `test/collision-scenes.test.ts` holds the same number for the WebAssembly read.
/// Moved in 15.13 with `collide-hopper.rcrd` (the per-end ground drain under the crushed rover).
pub const HOPPER_PAIRS_DIGEST: u64 = 0x9605_0b7a_a79a_52e0;

/// Phase 8.12a: `rc_craft_pairs`, after every step of the hopper landing on the rover replayed
/// through the boundary, is `World::craft_pairs()` in the same order and to the bit, and reading it
/// changes nothing (the recording's hashes still come out).
#[test]
fn the_craft_pair_read_is_the_search_to_the_bit() {
    use beam_core::ffi::*;
    let rec = read_recording(HOPPER);
    let mut digest: u64 = 0xcbf2_9ce4_8422_2325;
    let (mut most, mut checkpoints) = (0usize, Vec::new());
    unsafe {
        let h = rc_host_new();
        for (k, list) in rec.lists.iter().enumerate() {
            let at = rc_commands_reserve(h, list.len() as u32);
            std::ptr::copy_nonoverlapping(list.as_ptr(), at, list.len());
            rc_apply_commands(h);
            if k == 0 {
                continue;
            }
            rc_step(h);
            let n = rc_craft_pair_count(h) as usize;
            let read = std::slice::from_raw_parts(rc_craft_pairs(h), n * CRAFT_PAIR_REALS);
            let pairs = (*h).world().craft_pairs();
            assert_eq!(pairs.len(), n, "step {k}: pair count");
            for (p, r) in pairs.iter().zip(read.chunks(CRAFT_PAIR_REALS)) {
                let want = [p.kind as Real, p.a as Real, p.b as Real, p.gap, p.pa.x, p.pa.y, p.pa.z, p.pb.x, p.pb.y, p.pb.z];
                assert_eq!(want.map(Real::to_bits), <[Real; CRAFT_PAIR_REALS]>::try_from(r).unwrap().map(Real::to_bits), "step {k}: pair");
            }
            for x in std::iter::once(n as u64).chain(read.iter().map(|x| x.to_bits())) {
                for byte in x.to_le_bytes() {
                    digest = (digest ^ byte as u64).wrapping_mul(0x0000_0100_0000_01b3);
                }
            }
            most = most.max(n);
            if k % rec.interval == 0 {
                checkpoints.push(rc_state_hash(h));
            }
        }
        assert_eq!(checkpoints, rec.checkpoints, "reading the pairs moved a checkpoint");
        assert_eq!(rc_state_hash(h), rec.hash, "reading the pairs moved the final hash");
        rc_host_free(h);
    }
    assert!(most > 0, "the hopper never touched the rover");
    println!("hopper pairs: at most {most} in a step, digest {digest:#018x}");
    assert_eq!(digest, HOPPER_PAIRS_DIGEST, "the pair read's digest changed");
}
