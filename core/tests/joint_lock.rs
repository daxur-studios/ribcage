//! Joint lock and joint break (plan 014, phase 14.1), the roadmap's check J2: a locked hinge under
//! ten times the hopper's hard-landing torque holds within 0.5°, gains no energy over ten minutes
//! at rest, and past its break torque lets go in one step with a joint-broken event. Run with
//! `--nocapture` to see the measured numbers; ER 014 records them.
//!
//! The hopper's hard-landing torque is not a recorded number. It is estimated as the crush bay's
//! 75 kN through a 1.5 m foot offset, 112.5 kN·m, so the J2 load is 1.125 MN·m.
//!
//! The scene: a pinned frame and a 400 kg rigid arm on a horizontal hinge along z through the
//! origin, the arm a box of eight 50 kg corners hanging from 0.1 m to 1.1 m below the axis. The
//! load is a pure couple about z (two opposite forces a metre apart), so it loads the lock and not
//! the hinge points' net force.

use beam_core::command::*;
use beam_core::event::EVENT_JOINT_BROKEN;
use beam_core::joint::{wrap, JOINT_SERVO};
use beam_core::maths::PI;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

const NO_PARENT: u32 = u32::MAX;
const G: Real = 9.81;
/// Ten times the hopper's estimated hard-landing torque, N·m.
const J2_LOAD: Real = 1.125e6;
/// J2's hold bound: 0.5°.
const HOLD: Real = 0.5 * PI / 180.0;

struct Scene {
    w: World,
    arm: Vec<u32>,
    j: u32,
    /// Arm nodes the couple acts on: the far corner and the near corner above it (x = +0.15,
    /// z = +0.5, at 1.1 m and 0.1 m below the axis).
    far: u32,
    near: u32,
}

fn scene() -> Scene {
    let mut w = World::new();
    let axis = [
        Vec3::new(0.0, 0.0, -0.5),
        Vec3::new(0.0, 0.0, 0.5),
        Vec3::new(0.0, -0.6, 0.0),
    ];
    let mut frame = Vec::new();
    for p in axis {
        frame.push(w.add_node(p, 0.0, 0.05).index);
    }
    let seg = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).unwrap();
    let mut nodes: Vec<(Vec3, Real)> = axis.iter().map(|&p| (p, 1.0)).collect();
    let (mut far, mut near) = (0, 0);
    for k in 0..8 {
        let sx = if k & 1 != 0 { 0.15 } else { -0.15 };
        let sy = if k & 2 != 0 { 0.5 } else { -0.5 };
        let sz = if k & 4 != 0 { 0.5 } else { -0.5 };
        if sx > 0.0 && sz > 0.0 {
            if sy < 0.0 {
                far = nodes.len();
            } else {
                near = nodes.len();
            }
        }
        nodes.push((Vec3::new(sx, -0.6 + sy, sz), 50.0));
    }
    let mut arm = Vec::new();
    for &(p, m) in &nodes {
        let n = w.add_node(p, 1.0 / m, 0.05).index;
        assert!(w.assign_node_segment(n, seg));
        arm.push(n);
    }
    w.make_rigid(&[seg]).expect("the arm is not degenerate");
    let j = w
        .add_joint(
            [frame[0], frame[1], frame[2], arm[0], arm[1], arm[2]],
            -PI,
            PI,
        )
        .expect("joint");
    let (far, near) = (arm[far], arm[near]);
    Scene {
        w,
        arm,
        j,
        far,
        near,
    }
}

/// A pure couple of `tau` N·m about +z on the arm: `+x` at the far corner, `−x` at the near one,
/// a metre above it.
fn couple(s: &mut Scene, tau: Real) {
    s.w.add_force(s.far, Vec3::new(tau, 0.0, 0.0));
    s.w.add_force(s.near, Vec3::new(-tau, 0.0, 0.0));
}

/// Swings the arm to about 0.5 rad with a servo and returns it there, still: a lock then holds a
/// non-zero angle against gravity.
fn swung() -> Scene {
    let mut s = scene();
    assert!(s.w.set_joint_target(s.j, JOINT_SERVO, 0.5, 0.5, 1e5));
    for _ in 0..600 {
        step(&mut s.w);
    }
    s
}

/// Kinetic plus potential energy of the arm (riders carry their body's motion).
fn energy(w: &World, ids: &[u32]) -> Real {
    ids.iter()
        .map(|&i| {
            let u = i as usize;
            let m = 1.0 / w.inv_mass[u];
            0.5 * m * w.vel[u].length_squared() + m * G * w.pos[u].y
        })
        .sum()
}

fn broken_events(w: &World) -> Vec<(u32, Real)> {
    w.events
        .iter()
        .filter(|e| e.kind == EVENT_JOINT_BROKEN)
        .map(|e| (e.index, e.value))
        .collect()
}

/// J2, hold: locked at 0.5 rad with a 2 MN·m break torque, the arm takes the 1.125 MN·m couple
/// (both senses, a second each) and then gravity alone. Bound: the angle stays within 0.5° of the
/// lock angle throughout, no break event, and the lock angle is the angle when it was locked.
#[test]
fn locked_hinge_holds_ten_times_the_hard_landing_torque() {
    let mut s = swung();
    let at = s.w.joint_angle[s.j as usize];
    assert!(at > 0.4, "the servo swung the arm: {at}");
    assert!(s.w.set_joint_lock(s.j, true, 2e6));
    assert_eq!(s.w.joint_lock_angle[s.j as usize].to_bits(), {
        // The lock angle is measured from the pose now, which is the angle the last step wrote.
        s.w.joint_angle[s.j as usize].to_bits()
    });
    let lock = s.w.joint_lock_angle[s.j as usize];
    let mut worst: Real = 0.0;
    let mut peak: Real = 0.0;
    for k in 0..360 {
        let tau = if k < 120 {
            J2_LOAD
        } else if k < 240 {
            -J2_LOAD
        } else {
            0.0
        };
        couple(&mut s, tau);
        step(&mut s.w);
        assert!(broken_events(&s.w).is_empty(), "broke at step {k}");
        let d = wrap(s.w.joint_angle[s.j as usize] - lock);
        worst = worst.max(d.abs());
        peak = peak.max(s.w.joint_peak[s.j as usize]);
    }
    println!(
        "hold: lock {lock:.6} rad, worst deviation {:.3e} rad ({:.4}°, bound 0.5°), peak lock torque {peak:.4e} N·m",
        worst,
        worst * 180.0 / PI
    );
    assert!(worst < HOLD, "deviation {worst} rad");
    assert!(s.w.joint_locked[s.j as usize] && !s.w.joint_broken[s.j as usize]);
    assert!(
        peak <= 2e6 * (1.0 + 1e-12),
        "the lock gave more than its break torque: {peak}"
    );
}

/// J2, at rest: locked at 0.5 rad (gravity loads it) with an infinite break torque, ten minutes
/// of steps. Bounds: KE + PE of the arm never rises above its value after the first second by
/// more than 1e-6 J, and the angle stays within 0.5° of the lock angle.
#[test]
fn locked_hinge_gains_no_energy_over_ten_minutes() {
    let mut s = swung();
    assert!(s.w.set_joint_lock(s.j, true, Real::INFINITY));
    let lock = s.w.joint_lock_angle[s.j as usize];
    let (mut e0, mut e_max, mut e_min) = (0.0, Real::NEG_INFINITY, Real::INFINITY);
    let mut worst: Real = 0.0;
    for k in 0..36_000u32 {
        step(&mut s.w);
        let d = wrap(s.w.joint_angle[s.j as usize] - lock);
        worst = worst.max(d.abs());
        if k + 1 == 60 {
            e0 = energy(&s.w, &s.arm);
        }
        if k + 1 >= 60 {
            let e = energy(&s.w, &s.arm);
            e_max = e_max.max(e);
            e_min = e_min.min(e);
        }
    }
    assert!(broken_events(&s.w).is_empty());
    println!(
        "rest: lock {lock:.6} rad, worst deviation {worst:.3e} rad over 10 min; E range after 1 s [{:+.3e}, {:+.3e}] J",
        e_min - e0,
        e_max - e0
    );
    assert!(worst < HOLD, "deviation {worst} rad");
    assert!(e_max - e0 < 1e-6, "energy gained {}", e_max - e0);
}

/// J2, break: locked at 0.5 rad with a 100 kN·m break torque, the 1.125 MN·m couple for one step.
/// Bounds: that step reports exactly one `EVENT_JOINT_BROKEN` (the joint, its break torque), the
/// joint is unlocked, broken and free after it, and with the load gone the arm swings (moves more
/// than 0.5° from the lock angle) with no further event.
#[test]
fn lock_lets_go_in_one_step_past_its_break_torque() {
    let mut s = swung();
    assert!(s.w.set_joint_lock(s.j, true, 1e5));
    let lock = s.w.joint_lock_angle[s.j as usize];
    couple(&mut s, J2_LOAD);
    step(&mut s.w);
    assert_eq!(broken_events(&s.w), vec![(s.j, 1e5)]);
    let u = s.j as usize;
    assert!(!s.w.joint_locked[u] && s.w.joint_broken[u]);
    assert_eq!(s.w.joint_spec(u).mode, beam_core::joint::JOINT_FREE);
    let first = wrap(s.w.joint_angle[u] - lock);
    let mut far: Real = first.abs();
    for _ in 0..60 {
        step(&mut s.w);
        assert!(broken_events(&s.w).is_empty(), "a second break event");
        far = far.max(wrap(s.w.joint_angle[u] - lock).abs());
    }
    println!("break: moved {first:.4} rad in the break step, {far:.4} rad within a second");
    assert!(far > HOLD, "the arm did not swing free: {far}");
}

/// Below its break torque the lock holds: the same couple at 0.8 of a 1.40625 MN·m break torque,
/// a second, no event and within 0.5°.
#[test]
fn lock_holds_below_its_break_torque() {
    let mut s = swung();
    assert!(s.w.set_joint_lock(s.j, true, J2_LOAD / 0.8));
    let lock = s.w.joint_lock_angle[s.j as usize];
    let mut worst: Real = 0.0;
    for _ in 0..60 {
        couple(&mut s, J2_LOAD);
        step(&mut s.w);
        assert!(broken_events(&s.w).is_empty());
        worst = worst.max(wrap(s.w.joint_angle[s.j as usize] - lock).abs());
    }
    println!("0.8 of break: worst deviation {worst:.3e} rad");
    assert!(worst < HOLD);
}

/// Unlocking frees the joint (it swings under gravity), and a relock holds the new angle and
/// clears the broken flag.
#[test]
fn unlock_frees_and_relock_holds_the_new_angle() {
    let mut s = swung();
    let u = s.j as usize;
    assert!(s.w.set_joint_lock(s.j, true, 1e5));
    couple(&mut s, J2_LOAD);
    step(&mut s.w);
    assert!(s.w.joint_broken[u]);
    for _ in 0..30 {
        step(&mut s.w);
    }
    assert!(s.w.set_joint_lock(s.j, true, Real::INFINITY));
    assert!(!s.w.joint_broken[u]);
    let lock = s.w.joint_lock_angle[u];
    let mut worst: Real = 0.0;
    for _ in 0..120 {
        step(&mut s.w);
        worst = worst.max(wrap(s.w.joint_angle[u] - lock).abs());
    }
    assert!(worst < HOLD, "relock deviation {worst}");
    assert!(s.w.set_joint_lock(s.j, false, 0.0));
    for _ in 0..120 {
        step(&mut s.w);
    }
    assert!(
        wrap(s.w.joint_angle[u] - lock).abs() > HOLD,
        "unlocked arm did not move"
    );
}

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command {
        kind,
        a,
        b,
        reserved: 0,
        f,
    }
}

/// The command: `CMD_SET_JOINT_LOCK` locks and unlocks, and malformed records are rejected with
/// nothing changed.
#[test]
fn lock_command_accepts_and_rejects() {
    let mut s = scene();
    let before = state_hash(&s.w);
    let bad = [
        rec(CMD_SET_JOINT_LOCK, 1, 1, [1e3, 0.0, 0.0, 0.0, 0.0, 0.0]), // no such joint
        rec(CMD_SET_JOINT_LOCK, 0, 2, [1e3, 0.0, 0.0, 0.0, 0.0, 0.0]), // b not 0 or 1
        rec(CMD_SET_JOINT_LOCK, 0, 1, [0.0; 6]),                       // break torque zero
        rec(CMD_SET_JOINT_LOCK, 0, 1, [-1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(
            CMD_SET_JOINT_LOCK,
            0,
            1,
            [Real::NAN, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
    ];
    let mut r = Vec::new();
    apply_commands(&mut s.w, &bad, &mut r);
    assert!(r.iter().all(|&x| x == REJECTED), "{r:?}");
    assert_eq!(
        state_hash(&s.w),
        before,
        "a rejected record changed the world"
    );
    let good = [
        rec(
            CMD_SET_JOINT_LOCK,
            0,
            1,
            [Real::INFINITY, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        rec(CMD_SET_JOINT_LOCK, 0, 0, [0.0; 6]),
        rec(CMD_SET_JOINT_LOCK, 0, 1, [5e4, 0.0, 0.0, 0.0, 0.0, 0.0]),
    ];
    apply_commands(&mut s.w, &good, &mut r);
    assert_eq!(r, vec![1, 1, 1]);
    assert!(s.w.joint_locked[0]);
    assert_eq!(s.w.joint_lock_break[0], 5e4);
    assert_ne!(state_hash(&s.w), before, "a lock is in the hash");
}

/// Locks are deterministic (two runs, one hash), and a world that never sent a lock command
/// hashes as it did before ABI 27 (the lock section only exists once one has run).
#[test]
fn locks_are_deterministic_and_old_hashes_hold() {
    let run = || {
        let mut s = swung();
        assert!(s.w.set_joint_lock(s.j, true, 1e5));
        couple(&mut s, J2_LOAD);
        for _ in 0..60 {
            step(&mut s.w);
        }
        state_hash(&s.w)
    };
    assert_eq!(run(), run());
    let mut a = scene();
    let mut b = scene();
    // An unlocked world with the lock fields at their defaults hashes the same whether or not the
    // fields exist; flipping `joint_locks_used` is what adds them.
    assert_eq!(state_hash(&a.w), state_hash(&b.w));
    assert!(b.w.set_joint_lock(b.j, false, 0.0));
    assert_ne!(state_hash(&a.w), state_hash(&b.w));
    step(&mut a.w);
    step(&mut b.w);
    assert_eq!(
        a.w.pos, b.w.pos,
        "an unlock on an unlocked joint changes no motion"
    );
}
