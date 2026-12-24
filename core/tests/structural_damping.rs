//! Plan 013, phase 13.4: structural damping in the core (`CMD_SET_STRUCT_DAMP`). Each
//! beam-connected piece's motion about its own rigid motion is damped once per step; the rigid
//! motion itself, momentum and spin, is left alone (E4), every flex mode decays at `α / 2`
//! whatever its frequency, a piece tied to a pinned node damps toward rest, craft joined only by
//! contact or by a joint are separate pieces, and a zero rate changes no bit of any scene.
//!
//! What one damping pass does is measured on twins: two copies of a scene stepped bit-identically,
//! then one more step each with the second's rates zeroed first. The pass runs after the last
//! substep, so the twins differ by that pass alone, free of the slow divergence two long runs of a
//! flexing scene always show.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::{
    Command, CMD_ADD_BEAM, CMD_ADD_FORCE, CMD_ADD_NODE, CMD_ADD_SEGMENT, CMD_MAKE_RIGID, CMD_SET_CONTACT,
    CMD_SET_JOINT_TARGET, CMD_SET_NODE_SEGMENT, CMD_SET_STRUCT_DAMP,
};
use beam_core::maths::Sym3;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use beam_core::STEP_SECONDS;
use parts::*;

const NONE: u32 = u32::MAX;

/// A box truss along +x: `bays` bays of `bay` metres, a square section of `side` metres, four
/// nodes a station, every face and every station braced. Node `base + 4k + c` is corner `c` of
/// station `k`. The first station is pinned when `pin` is set. `test/structural-damping.test.ts`
/// builds the same truss through the host.
#[allow(clippy::too_many_arguments)]
fn truss(out: &mut Vec<Command>, base: u32, at: Vec3, bays: u32, bay: Real, side: Real, inv_mass: Real, compliance: Real, pin: bool) -> Vec<u32> {
    let corner = |k: u32, c: u32| at + Vec3::new(k as Real * bay, (c & 1) as Real * side, (c >> 1) as Real * side);
    let mut nodes = Vec::new();
    for k in 0..=bays {
        for c in 0..4 {
            let p = corner(k, c);
            let im = if pin && k == 0 { 0.0 } else { inv_mass };
            out.push(cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, im, 0.05]));
            nodes.push(base + 4 * k + c);
        }
    }
    let id = |k: u32, c: u32| base + 4 * k + c;
    let beam = |out: &mut Vec<Command>, (ka, ca): (u32, u32), (kb, cb): (u32, u32)| {
        let rest = (corner(ka, ca) - corner(kb, cb)).length();
        out.push(cmd(CMD_ADD_BEAM, id(ka, ca), id(kb, cb), &[rest, compliance, 0.0, 1.0, 2.0]));
    };
    const RING: [(u32, u32); 4] = [(0, 1), (1, 3), (3, 2), (2, 0)];
    for k in 0..=bays {
        for (a, b) in RING {
            beam(out, (k, a), (k, b));
        }
        beam(out, (k, 0), (k, 3));
        if k < bays {
            for c in 0..4 {
                beam(out, (k, c), (k + 1, c));
            }
            for (a, b) in RING {
                beam(out, (k, a), (k + 1, b));
            }
        }
    }
    nodes
}

fn damp(first: u32, count: u32, rate: Real) -> Command {
    cmd(CMD_SET_STRUCT_DAMP, first, count, &[rate])
}

fn run(w: &mut World) {
    step_with_rule(w, SubstepRule::DEFAULT);
}

type Drive<'a> = &'a dyn Fn(&mut World, usize);

/// Twins of the scene `make` builds, driven by `drive` before each step: both stepped `k` steps
/// (and checked bit-identical), then step `k` once more each, the second with every rate zeroed.
fn twin(make: &dyn Fn() -> World, drive: Drive, k: usize) -> (World, World) {
    let (mut on, mut off) = (make(), make());
    for s in 0..k {
        for w in [&mut on, &mut off] {
            drive(w, s);
            run(w);
        }
    }
    assert_eq!(state_hash(&on), state_hash(&off), "the twins are not identical before step {k}");
    let n = off.node_count();
    apply(&mut off, &[damp(0, n, 0.0)]);
    for w in [&mut on, &mut off] {
        drive(w, k);
        run(w);
    }
    (on, off)
}

/// Linear momentum, the centre, and the angular momentum about the centre of `nodes` (riders
/// count with their own mass and velocity, which the body's mass and inertia are made of).
fn momenta(w: &World, nodes: &[u32]) -> (Vec3, Vec3, Vec3) {
    let (x, v, m) = com(w, nodes);
    let mut l = Vec3::ZERO;
    for &i in nodes {
        let u = i as usize;
        l = l + (w.pos[u] - x).cross(w.vel[u] - v) * (1.0 / w.inv_mass[u]);
    }
    (v * m, x, l)
}

/// The angular velocity of `nodes`' rigid motion, `I⁻¹ L` about their centre.
fn spin_of(w: &World, nodes: &[u32]) -> Vec3 {
    let (_, x, l) = momenta(w, nodes);
    let mut i = Sym3::ZERO;
    for &n in nodes {
        i = i.add(Sym3::point(1.0 / w.inv_mass[n as usize], w.pos[n as usize] - x));
    }
    i.inverse().unwrap().mul_vec(l)
}

fn rel(a: Vec3, b: Vec3) -> Real {
    (a - b).length() / b.length().max(1e-300)
}

/// A free truss high in the air with a rigid end (its last station rides a body).
fn rigid_ended_truss(rate: Real) -> World {
    let mut c = Vec::new();
    let nodes = truss(&mut c, 0, Vec3::new(0.0, 20.0, 0.0), 6, 1.0, 1.0, 0.1, 1e-6, false);
    c.push(cmd(CMD_ADD_SEGMENT, NONE, 0, &[0.0, 0.0]));
    c.push(cmd(CMD_ADD_SEGMENT, 0, 0, &[0.0, 0.0]));
    for (k, &i) in nodes.iter().enumerate() {
        c.push(cmd(CMD_SET_NODE_SEGMENT, i, if k >= nodes.len() - 4 { 1 } else { 0 }, &[]));
    }
    c.push(cmd(CMD_MAKE_RIGID, 1, NONE, &[]));
    if rate != 0.0 {
        c.push(damp(0, nodes.len() as u32, rate));
    }
    world_of(&c)
}

/// Off-centre knocks over the first 3 steps that translate the truss, spin it about two axes and
/// bend it.
fn knock(w: &mut World, s: usize) {
    if s >= 3 {
        return;
    }
    let mut k = vec![
        cmd(CMD_ADD_FORCE, 0, 0, &[2e3, 5e3, 0.0]),
        cmd(CMD_ADD_FORCE, 13, 0, &[0.0, -4e3, 3e3]),
        cmd(CMD_ADD_FORCE, 27, 0, &[-1e3, 0.0, 6e3]),
    ];
    if s == 0 {
        k.push(cmd(CMD_ADD_FORCE, 9, 0, &[0.0, 8e3, 0.0]));
    }
    apply(w, &k);
}

/// E4: one damping pass keeps a free, tumbling, flexing truss's momentum and angular momentum to
/// 1e-12 while it moves the flex by `α h` of itself, here 3% (the mode tests below measure the
/// decay that adds up to).
#[test]
fn free_motion_keeps_momentum_and_spin() {
    let nodes: Vec<u32> = (0..28).collect();
    let make = || rigid_ended_truss(2.0);
    let (mut worst_p, mut worst_l, mut moved): (Real, Real, Real) = (0.0, 0.0, 0.0);
    for k in [3, 10, 40, 150, 400] {
        let (on, off) = twin(&make, &knock, k);
        assert_ne!(on.node_body[27], beam_core::body::NO_BODY, "the end rides a body");
        let (p1, _, l1) = momenta(&on, &nodes);
        let (p0, _, l0) = momenta(&off, &nodes);
        worst_p = worst_p.max(rel(p1, p0));
        worst_l = worst_l.max(rel(l1, l0));
        moved = moved.max(nodes.iter().map(|&i| (on.vel[i as usize] - off.vel[i as usize]).length()).fold(0.0, Real::max));
    }
    println!("free truss, one pass: momentum {worst_p:.2e}, angular momentum {worst_l:.2e} relative; node velocities moved up to {moved:.2e} m/s");
    assert!(moved > 1e-6, "the pass changed nothing");
    assert!(worst_p < 1e-12, "momentum moved {worst_p:.2e}");
    assert!(worst_l < 1e-12, "angular momentum moved {worst_l:.2e}");
}

/// A couple about +y on one step: a truss turning steadily.
fn turn(w: &mut World, s: usize) {
    if s == 0 {
        let mut k = Vec::new();
        for i in 0..4 {
            k.push(cmd(CMD_ADD_FORCE, i, 0, &[0.0, 0.0, -3e3]));
            k.push(cmd(CMD_ADD_FORCE, 24 + i, 0, &[0.0, 0.0, 3e3]));
        }
        apply(w, &k);
    }
}

fn turning_truss(rate: Real) -> World {
    let mut c = Vec::new();
    truss(&mut c, 0, Vec3::new(-3.0, 50.0, -0.5), 6, 1.0, 1.0, 0.1, 1e-6, false);
    if rate != 0.0 {
        c.push(damp(0, 28, rate));
    }
    world_of(&c)
}

/// A steady turn is rigid motion and is not damped: one pass leaves the spin to 1e-12 (a damped
/// turn would lose `α h`, 3%), and the damped truss turns as the undamped one does for 10 s.
#[test]
fn a_steady_turn_is_not_damped() {
    let nodes: Vec<u32> = (0..28).collect();
    let make = || turning_truss(2.0);
    let mut worst: Real = 0.0;
    for k in [120, 600] {
        let (on, off) = twin(&make, &turn, k);
        worst = worst.max(rel(spin_of(&on, &nodes), spin_of(&off, &nodes)));
    }
    let (mut on, mut off) = (turning_truss(2.0), turning_truss(0.0));
    let mut at = Vec::new();
    for s in 0..600 {
        for w in [&mut on, &mut off] {
            turn(w, s);
            run(w);
        }
        if s == 119 || s == 599 {
            at.push((spin_of(&on, &nodes), spin_of(&off, &nodes)));
        }
    }
    let (two, ten) = (at[0], at[1]);
    println!(
        "steady turn: one pass {worst:.2e} relative; damped {:.6} / {:.6} rad/s at 2 / 10 s, undamped {:.6} / {:.6}; at 10 s {:.2e} apart",
        two.0.length(),
        ten.0.length(),
        two.1.length(),
        ten.1.length(),
        rel(ten.0, ten.1)
    );
    assert!(two.0.length() > 0.5, "the couple did not spin the truss");
    assert!(worst < 1e-12, "one pass changed the turn by {worst:.2e}");
    assert!(rel(ten.0, ten.1) < 1e-2, "the damped truss turns {:.2e} apart from the undamped one", rel(ten.0, ten.1));
}

/// The rover (lifted by `lift` metres), its drive split off and its node count.
fn rover(lift: Real) -> (Vec<Command>, Vec<Command>, u32) {
    let mut all = records(ROVER);
    let nodes = all.iter().filter(|c| c.kind == CMD_ADD_NODE).count() as u32;
    for c in all.iter_mut().filter(|c| c.kind == CMD_ADD_NODE) {
        c.f[1] += lift;
    }
    let drive = all.split_off(all.len() - 4);
    assert!(drive.iter().all(|c| c.kind == CMD_SET_JOINT_TARGET));
    (all, drive, nodes)
}

fn rover_world(rate: Real, ground: bool) -> World {
    let (setup, _, n) = rover(if ground { 0.0 } else { 200.0 });
    let mut c = if ground { rock() } else { Vec::new() };
    c.extend(setup);
    if rate != 0.0 {
        c.push(damp(0, n, rate));
    }
    world_of(&c)
}

/// The wheels' rotors spin up for 2 s, then are set free to coast.
fn spin_then_coast(w: &mut World, s: usize) {
    let (_, drive, _) = rover(0.0);
    if s == 0 {
        apply(w, &drive);
    } else if s == 120 {
        let free: Vec<Command> = drive.iter().map(|d| cmd(CMD_SET_JOINT_TARGET, d.a, 0, &[0.0, 0.0, 0.0])).collect();
        apply(w, &free);
    }
}

fn wheel_spin(w: &World) -> Vec<Vec3> {
    (0..w.body_omega.len()).filter(|&b| w.body_mass.get(b).is_some_and(|&m| m > 0.0)).map(|b| w.body_omega[b]).collect()
}

/// E4: a wheel coasting on a free rotor is its own piece (a joint ties pieces no more than contact
/// does), so one pass leaves every wheel's spin to 1e-12, in the air and rolling on rock, and the
/// rover's momentum in the air. Over 10 s the damped rover coasts as the undamped one does.
#[test]
fn a_rotor_coast_loses_nothing_extra() {
    let n = rover(0.0).2;
    let all: Vec<u32> = (0..n).collect();
    for ground in [false, true] {
        let make = || rover_world(2.0, ground);
        let (mut ws, mut wp, mut moved): (Real, Real, Real) = (0.0, 0.0, 0.0);
        for k in [60, 200, 500] {
            let (on, off) = twin(&make, &spin_then_coast, k);
            for (a, b) in wheel_spin(&on).iter().zip(wheel_spin(&off)) {
                ws = ws.max(rel(*a, b));
            }
            wp = wp.max(rel(momenta(&on, &all).0, momenta(&off, &all).0));
            moved = moved.max(all.iter().map(|&i| (on.vel[i as usize] - off.vel[i as usize]).length()).fold(0.0, Real::max));
        }
        let (mut on, mut off) = (rover_world(2.0, ground), rover_world(0.0, ground));
        let mut spins = Vec::new();
        for s in 0..720 {
            for w in [&mut on, &mut off] {
                spin_then_coast(w, s);
                run(w);
            }
            if s == 120 || s == 719 {
                let sum = |w: &World| wheel_spin(w).iter().map(|v| v.length()).sum::<Real>() / 4.0;
                spins.push((sum(&on), sum(&off)));
            }
        }
        let place = if ground { "rock" } else { "air" };
        println!(
            "rover coast ({place}): one pass, wheel spin {ws:.2e}, momentum {wp:.2e} relative, node velocities moved up to {moved:.2e} m/s; \
             mean wheel spin damped {:.3} to {:.3} rad/s over 10 s, undamped {:.3} to {:.3}",
            spins[0].0, spins[1].0, spins[0].1, spins[1].1
        );
        assert!(moved > 1e-9, "{place}: the pass changed nothing");
        assert!(ws < 1e-12, "{place}: one pass changed a wheel's spin by {ws:.2e}");
        if !ground {
            assert!(wp < 1e-12, "air: one pass changed the momentum by {wp:.2e}");
            assert!((spins[1].0 - spins[1].1).abs() < 1e-3 * spins[1].1, "air: the damped wheels coast differently");
        } else {
            // On rock the two coasts part through the ground contact (a damped chassis bounces less
            // and drags its wheels differently); they stay within a fifth of each other.
            assert!((spins[1].0 - spins[1].1).abs() < 0.2 * spins[1].1, "rock: the damped wheels coast very differently");
        }
    }
}

/// Half peak-to-peak of `v` in windows of `n` samples.
fn windows(v: &[Real], n: usize) -> Vec<Real> {
    v.chunks(n).filter(|c| c.len() == n).map(|c| 0.5 * (c.iter().cloned().fold(Real::NEG_INFINITY, Real::max) - c.iter().cloned().fold(Real::INFINITY, Real::min))).collect()
}

/// Least-squares slope of `ln(on / off)` per window against time.
fn ratio_slope(on: &[Real], off: &[Real], window_s: Real) -> Real {
    let pts: Vec<(Real, Real)> = on.iter().zip(off).enumerate().map(|(k, (a, b))| ((k as Real + 0.5) * window_s, (a / b).ln())).collect();
    let n = pts.len() as Real;
    let (mx, my) = pts.iter().fold((0.0, 0.0), |(x, y), p| (x + p.0 / n, y + p.1 / n));
    let (num, den) = pts.iter().fold((0.0, 0.0), |(u, d), p| (u + (p.0 - mx) * (p.1 - my), d + (p.0 - mx) * (p.0 - mx)));
    num / den
}

/// One free or cantilevered truss, plucked by `pattern` for 3 steps, sampled by `probe` for
/// `steps` steps after the pluck; also the probe just before the pluck.
fn ring(rate: Real, pin: bool, pattern: &dyn Fn(&[u32]) -> Vec<Command>, probe: &dyn Fn(&World, &[u32]) -> Real, steps: usize) -> (Real, Vec<Real>) {
    let mut c = Vec::new();
    let nodes = truss(&mut c, 0, Vec3::new(0.0, 30.0, 0.0), 10, 1.0, 1.0, 0.1, 1e-7, pin);
    if rate != 0.0 {
        c.push(damp(0, nodes.len() as u32, rate));
    }
    let mut w = world_of(&c);
    if pin {
        // Settle the sag first, so the pluck rings about the bent pose.
        for _ in 0..600 {
            run(&mut w);
        }
    }
    let before = probe(&w, &nodes);
    for _ in 0..3 {
        apply(&mut w, &pattern(&nodes));
        run(&mut w);
    }
    let mut out = Vec::with_capacity(steps);
    for _ in 0..steps {
        run(&mut w);
        assert!(w.events.is_empty(), "the pluck yielded or froze");
        out.push(probe(&w, &nodes));
    }
    (before, out)
}

fn station(w: &World, nodes: &[u32], k: usize) -> Vec3 {
    (0..4).fold(Vec3::ZERO, |s, c| s + w.pos[nodes[4 * k + c] as usize] * 0.25)
}

/// Every flex mode decays at α / 2 whatever its frequency: the first bending mode and the first
/// torsion mode of a free truss, plucked with no net force or moment, their amplitude against the
/// undamped twin's (which cancels the solver's own small damping) falls as e^(−α t / 2), within 5%.
#[test]
fn two_modes_of_a_free_truss_decay_at_half_the_rate() {
    const ALPHA: Real = 1.0;
    const STEPS: usize = 300;
    let bend_pluck = |n: &[u32]| {
        let mut k = Vec::new();
        for c in 0..4 {
            k.push(cmd(CMD_ADD_FORCE, n[c], 0, &[0.0, 2e3, 0.0]));
            k.push(cmd(CMD_ADD_FORCE, n[40 + c], 0, &[0.0, 2e3, 0.0]));
            k.push(cmd(CMD_ADD_FORCE, n[20 + c], 0, &[0.0, -4e3, 0.0]));
        }
        k
    };
    let bend = |w: &World, n: &[u32]| (station(w, n, 5) - (station(w, n, 0) + station(w, n, 10)) * 0.5).y;
    // Torsion: equal and opposite couples about the axis at the two ends.
    let twist_pluck = |n: &[u32]| {
        let mut k = Vec::new();
        for (k0, s) in [(0usize, 1.0 as Real), (10, -1.0)] {
            // Corners 0 (0, 0) and 3 (y, z), pushed opposite ways: a couple about +x.
            k.push(cmd(CMD_ADD_FORCE, n[4 * k0], 0, &[0.0, -2e3 * s, 2e3 * s]));
            k.push(cmd(CMD_ADD_FORCE, n[4 * k0 + 3], 0, &[0.0, 2e3 * s, -2e3 * s]));
        }
        k
    };
    let twist = |w: &World, n: &[u32]| {
        let d = |k: usize| w.pos[n[4 * k + 3] as usize] - w.pos[n[4 * k] as usize];
        d(0).cross(d(10)).dot(station(w, n, 10) - station(w, n, 0)) / (d(0).length_squared() * 10.0)
    };
    type Pattern<'a> = &'a dyn Fn(&[u32]) -> Vec<Command>;
    type Probe<'a> = &'a dyn Fn(&World, &[u32]) -> Real;
    let cases: [(&str, Pattern, Probe); 2] = [("bending", &bend_pluck, &bend), ("torsion", &twist_pluck, &twist)];
    for (name, pattern, probe) in cases {
        let on = windows(&ring(ALPHA, false, pattern, probe, STEPS).1, 15);
        let off = windows(&ring(0.0, false, pattern, probe, STEPS).1, 15);
        let rate = -ratio_slope(&on, &off, 15.0 * STEP_SECONDS);
        let raw = -ratio_slope(&on, &vec![1.0; on.len()], 15.0 * STEP_SECONDS);
        println!("free truss {name}: decay {rate:.4}/s against the twin (expected {:.4}), {raw:.4}/s raw; first window {:.2e}, last {:.2e}", ALPHA / 2.0, on[0], on[on.len() - 1]);
        assert!((rate - ALPHA / 2.0).abs() < 0.05 * ALPHA / 2.0, "{name}: decay {rate:.4}/s, expected {:.4}", ALPHA / 2.0);
    }
}

/// A cantilever (first station pinned) damps toward rest: the tip's ring about its sagged pose
/// decays at α / 2 against the undamped twin, and at α = 2 the tip comes back to the pose it held
/// before the pluck (damping moves no rest pose).
#[test]
fn an_anchored_cantilever_damps_toward_rest() {
    const ALPHA: Real = 1.0;
    let pluck = |n: &[u32]| (0..4).map(|c| cmd(CMD_ADD_FORCE, n[40 + c], 0, &[0.0, 3e3, 0.0])).collect::<Vec<_>>();
    let tip = |w: &World, n: &[u32]| station(w, n, 10).y;
    let (on, off) = (windows(&ring(ALPHA, true, &pluck, &tip, 300).1, 15), windows(&ring(0.0, true, &pluck, &tip, 300).1, 15));
    let rate = -ratio_slope(&on, &off, 15.0 * STEP_SECONDS);
    let (before, after) = ring(2.0, true, &pluck, &tip, 1200);
    let back = after[after.len() - 1] - before;
    println!(
        "cantilever: decay {rate:.4}/s against the twin (expected {:.4}); first window {:.2e} m, last {:.2e} m; at α 2 the tip ends {back:.2e} m from its pose before the pluck",
        ALPHA / 2.0,
        on[0],
        on[on.len() - 1]
    );
    assert!((rate - ALPHA / 2.0).abs() < 0.05 * ALPHA / 2.0, "cantilever decay {rate:.4}/s");
    assert!(back.abs() < 1e-4, "the damped tip settles {back:.3e} m off its pose");
}

/// Two truss boxes on frictionless rock, box A pushed along box B's side and leaned on it.
fn sliding_boxes(rate: Real) -> World {
    let mut c = vec![cmd(7, 65, 65, &[-16.0, -16.0, 0.5, 0.0]), cmd(CMD_SET_CONTACT, 0, 0, &[0.0, 2.0])];
    let a = truss(&mut c, 0, Vec3::new(-4.0, 0.06, 0.0), 2, 1.0, 1.0, 0.1, 1e-6, false);
    let b = truss(&mut c, a.len() as u32, Vec3::new(-1.0, 0.06, 1.08), 4, 1.0, 1.0, 0.1, 1e-6, false);
    let n = (a.len() + b.len()) as u32;
    let beams = c.iter().filter(|x| x.kind == CMD_ADD_BEAM).count() as u32;
    c.extend(collide_flags(false, 0, n));
    c.extend(collide_flags(true, 0, beams));
    if rate != 0.0 {
        c.push(damp(0, n, rate));
    }
    world_of(&c)
}

const BOX_A: std::ops::Range<u32> = 0..12;
const BOX_B: std::ops::Range<u32> = 12..32;

fn slide(w: &mut World, s: usize) {
    let a: Vec<u32> = BOX_A.collect();
    if (60..63).contains(&s) {
        apply(w, &a.iter().map(|&i| cmd(CMD_ADD_FORCE, i, 0, &[1e3, 0.0, 0.0])).collect::<Vec<_>>());
    } else if s >= 63 {
        apply(w, &a.iter().map(|&i| cmd(CMD_ADD_FORCE, i, 0, &[0.0, 0.0, 20.0])).collect::<Vec<_>>());
    }
}

/// Two craft that touch share an island but are two pieces: a box sliding along another keeps its
/// own velocity through one pass to 1e-12, on the steps they are one island and in contact (one
/// piece would pull A toward B's speed by `α h` of the difference, 3%).
#[test]
fn craft_joined_by_contact_slide_undamped() {
    let (a, b): (Vec<u32>, Vec<u32>) = (BOX_A.collect(), BOX_B.collect());
    // Find the steps where the boxes are one island and touching.
    let mut w = sliding_boxes(2.0);
    let mut joined = Vec::new();
    for s in 0..183 {
        slide(&mut w, s);
        let stats = step_with_rule(&mut w, SubstepRule::DEFAULT);
        if s > 63 && stats.islands == 1 && stats.craft_contacts > 0 {
            joined.push(s);
        }
    }
    assert!(joined.len() >= 3, "the boxes were one touching island on only {} steps", joined.len());
    let picks = [joined[0], joined[joined.len() / 2], joined[joined.len() - 1]];
    let make = || sliding_boxes(2.0);
    let (mut worst, mut gap): (Real, Real) = (0.0, 0.0);
    for &k in &picks {
        let (on, off) = twin(&make, &slide, k);
        for set in [&a, &b] {
            worst = worst.max(rel(com(&on, set).1, com(&off, set).1));
        }
        gap = gap.max((com(&off, &a).1 - com(&off, &b).1).length());
    }
    println!(
        "contact slide: {} joined touching steps; one pass moved each box's velocity by {worst:.2e} relative (the boxes' speeds {gap:.3} m/s apart)",
        joined.len()
    );
    assert!(gap > 0.1, "the boxes are not sliding past each other");
    assert!(worst < 1e-12, "one pass pulled a box's velocity by {worst:.2e}");
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

/// A recording's command lists (as `threads.rs` reads them).
fn recording_lists(bytes: &[u8]) -> Vec<Vec<Command>> {
    const HEADER_BYTES: usize = 40;
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, beam_core::command::COMMAND_BYTES);
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let mut o = HEADER_BYTES + cps * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push(records(&bytes[o..o + n * beam_core::command::COMMAND_BYTES]));
        o += n * beam_core::command::COMMAND_BYTES;
    }
    assert_eq!(o, bytes.len(), "extra bytes at the end");
    lists
}

/// The hash of every step of a recording, replayed as recorded or with a zero rate sent for every
/// node after its first list (the hash section exists only once a rate is non-zero).
fn replay(lists: &[Vec<Command>], zero: bool) -> Vec<u64> {
    let mut w = World::new();
    apply(&mut w, &lists[0]);
    if zero {
        let n = w.node_count();
        assert_eq!(apply(&mut w, &[damp(0, n, 0.0)]), vec![1]);
    }
    let mut out = Vec::new();
    for list in &lists[1..] {
        apply(&mut w, list);
        beam_core::sim::step(&mut w);
        out.push(state_hash(&w));
    }
    out
}

/// A zero rate is today, to the bit: every committed recording replays to the same hash at every
/// step with a zero rate sent for all its nodes, and so do the part fixtures on rock.
#[test]
fn a_zero_rate_changes_no_bit() {
    const RECORDINGS: [(&str, &[u8]); 9] = [
        ("weak-bridge", include_bytes!("../../test/fixtures/weak-bridge.rcrd")),
        ("tower-collapse", include_bytes!("../../test/fixtures/tower-collapse.rcrd")),
        ("hard-landing", include_bytes!("../../test/fixtures/hard-landing.rcrd")),
        ("hard-landing-rigid", include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd")),
        ("plane-circuit", include_bytes!("../../test/fixtures/plane-circuit.rcrd")),
        ("raft-breach", include_bytes!("../../test/fixtures/raft-breach.rcrd")),
        ("collide-hopper", include_bytes!("../../test/fixtures/collide-hopper.rcrd")),
        ("collide-head-on", include_bytes!("../../test/fixtures/collide-head-on.rcrd")),
        ("collide-head-on-free", include_bytes!("../../test/fixtures/collide-head-on-free.rcrd")),
    ];
    for (name, bytes) in RECORDINGS {
        if cfg!(debug_assertions) && name == "plane-circuit" {
            continue; // long; the release run covers it
        }
        // The recordings carry the assembler's default rate (13.5); the claim is about no rate against a zero one, so drop them.
        let lists: Vec<Vec<Command>> = recording_lists(bytes).into_iter().map(|l| l.into_iter().filter(|c| c.kind != 36).collect()).collect();
        let (plain, zero) = (replay(&lists, false), replay(&lists, true));
        assert_eq!(plain, zero, "{name}: a zero rate moved a hash");
        println!("{name}: {} steps, the same hash at every step with a zero rate", plain.len());
    }
    const PARTS: [(&str, &[u8]); 6] = [
        ("tank", TANK),
        ("pod", POD),
        ("rover", ROVER),
        ("raft", RAFT),
        ("stack-awake", include_bytes!("../../test/fixtures/stack-awake.cmds")),
        ("wing-owner-pinned", include_bytes!("../../test/fixtures/wing-owner-pinned.cmds")),
    ];
    for (name, bytes) in PARTS {
        let mut c = rock();
        c.extend(records(bytes).into_iter().filter(|c| c.kind != 36)); // the fixtures carry the default rate (13.5)
        let (mut a, mut b) = (world_of(&c), world_of(&c));
        let n = b.node_count();
        apply(&mut b, &[damp(0, n, 0.0)]);
        for s in 0..240 {
            run(&mut a);
            run(&mut b);
            assert_eq!(state_hash(&a), state_hash(&b), "{name}: step {s}");
        }
    }
}

/// The damped scene `test/structural-damping.test.ts` rebuilds through the host: the rover driving
/// on rock (its fixture as is) and a 4-bay truss dropped beside it, every node damped at 2.0 (two
/// islands to share out), and its hash after 600 steps, pinned so WebAssembly must give the same.
pub const DAMPED_ROVER_TRUSS_600: u64 = 0x919a_51a6_ad23_489a;

#[test]
fn one_hash_on_every_thread_count() {
    let mut c = rock();
    c.extend(records(ROVER));
    let n = c.iter().filter(|x| x.kind == CMD_ADD_NODE).count() as u32;
    let t = truss(&mut c, n, Vec3::new(0.0, 1.0, 4.0), 4, 1.0, 1.0, 0.2, 1e-6, false);
    c.push(damp(0, n + t.len() as u32, 2.0));
    let mut hashes = Vec::new();
    for (threads, order) in [(1, TaskOrder::Forward), (2, TaskOrder::Reversed), (8, TaskOrder::Forward), (8, TaskOrder::Reversed)] {
        let mut w = world_of(&c);
        w.threads = threads;
        w.task_order = order;
        let mut islands = 0;
        for _ in 0..600 {
            islands = islands.max(step_with_rule(&mut w, SubstepRule::DEFAULT).islands);
        }
        assert!(islands >= 2, "one island only");
        hashes.push(state_hash(&w));
    }
    println!("damped rover and truss on 1, 2, 8, 8 threads: {:#018x?}", hashes);
    assert!(hashes.iter().all(|&h| h == hashes[0]), "the hash differs across thread counts: {hashes:#018x?}");
    assert_eq!(hashes[0], DAMPED_ROVER_TRUSS_600, "golden: {:#018x}", hashes[0]);
}

use beam_core::task::TaskOrder;

/// Plan 013 E2 with the rate sent by hand: the 13.0 owner's pinned wing (aluminium, spar 3e-5 m²)
/// plucked and released. Scaled to a 10 cm peak (the response is linear), the tip amplitude about
/// its settled pose is under 1.0 cm in the 1 s window ending at 3 s and under 0.2 cm at 6 s, and
/// the tip still crosses its pose at least 3 times in the first 2 s (not mush).
#[test]
fn the_pinned_wing_meets_e2_by_hand() {
    const WING: &[u8] = include_bytes!("../../test/fixtures/wing-owner-pinned.cmds");
    for rate in [0.0, 1.0, 2.0, 3.0] {
        let mk = || {
            let mut w = world_of(&records(WING));
            if rate != 0.0 {
                let n = w.node_count();
                apply(&mut w, &[damp(0, n, rate)]);
            }
            w
        };
        let (mut w, mut twin) = (mk(), mk());
        let n = w.node_count() as usize;
        let r_of = |w: &World, i: usize| (w.pos[i].x.powi(2) + w.pos[i].z.powi(2)).sqrt();
        let far = (0..n).filter(|&i| w.inv_mass[i] != 0.0).map(|i| r_of(&w, i)).fold(0.0, Real::max);
        let tip = (0..n).find(|&i| w.inv_mass[i] != 0.0 && r_of(&w, i) == far).unwrap();
        let tips: Vec<u32> = (0..n as u32).filter(|&i| w.inv_mass[i as usize] != 0.0 && r_of(&w, i as usize) > far - 0.6).collect();
        const PULSE: usize = 4;
        let mut r = Vec::new();
        for s in 0..PULSE + 6 * 60 {
            if s < PULSE {
                let shape = (beam_core::maths::PI * (s as Real + 0.5) / PULSE as Real).sin();
                let k: Vec<Command> = tips.iter().map(|&i| cmd(CMD_ADD_FORCE, i, 0, &[0.0, 3e3 * shape / tips.len() as Real, 0.0])).collect();
                apply(&mut w, &k);
            }
            run(&mut w);
            run(&mut twin);
            assert!(w.events.is_empty(), "the pluck yielded a beam");
            if s >= PULSE {
                r.push(w.pos[tip].y - twin.pos[tip].y);
            }
        }
        let peak = r[..120].iter().fold(0.0 as Real, |m, v| m.max(v.abs()));
        let scale = 0.10 / peak;
        let half = |end: usize| {
            let c = &r[end - 60..end];
            0.5 * (c.iter().cloned().fold(Real::NEG_INFINITY, Real::max) - c.iter().cloned().fold(Real::INFINITY, Real::min)) * scale
        };
        let (a1, a3, a6) = (half(60), half(180), half(360));
        let crossings = r[..120].windows(2).filter(|p| p[0] != 0.0 && (p[0] > 0.0) != (p[1] > 0.0) && p[0].abs().max(p[1].abs()) > 1e-4 * peak).count();
        println!("pinned wing α {rate}: at 10 cm, a1 {:.3} cm, a3 {:.3} cm, a6 {:.4} cm, {crossings} crossings in 2 s", a1 * 100.0, a3 * 100.0, a6 * 100.0);
        if rate == 2.0 {
            assert!(a3 < 0.010, "E2: {:.3} cm at 3 s", a3 * 100.0);
            assert!(a6 < 0.002, "E2: {:.4} cm at 6 s", a6 * 100.0);
            assert!(crossings >= 3, "E2: {crossings} crossings in 2 s");
        }
    }
}
