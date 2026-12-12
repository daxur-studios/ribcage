//! Plan 023, phase 23.2: RCS. An RCS block is ordinary thrusters pulsed by the host (ER 023,
//! 23.0: no new command), so what the core owes it is that a pulse changes the craft's motion by
//! exactly the pulse's impulse. A 400 kg cube falls free with two yaw couples on it: one couple
//! spins it up, the other brakes it, at full and part throttle.
//!
//! - Momentum: its change equals the summed thruster impulses plus `M g t`, to 1e-9 of that sum
//!   (measured about 8e-12, rounding).
//! - Spin about the centre of mass: its change equals the summed `(r × F) dt` of the pulses (from
//!   the step-start positions the thrust uses) to 1e-3 of the pulses' summed moments (measured
//!   about 8e-5), and it then drifts by under 1e-4 of itself a second while the cube coasts
//!   (measured about 1e-5). Not to 1e-9: the position-based solve takes a
//!   spinning body's velocity from its position change, which bends a little round the curve (the
//!   drift is the same with no beam damping). ER 023, 23.2 has the numbers.
//! - The same run twice ends on the same hash.

use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use beam_core::STEP_SECONDS;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> u32 {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r)
}

/// Mass, centre of mass, momentum and spin about the centre of mass of every live node.
fn sums(w: &World) -> (Real, Vec3, Vec3, Vec3) {
    let (mut m, mut c, mut p) = (0.0, Vec3::ZERO, Vec3::ZERO);
    for i in 0..w.node_count() as usize {
        let mi = 1.0 / w.inv_mass[i];
        m += mi;
        c = c + w.pos[i] * mi;
        p = p + w.vel[i] * mi;
    }
    c = c * (1.0 / m);
    let vc = p * (1.0 / m);
    let mut l = Vec3::ZERO;
    for i in 0..w.node_count() as usize {
        l = l + (w.pos[i] - c).cross(w.vel[i] - vc) * (1.0 / w.inv_mass[i]);
    }
    (m, c, p, l)
}

/// The thrusters: two couples about the vertical through the cube's centre, each a pair of
/// nozzles on opposite faces. Couple A (thrusters 0, 1) turns it one way, couple B (2, 3) back.
const NOZZLES: [(u32, u32); 4] = [(4, 5), (1, 0), (5, 4), (0, 1)];
const MAX_THRUST: Real = 200.0;

/// The pulse plan: `(first step, last step + 1, couple, throttle)`.
const PULSES: [(u32, u32, usize, Real); 3] = [(0, 30, 0, 1.0), (120, 150, 1, 0.5), (180, 186, 1, 1.0)];
const STEPS: u32 = 600;
/// The last firing step + 1: the spin is checked here, then over the coast.
const PULSE_END: u32 = 186;

fn throttle(s: u32, couple: usize) -> Real {
    PULSES.iter().find(|p| p.2 == couple && s >= p.0 && s < p.1).map_or(0.0, |p| p.3)
}

struct Run {
    /// Momentum gap and the impulse it is measured against.
    dp_gap: Real,
    impulse: Real,
    /// Spin gap at the pulse end, the summed size of every pulse's moment `|r × F| dt` (spin-up and
    /// braking both count), and the spin at the pulse end and at the end.
    dl_gap: Real,
    moments: Real,
    l_end_pulse: Vec3,
    l_end: Vec3,
    hash: u64,
}

fn run() -> Run {
    let mut w = World::new();
    let mut cmds = Vec::new();
    let pts: Vec<Vec3> = (0..8)
        .map(|k| {
            let s = |bit: u32| if k & bit == 0 { -1.0 } else { 1.0 };
            Vec3::new(s(1), 500.0 + s(2), s(4))
        })
        .collect();
    for p in &pts {
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [p.x, p.y, p.z, 1.0 / 50.0, 0.1, 0.0]));
    }
    for a in 0..8u32 {
        for b in a + 1..8 {
            let rest = (pts[a as usize] - pts[b as usize]).length();
            cmds.push(rec(CMD_ADD_BEAM, a, b, [rest, 1e-7, 5.0, 0.2, 0.5, 0.0]));
        }
    }
    for (tail, head) in NOZZLES {
        cmds.push(rec(CMD_ADD_THRUSTER, tail, head, [MAX_THRUST, 0.0, 0.0, 0.0, 0.0, 0.0]));
    }
    assert_eq!(apply(&mut w, &cmds), 0);
    let (m, _, p0, l0) = sums(&w);
    let g = Vec3::new(0.0, -9.81, 0.0);
    let (mut ip, mut il, mut thrust_impulse) = (Vec3::ZERO, Vec3::ZERO, 0.0);
    let mut last = [0.0; 2];
    let (mut dl_gap, mut moments, mut l_end_pulse) = (0.0, 0.0, Vec3::ZERO);
    for s in 0..STEPS {
        // Only changes are sent, as the host's controller does.
        let mut batch = Vec::new();
        for couple in 0..2 {
            let t = throttle(s, couple);
            if t != last[couple] {
                for k in 0..2 {
                    batch.push(rec(CMD_SET_THROTTLE, (2 * couple + k) as u32, 0, [t, 0.0, 0.0, 0.0, 0.0, 0.0]));
                }
                last[couple] = t;
            }
        }
        assert_eq!(apply(&mut w, &batch), 0);
        // What the pulse should give, from the step-start positions (thrust.rs uses those).
        let (_, c, _, _) = sums(&w);
        for (k, (tail, head)) in NOZZLES.iter().enumerate() {
            let t = last[k / 2];
            if t == 0.0 {
                continue;
            }
            let (a, b) = (w.pos[*tail as usize], w.pos[*head as usize]);
            let f = (b - a) * (0.5 * t * MAX_THRUST / (b - a).length());
            ip = ip + f * (2.0 * STEP_SECONDS);
            let moment = ((a - c).cross(f) + (b - c).cross(f)) * STEP_SECONDS;
            il = il + moment;
            moments += moment.length();
            thrust_impulse += t * MAX_THRUST * STEP_SECONDS;
        }
        step(&mut w);
        ip = ip + g * (m * STEP_SECONDS);
        if s + 1 == PULSE_END {
            let (_, _, _, l) = sums(&w);
            dl_gap = (l - l0 - il).length();
            l_end_pulse = l;
        }
    }
    let (_, _, p, l) = sums(&w);
    Run {
        dp_gap: (p - p0 - ip).length(),
        impulse: thrust_impulse + m * 9.81 * STEPS as Real * STEP_SECONDS,
        dl_gap,
        moments,
        l_end_pulse,
        l_end: l,
        hash: state_hash(&w),
    }
}

#[test]
fn a_pulse_changes_momentum_by_its_impulse() {
    let r = run();
    println!("momentum gap {:e} of {:e} ({:e})", r.dp_gap, r.impulse, r.dp_gap / r.impulse);
    assert!(r.dp_gap <= 1e-9 * r.impulse, "momentum gap {:e} over 1e-9 of {:e}", r.dp_gap, r.impulse);
}

#[test]
fn a_pulse_changes_spin_by_its_moment() {
    let r = run();
    let coast = (STEPS - PULSE_END) as Real * STEP_SECONDS;
    let spin = r.l_end_pulse.length();
    let drift = (r.l_end - r.l_end_pulse).length() / spin / coast;
    println!("spin gap {:e} of {:e} moment ({:e}); spin {spin:e}, coast drift {drift:e} of it a second", r.dl_gap, r.moments, r.dl_gap / r.moments);
    assert!(spin > 0.1 * r.moments, "the pulses left too little spin to measure: {spin}");
    assert!(r.dl_gap <= 1e-3 * r.moments, "spin gap {:e} over 1e-3 of {:e}", r.dl_gap, r.moments);
    assert!(drift <= 1e-4, "spin drift {drift:e} a second while coasting");
}

#[test]
fn the_same_pulses_end_on_the_same_hash() {
    assert_eq!(run().hash, run().hash);
}
