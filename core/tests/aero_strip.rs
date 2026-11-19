//! Phase 6.4: wing strips.
//!
//! The strip coefficients against a table (angle of attack from -30 to 90 degrees, Mach 0, 0.5,
//! 0.7, 0.9), the induced drag, the cosine-squared rule of simple sweep, a strip on its own nodes
//! against the formula, twisting its leading edge, the Mach counter, bad records and the hash.

use beam_core::aero::{
    apply_aero, strip_coefficients, strip_force, Strip, AERO_STRIP, OSWALD, STALL_END, STALL_START,
};
use beam_core::command::{
    apply_commands, Command, CMD_ADD_AERO_ELEMENT, CMD_ADD_AERO_NODE, CMD_SET_AERO_FRAME, CMD_SET_AIR,
};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{physics_hash, state_hash, step};
use beam_core::world::World;

const PI: Real = std::f64::consts::PI;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn rel(a: Real, b: Real) -> Real {
    ((a - b) / b).abs()
}

const STRIP: Strip = Strip { s: 2.0, aspect: 6.0, cd0: 0.02, tau: 0.5, cf: 0.01 };
const NONE: Real = u32::MAX as Real;
const COEF: [Real; 6] = [2.0, 6.0, 0.02, 0.5, 0.01, 0.0];

fn slope(aspect: Real, mach: Real) -> Real {
    let m = mach.min(0.7);
    let beta = (1.0 - m * m).sqrt();
    2.0 * PI * aspect / (2.0 + (4.0 + aspect * aspect * beta * beta).sqrt())
}

#[test]
fn coefficients_follow_the_table() {
    for mach in [0.0, 0.5, 0.7, 0.9] {
        let a_slope = slope(STRIP.aspect, mach);
        let mut peak = (0.0, 0.0);
        for tenth in -300..=900 {
            let deg = tenth as Real * 0.1;
            let alpha = deg.to_radians();
            let (cl, cd) = strip_coefficients(&STRIP, alpha, mach);
            // Odd in alpha for lift, even for drag.
            let (cl2, cd2) = strip_coefficients(&STRIP, -alpha, mach);
            assert!((cl + cl2).abs() < 1e-12 && (cd - cd2).abs() < 1e-12, "symmetry at {deg}");
            if deg.abs() <= 14.0 {
                // Attached: linear lift, induced drag exactly C_L^2 / (pi e A).
                assert!((cl - a_slope * alpha).abs() < 1e-12, "linear at {deg} deg, M {mach}");
                let want = STRIP.cd0 + cl * cl / (PI * OSWALD * STRIP.aspect);
                assert!((cd - want).abs() < 1e-12, "induced drag at {deg} deg, M {mach}");
            }
            if deg >= 24.0 {
                // Flat plate.
                assert!((cl - 2.0 * alpha.sin() * alpha.cos()).abs() < 1e-12, "flat plate lift at {deg}");
                assert!((cd - (STRIP.cd0 + 2.0 * alpha.sin().powi(2))).abs() < 1e-12, "flat plate drag at {deg}");
            }
            if deg >= 0.0 && cl > peak.1 {
                peak = (deg, cl);
            }
        }
        assert!(
            peak.0 >= STALL_START.to_degrees() - 1e-9 && peak.0 <= STALL_END.to_degrees(),
            "peak at {} deg, M {mach}",
            peak.0
        );
        // Past the peak the lift falls to the flat-plate value, below the peak.
        let (cl30, _) = strip_coefficients(&STRIP, 30.0_f64.to_radians(), mach);
        assert!(cl30 < peak.1);
    }
}

#[test]
fn mach_is_held_above_0_7() {
    let a = strip_coefficients(&STRIP, 0.1, 0.7);
    for mach in [0.8, 0.9, 1.5] {
        assert_eq!(strip_coefficients(&STRIP, 0.1, mach), a);
    }
    // Below 0.7 Prandtl-Glauert steepens the slope.
    assert!(strip_coefficients(&STRIP, 0.1, 0.5).0 > strip_coefficients(&STRIP, 0.1, 0.0).0);
}

#[test]
fn sweep_gives_lift_from_cos_squared_of_q() {
    let (chord, span) = (Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0));
    let (v, rho, sound) = (60.0, 1.2, 1.0e12); // Mach near zero, so only q changes
    let alpha: Real = 0.1;
    let flat = Vec3::new(-v * alpha.cos(), -v * alpha.sin(), 0.0);
    let phi: Real = 30.0_f64.to_radians();
    // The chordwise stream is the flat one scaled by cos(phi), plus a spanwise part.
    let yawed = flat * phi.cos() + span * (v * phi.sin());
    let no_friction = Strip { cf: 0.0, ..STRIP };
    let f0 = strip_force(&no_friction, chord, span, flat, rho, sound, 0.0);
    let f1 = strip_force(&no_friction, chord, span, yawed, rho, sound, 0.0);
    assert!((f1 - f0 * (phi.cos() * phi.cos())).length() < 1e-9 * f0.length(), "{f1:?} against {f0:?}");
}

/// A strip on four nodes at rest: trailing edge, leading edge (chord along +x), span root and tip
/// (span along +z). The strip's own nodes are the trailing and leading edges, half the weight
/// each. Built through the commands, so the plumbing is covered.
fn strip_world(coef: [Real; 6], wind: Vec3, sound: Real) -> World {
    let mut w = World::new();
    let p = [
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(0.5, 0.0, 0.0),
        Vec3::new(0.5, 0.0, 5.0),
    ];
    let n: Vec<u32> = p.iter().map(|&q| w.add_node(q, 1.0, 0.05).index).collect();
    let mut r = Vec::new();
    apply_commands(
        &mut w,
        &[
            rec(CMD_SET_AIR, 0, 0, [1.225, 0.0, wind.x, wind.y, wind.z, sound]),
            rec(CMD_ADD_AERO_ELEMENT, AERO_STRIP, 0, coef),
            rec(CMD_ADD_AERO_NODE, 0, n[0], [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_ADD_AERO_NODE, 0, n[1], [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, n[2] as Real, n[3] as Real, 0.0, 0.0, 0.0]),
        ],
        &mut r,
    );
    assert_eq!(r[0], 1);
    assert_eq!(r[1], 0, "the first element has index 0");
    assert!(r[2..].iter().all(|&x| x == 1), "{r:?}");
    w
}

fn total_env(w: &World) -> Vec3 {
    let mut t = Vec3::ZERO;
    for f in &w.env_force {
        t = t + *f;
    }
    t
}

#[test]
fn a_flat_strip_in_a_stream_gives_the_formula_force() {
    let (v, sound) = (40.0, 340.0);
    let a: Real = 5.0_f64.to_radians();
    // The air velocity is V(-cos a, -sin a, 0): it comes from the front and a little from above.
    let wind = Vec3::new(-v * a.cos(), -v * a.sin(), 0.0);
    let mut w = strip_world(COEF, wind, sound);
    apply_aero(&mut w);
    let q = 0.5 * 1.225 * v * v;
    // n = chord x span = -y, and u.n = V sin a > 0, so alpha = +a.
    let cl = slope(6.0, v / sound) * a;
    let cd = 0.02 + cl * cl / (PI * OSWALD * 6.0);
    let lift_dir = Vec3::new(a.sin(), -a.cos(), 0.0);
    let drag_dir = Vec3::new(-a.cos(), -a.sin(), 0.0);
    let want = lift_dir * (q * 2.0 * cl) + drag_dir * (q * 2.0 * cd);
    let got = total_env(&w);
    assert!((got - want).length() < 1e-9 * want.length(), "{got:?} against {want:?}");
    // The force splits over the strip's two nodes by weight.
    assert!((w.env_force[0] - w.env_force[1]).length() < 1e-12 * want.length());
    assert_eq!(w.env_force[2], Vec3::ZERO);
}

#[test]
fn twisting_the_leading_edge_changes_alpha_by_the_twist() {
    let (v, sound) = (40.0, 1.0e12);
    let wind = Vec3::new(-v, 0.0, 0.0); // straight along the chord of the flat strip
    for deg in [-8.0_f64, 3.0, 8.0] {
        let t = deg.to_radians();
        let mut w = strip_world(COEF, wind, sound);
        // Rotate the leading-edge node about the span axis through the trailing edge.
        w.pos[1] = Vec3::new(t.cos(), t.sin(), 0.0);
        apply_aero(&mut w);
        let f = total_env(&w);
        // Perpendicular to the (unchanged) stream is lift: |F_perp| = q S slope |alpha|, |alpha| = |t|.
        let u_hat = wind * (1.0 / v);
        let perp = (f - u_hat * f.dot(u_hat)).length();
        let q = 0.5 * 1.225 * v * v;
        let want = q * 2.0 * slope(6.0, 0.0) * t.abs();
        assert!(rel(perp, want) < 1e-9, "{deg} deg: {perp} against {want}");
        // A leading edge raised (+y) turns the strip's nose up: the air hits the underside, which
        // is the +y side here, and the lift goes up.
        assert_eq!(f.y > 0.0, t > 0.0, "{deg} deg: {f:?}");
    }
}

#[test]
fn deflection_shifts_alpha_by_tau_times_it() {
    let (v, sound) = (40.0, 1.0e12);
    let wind = Vec3::new(-v, 0.0, 0.0);
    let mut w = strip_world(COEF, wind, sound);
    w.aero_el.deflection[0] = 0.1;
    apply_aero(&mut w);
    let f = total_env(&w);
    let q = 0.5 * 1.225 * v * v;
    let want = q * 2.0 * slope(6.0, 0.0) * (0.5 * 0.1);
    let u_hat = wind * (1.0 / v);
    let perp = (f - u_hat * f.dot(u_hat)).length();
    assert!(rel(perp, want) < 1e-9, "{perp} against {want}");
}

#[test]
fn spanwise_flow_gives_friction_only() {
    let mut w = strip_world(COEF, Vec3::new(0.0, 0.0, -30.0), 340.0);
    apply_aero(&mut w);
    let f = total_env(&w);
    let want = 0.5 * 1.225 * 30.0 * 30.0 * 2.0 * 0.01;
    // The air moves toward the root (-z), so the friction pushes along -z.
    assert!((f - Vec3::new(0.0, 0.0, -want)).length() < 1e-9 * want, "{f:?}");
}

#[test]
fn mach_above_0_85_is_counted() {
    for (v, count) in [(200.0, 0), (280.0, 0), (300.0, 1), (400.0, 1)] {
        let mut w = strip_world(COEF, Vec3::new(-v, 0.0, 0.0), 340.0);
        apply_aero(&mut w);
        assert_eq!(w.aero_mach_clamped, count, "{v} m/s");
    }
    // Reset every step.
    let mut w = strip_world(COEF, Vec3::new(-400.0, 0.0, 0.0), 340.0);
    step(&mut w);
    assert_eq!(w.aero_mach_clamped, 1);
    w.air.wind = Vec3::new(-10.0, 0.0, 0.0);
    step(&mut w);
    assert_eq!(w.aero_mach_clamped, 0);
}

#[test]
fn bad_strip_frames_are_rejected() {
    let mut w = World::new();
    let n: Vec<u32> = (0..5).map(|i| w.add_node(Vec3::new(i as Real, 0.0, 0.0), 1.0, 0.05).index).collect();
    let mut r = Vec::new();
    apply_commands(
        &mut w,
        &[
            rec(CMD_ADD_AERO_ELEMENT, AERO_STRIP, 0, COEF),
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, NONE, NONE, 0.0, 0.0, 0.0]), // two only
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, n[2] as Real, NONE, 0.0, 0.0, 0.0]), // three
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, n[2] as Real, n[2] as Real, 0.0, 0.0, 0.0]), // root = tip
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, n[2] as Real, n[3] as Real, 0.0, 0.0, 0.0]), // good
        ],
        &mut r,
    );
    assert_eq!(r[1..], [u32::MAX, u32::MAX, u32::MAX, 1]);
}

#[test]
fn the_same_run_twice_gives_the_same_hash() {
    let run = || {
        let mut w = strip_world(COEF, Vec3::new(-40.0, -3.0, 2.0), 340.0);
        for _ in 0..120 {
            step(&mut w);
        }
        (state_hash(&w), physics_hash(&w))
    };
    assert_eq!(run(), run());
}
