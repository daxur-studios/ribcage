//! Plan 013, phase 13.3: guards on the symmetric beam sweep. The awake craft stack and the pinned
//! wing must decay, not grow, under the core's default step (no structural damping, the substep
//! rule unchanged). Before the fix the awake stack grew at about +0.006 per second (ER 013, 13.2b).
//!
//! The scenes are the ledger's: `test/fixtures/stack-awake.cmds` (settle 5 s, 1 kN on the mid ring
//! for 6 steps) and `test/fixtures/wing-owner-pinned.cmds` (a half-sine pluck on the tip nodes, the
//! unplucked twin subtracted). Both run 3 minutes of simulated time, so they are ignored in debug
//! builds: `cargo test --release --test stability_guard`.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::CMD_ADD_FORCE;
use beam_core::real::Real;
use beam_core::sim::{step_with_rule, state_hash};
use beam_core::solver::SubstepRule;
use parts::*;

const STACK: &[u8] = include_bytes!("../../test/fixtures/stack-awake.cmds");
const WING: &[u8] = include_bytes!("../../test/fixtures/wing-owner-pinned.cmds");
const SETTLE: usize = 300;
const KNOCK_STEPS: usize = 6;
const KNOCK_N: Real = 1e3;
const WINDOW: usize = 600;

/// Least-squares slope of ln a against time (10 s windows) over the windows from 60 s.
fn sigma(a: &[Real]) -> Real {
    let pts: Vec<(Real, Real)> = a.iter().enumerate().skip(6).map(|(k, &v)| ((k as Real + 0.5) * 10.0, v.max(1e-300).ln())).collect();
    let n = pts.len() as Real;
    let (sx, sy) = pts.iter().fold((0.0, 0.0), |(x, y), p| (x + p.0, y + p.1));
    let (mx, my) = (sx / n, sy / n);
    let (num, den) = pts.iter().fold((0.0, 0.0), |(u, d), p| (u + (p.0 - mx) * (p.1 - my), d + (p.0 - mx) * (p.0 - mx)));
    num / den
}

#[test]
#[cfg_attr(debug_assertions, ignore = "slow in debug; run with cargo test --release")]
fn awake_stack_decays() {
    let mut w = world_of(&records(STACK));
    let n = w.node_count() as usize;
    let (mut lo, mut hi) = (Real::INFINITY, Real::NEG_INFINITY);
    for i in 0..n {
        lo = lo.min(w.pos[i].y);
        hi = hi.max(w.pos[i].y);
    }
    let mid_y = 0.5 * (lo + hi);
    let (mut mid, mut best) = (0, Real::INFINITY);
    for i in 0..n {
        let d = (w.pos[i].y - mid_y).abs() + if w.pos[i].x < 0.0 { 1e-3 } else { 0.0 };
        if d < best {
            best = d;
            mid = i;
        }
    }
    let ring: Vec<u32> = (0..n as u32).filter(|&i| (w.pos[i as usize].y - w.pos[mid].y).abs() < 1e-3).collect();
    let mut amp = Vec::new();
    let (mut a, mut b) = ([Real::INFINITY; 2], [Real::NEG_INFINITY; 2]);
    for step in 0..SETTLE + 180 * 60 {
        if (SETTLE..SETTLE + KNOCK_STEPS).contains(&step) {
            let f = KNOCK_N / ring.len() as Real;
            for &i in &ring {
                apply(&mut w, &[cmd(CMD_ADD_FORCE, i, 0, &[f, 0.0, 0.0])]);
            }
        }
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        if step < SETTLE {
            continue;
        }
        let p = w.pos[mid];
        for (ax, x) in [p.x, p.z].into_iter().enumerate() {
            a[ax] = a[ax].min(x);
            b[ax] = b[ax].max(x);
        }
        if (step + 1 - SETTLE) % WINDOW == 0 {
            amp.push((0..2).map(|ax| 0.5 * (b[ax] - a[ax])).fold(0.0, Real::max));
            (a, b) = ([Real::INFINITY; 2], [Real::NEG_INFINITY; 2]);
        }
    }
    let s = sigma(&amp);
    println!("awake stack: sigma {s:+.4}/s, amplitudes {amp:?}, hash {:#018x}", state_hash(&w));
    assert!(w.events.is_empty() || amp.iter().all(|x| x.is_finite()));
    assert!(s < -0.001, "the awake stack does not decay: sigma {s:+.4} per second");
    assert!(amp[amp.len() - 1] < amp[6], "last window {:.3e} m is not below the 60 s window {:.3e} m", amp[amp.len() - 1], amp[6]);
}

#[test]
#[cfg_attr(debug_assertions, ignore = "slow in debug; run with cargo test --release")]
fn pinned_wing_decays() {
    let (mut w, mut twin) = (world_of(&records(WING)), world_of(&records(WING)));
    let n = w.node_count() as usize;
    let mut far: Real = -1.0;
    let mut tip = 0;
    for i in 0..n {
        let d = (w.pos[i].x * w.pos[i].x + w.pos[i].z * w.pos[i].z).sqrt();
        if w.inv_mass[i] != 0.0 && d > far {
            far = d;
            tip = i;
        }
    }
    let tips: Vec<u32> =
        (0..n as u32).filter(|&i| w.inv_mass[i as usize] != 0.0 && (w.pos[i as usize].x.powi(2) + w.pos[i as usize].z.powi(2)).sqrt() > far - 0.6).collect();
    const PULSE: usize = 4;
    let mut amp: Vec<Real> = Vec::new();
    let mut peak: Real = 0.0;
    for s in 0..180 * 60 {
        if s < PULSE {
            let shape = (beam_core::maths::PI * (s as Real + 0.5) / PULSE as Real).sin();
            for &i in &tips {
                let f = 3e3 * shape / tips.len() as Real;
                apply(&mut w, &[cmd(CMD_ADD_FORCE, i, 0, &[0.0, f, 0.0])]);
            }
        }
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        step_with_rule(&mut twin, SubstepRule::DEFAULT);
        assert!(w.events.is_empty(), "the pluck yielded a beam");
        peak = peak.max((w.pos[tip].y - twin.pos[tip].y).abs());
        if (s + 1) % WINDOW == 0 {
            amp.push(peak);
            peak = 0.0;
        }
    }
    println!("pinned wing: tip amplitude per 10 s window {amp:?}");
    for k in 1..amp.len() {
        assert!(amp[k] <= 1.05 * amp[k - 1] + 1e-6, "the wing's ring grows from window {} ({:.3e}) to {k} ({:.3e})", k - 1, amp[k - 1], amp[k]);
    }
    assert!(amp[amp.len() - 1] < 0.5 * amp[0], "the wing barely decays: {:.3e} to {:.3e}", amp[0], amp[amp.len() - 1]);
}
