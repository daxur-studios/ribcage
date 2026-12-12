//! Plan 025, phase 25.3a: orbital speeds. The movement clamp measures from each island's mean
//! velocity (`solver::clamp_frame`), so a craft can coast at kilometres per second while a part
//! flying off within it is still caught; the host sets the limit with `CMD_SET_MAX_SPEED`.
//!
//! Expected values come from the rule (Galilean invariance: a structure's shape does not depend on
//! how fast it moves as a whole), never from measured output.

#[path = "support/flat_truss.rs"]
#[allow(dead_code)]
mod flat_truss;

use beam_core::command::{apply_commands, Command, CMD_SET_MAX_SPEED, REJECTED};
use beam_core::event::{EVENT_BREAK, EVENT_YIELD};
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::world::{World, DEFAULT_MAX_SPEED};
use flat_truss::add_flat_truss;

const BAYS: u32 = 3;

/// A free three-bay truss (pins released), plucked at its tip so it rings, moving as a whole at
/// `drift` m/s.
fn free_truss(drift: Vec3) -> World {
    let mut w = World::new();
    add_flat_truss(&mut w, 0.0, 0.0, BAYS, 1e-6, 0.0);
    w.inv_mass[0] = 1.0;
    w.inv_mass[1] = 1.0;
    let n = w.node_count() as usize;
    for i in 0..n {
        w.vel[i] = drift;
    }
    w.vel[n - 1] = w.vel[n - 1] + Vec3::new(0.0, 0.0, 1.0);
    w
}

fn com(w: &World) -> Vec3 {
    let n = w.node_count() as usize;
    let mut s = Vec3::ZERO;
    for i in 0..n {
        s = s + w.pos[i];
    }
    s * (1.0 / n as Real)
}

/// Kinetic energy relative to the centre of mass, plus each beam's spring energy from its
/// stretch, in joules (the truss's own motion, whatever its drift).
fn internal_energy(w: &World) -> Real {
    let n = w.node_count() as usize;
    let mut v = Vec3::ZERO;
    for i in 0..n {
        v = v + w.vel[i];
    }
    v = v * (1.0 / n as Real);
    let mut e: Real = 0.0;
    for i in 0..n {
        let d = w.vel[i] - v;
        e += 0.5 * d.dot(d);
    }
    for k in 0..w.beam_a.len() {
        let (a, b) = (w.beam_a[k] as usize, w.beam_b[k] as usize);
        let x = (w.pos[a] - w.pos[b]).length() - w.rest[k];
        e += 0.5 * x * x / w.compliance[k];
    }
    e
}

/// Largest difference in any beam's length between two worlds of the same truss, in metres.
fn length_gap(a: &World, b: &World) -> Real {
    let mut worst: Real = 0.0;
    for k in 0..a.beam_a.len() {
        let (i, j) = (a.beam_a[k] as usize, a.beam_b[k] as usize);
        let la = (a.pos[i] - a.pos[j]).length();
        let lb = (b.pos[i] - b.pos[j]).length();
        worst = worst.max((la - lb).abs());
    }
    worst
}

/// R1: a ringing truss coasting at 6 km/s for three minutes behaves as the same truss at rest.
/// Nothing is clamped, nothing yields or breaks, no rest length moves, and every beam's length
/// stays within 0.1 mm of the resting run's (the coasting run's coordinates reach 1080 km, where
/// one rounding step is 2.3e-10 m). Its internal energy, averaged over each 10 s, never rises
/// from one window to the next (the solver only loses energy), and stays within 2% of the
/// resting run's: rounding alone parts two runs of this undamped, spinning truss by about 1%
/// (measured 2026-12-11: 1.1% at 6 km/s, 0.8% at 1 m/s), so the bound is on gain, not on bits.
#[test]
fn a_truss_coasting_at_6_km_s_keeps_its_shape_for_three_minutes() {
    let drift = Vec3::new(6000.0, 0.0, 0.0);
    let mut fast = free_truss(drift);
    let mut still = free_truss(Vec3::ZERO);
    let rest0: Vec<u64> = fast.rest.iter().map(|r| r.to_bits()).collect();
    let (mut gap, mut energy_gap): (Real, Real) = (0.0, 0.0);
    let (mut sum_fast, mut sum_still): (Real, Real) = (0.0, 0.0);
    let mut last = Real::INFINITY;
    for s in 0..3 * 60 * 60 {
        step(&mut fast);
        step(&mut still);
        assert_eq!(fast.clamped_nodes, 0, "step {s}: a node was clamped");
        for e in fast.events.iter() {
            assert!(e.kind != EVENT_YIELD && e.kind != EVENT_BREAK, "step {s}: event {}", e.kind);
        }
        gap = gap.max(length_gap(&fast, &still));
        sum_fast += internal_energy(&fast);
        sum_still += internal_energy(&still);
        if s % 600 == 599 {
            assert!(sum_fast <= last, "window {}: internal energy rose, {sum_fast} after {last}", s / 600);
            last = sum_fast;
            energy_gap = energy_gap.max((sum_fast - sum_still).abs() / sum_still);
            (sum_fast, sum_still) = (0.0, 0.0);
        }
    }
    let rest1: Vec<u64> = fast.rest.iter().map(|r| r.to_bits()).collect();
    assert_eq!(rest0, rest1, "no beam's rest length moved");
    println!("coasting 6 km/s, 180 s: beam length gap {gap:.3e} m, internal energy gap {energy_gap:.3e}, travelled {:.0} m", com(&fast).x);
    assert!(gap <= 1e-4, "a beam's length differs by {gap} m");
    assert!(energy_gap <= 0.02, "internal energy differs by {energy_gap} relative");
    // The coast itself: the truss went 6000 m/s times 180 s along x, within rounding.
    assert!((com(&fast).x - 6000.0 * 180.0).abs() < 1.0, "centre at {}", com(&fast).x);
}

/// R2: within a coasting craft the clamp still works. One node of a truss moving at 6 km/s is
/// thrown at 5 km/s more; it ends the step no faster than the limit relative to the truss.
#[test]
fn a_node_flung_within_a_coasting_truss_is_clamped_relative_to_it() {
    let drift = Vec3::new(6000.0, 0.0, 0.0);
    let mut w = free_truss(drift);
    let n = w.node_count() as usize;
    w.vel[n - 1] = drift + Vec3::new(0.0, 5000.0, 0.0);
    step(&mut w);
    assert!(w.clamped_nodes >= 1, "the flung node was clamped");
    let mut mean = Vec3::ZERO;
    for i in 0..n {
        mean = mean + w.vel[i];
    }
    mean = mean * (1.0 / n as Real);
    // The frame was taken at the step's start: drift plus the flung node's share.
    let frame = drift + Vec3::new(0.0, 5000.0 / n as Real, 0.0);
    for i in 0..n {
        let rel = (w.vel[i] - frame).length();
        assert!(rel <= DEFAULT_MAX_SPEED * (1.0 + 1e-9), "node {i}: {rel} m/s relative");
    }
    assert!(mean.x > 5999.0, "the truss keeps its drift: {mean:?}");
}

/// R3: `CMD_SET_MAX_SPEED` sets the limit; zero, negative and non-finite are rejected.
#[test]
fn the_host_sets_the_limit() {
    let mut w = World::new();
    let cmd = |v: Real| Command { kind: CMD_SET_MAX_SPEED, a: 0, b: 0, reserved: 0, f: [v, 0.0, 0.0, 0.0, 0.0, 0.0] };
    let mut made = Vec::new();
    assert_eq!(apply_commands(&mut w, &[cmd(2500.0)], &mut made), 0);
    assert_eq!(made, vec![1]);
    assert_eq!(w.max_speed, 2500.0);
    for bad in [0.0, -1.0, Real::NAN, Real::INFINITY] {
        assert_eq!(apply_commands(&mut w, &[cmd(bad)], &mut made), 1, "{bad}");
        assert_eq!(made, vec![REJECTED]);
        assert_eq!(w.max_speed, 2500.0);
    }
}
