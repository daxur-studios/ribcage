//! Phase 6.5: plates and control deflection.
//!
//! The plate coefficient against its formula (0, 10, 45 and 90 degrees), the plate force on its own
//! nodes, the deploy fraction, a strip's deflection set through the new command, a deflection
//! mid-run acting from the next step, bad records and the hash.

use beam_core::aero::{
    apply_aero, plate_cn, plate_force, strip_coefficients, Plate, Strip, AERO_PLATE, AERO_STATION, AERO_STRIP,
};
use beam_core::command::{
    apply_commands, Command, CMD_ADD_AERO_ELEMENT, CMD_ADD_AERO_NODE, CMD_SET_AERO_DEFLECTION, CMD_SET_AERO_FRAME,
    CMD_SET_AIR,
};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{physics_hash, state_hash, step};
use beam_core::world::World;

const PI: Real = std::f64::consts::PI;
const NONE: Real = u32::MAX as Real;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn rel(a: Real, b: Real) -> Real {
    ((a - b) / b).abs()
}

#[test]
fn plate_cn_follows_its_formula() {
    for deg in [0.0_f64, 10.0, 45.0, 90.0] {
        let a = deg.to_radians();
        let want = 1.2 * a.sin() * (1.0 + 0.67 * a.cos());
        assert!((plate_cn(a) - want).abs() < 1e-12, "{deg} deg: {} against {want}", plate_cn(a));
    }
    assert_eq!(plate_cn(0.0), 0.0);
    assert!((plate_cn(PI / 2.0) - 1.2).abs() < 1e-12, "broadside");
    // Slope 2 at zero: 1.2 * (1 + 0.67) = 2.004.
    let eps = 1e-6;
    assert!((plate_cn(eps) / eps - 2.004).abs() < 1e-3);
}

#[test]
fn the_plate_force_is_normal_toward_downstream_plus_friction() {
    let n = Vec3::new(0.0, 1.0, 0.0);
    let (rho, area, cf) = (1.2, 3.0, 0.01);
    let c = Plate { area, cf };
    for deg in [0.0_f64, 10.0, 45.0, 90.0] {
        let a = deg.to_radians();
        for flip in [1.0, -1.0] {
            // The air moves along +x (tangential) and towards the plate side `flip`.
            let u = Vec3::new(30.0 * a.cos(), -flip * 30.0 * a.sin(), 0.0);
            let f = plate_force(&c, n, u, rho, 1.0);
            let q = 0.5 * rho * 900.0;
            let want_n = q * area * 1.2 * a.sin() * (1.0 + 0.67 * a.cos());
            // The normal part pushes the way the air goes (downstream), the same side as u.
            assert!((f.y * u.y.signum() - want_n).abs() < 1e-9 * (1.0 + want_n) || u.y == 0.0, "{deg} {flip}: {f:?}");
            if u.y == 0.0 {
                assert_eq!(f.y, 0.0);
            }
            // Friction along the plate in the flow direction.
            let ut = 30.0 * a.cos();
            let want_f = 0.5 * rho * ut * ut * area * cf;
            assert!((f.x - want_f).abs() < 1e-9 * (1.0 + want_f), "{deg}: friction {} against {want_f}", f.x);
        }
    }
    // Broadside: 1.2 q A.
    let f = plate_force(&c, n, Vec3::new(0.0, -20.0, 0.0), 1.0, 1.0);
    assert!((f.y + 0.5 * 400.0 * area * 1.2).abs() < 1e-9 && f.x == 0.0, "{f:?}");
}

#[test]
fn the_deploy_fraction_scales_the_area() {
    let c = Plate { area: 2.0, cf: 0.01 };
    let n = Vec3::new(0.0, 1.0, 0.0);
    let u = Vec3::new(10.0, -20.0, 0.0);
    let full = plate_force(&c, n, u, 1.2, 1.0);
    let half = plate_force(&c, n, u, 1.2, 0.5);
    assert!((half - full * 0.5).length() < 1e-12 * full.length());
    assert_eq!(plate_force(&c, n, u, 1.2, 0.0), Vec3::ZERO);
    // Past the range clamps (the command rejects it first).
    assert_eq!(plate_force(&c, n, u, 1.2, 3.0), full);
    assert_eq!(plate_force(&c, n, u, 1.2, -1.0), Vec3::ZERO);
}

/// A plate on four nodes at rest: edge A along +x from n0 to n1 and edge B along +z from n2 to n3,
/// so the normal is `x cross z = -y`. The plate's own nodes are n0 and n1, half the weight each.
fn plate_world(coef: [Real; 6], wind: Vec3) -> World {
    let mut w = World::new();
    let p = [
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(0.5, 0.0, 0.0),
        Vec3::new(0.5, 0.0, 2.0),
    ];
    let n: Vec<u32> = p.iter().map(|&q| w.add_node(q, 1.0, 0.05).index).collect();
    let mut r = Vec::new();
    apply_commands(
        &mut w,
        &[
            rec(CMD_SET_AIR, 0, 0, [1.225, 0.0, wind.x, wind.y, wind.z, 340.0]),
            rec(CMD_ADD_AERO_ELEMENT, AERO_PLATE, 0, coef),
            rec(CMD_ADD_AERO_NODE, 0, n[0], [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_ADD_AERO_NODE, 0, n[1], [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, n[2] as Real, n[3] as Real, 0.0, 0.0, 0.0]),
        ],
        &mut r,
    );
    assert!(r.iter().all(|&x| x != u32::MAX), "{r:?}");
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
fn a_plate_on_its_nodes_gives_the_formula_force_and_deploys_through_the_command() {
    let coef = [4.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    // Air velocity (0, +20, 0): coming from below, hitting the -y side, so the force is +y.
    let mut w = plate_world(coef, Vec3::new(0.0, 20.0, 0.0));
    // Folded flat (deflection starts at zero): no force.
    apply_aero(&mut w);
    assert_eq!(total_env(&w), Vec3::ZERO);
    let mut r = Vec::new();
    apply_commands(&mut w, &[rec(CMD_SET_AERO_DEFLECTION, 0, 0, [0.5, 0.0, 0.0, 0.0, 0.0, 0.0])], &mut r);
    assert_eq!(r, [1]);
    for f in w.env_force.iter_mut() {
        *f = Vec3::ZERO;
    }
    apply_aero(&mut w);
    let want = 0.5 * 1.225 * 400.0 * 4.0 * 0.5 * 1.2;
    let got = total_env(&w);
    assert!(rel(got.y, want) < 1e-9 && got.x == 0.0 && got.z == 0.0, "{got:?} against {want}");
    // Split over the two nodes by weight, nothing on the others.
    assert!((w.env_force[0] - w.env_force[1]).length() < 1e-12 * want);
    assert_eq!(w.env_force[2], Vec3::ZERO);
}

/// A strip as in `aero_strip.rs`: chord along +x, span along +z, the first element.
fn strip_world(wind: Vec3, tau: Real) -> World {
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
            rec(CMD_SET_AIR, 0, 0, [1.225, 0.0, wind.x, wind.y, wind.z, 1.0e12]),
            rec(CMD_ADD_AERO_ELEMENT, AERO_STRIP, 0, [2.0, 6.0, 0.02, tau, 0.0, 0.0]),
            rec(CMD_ADD_AERO_NODE, 0, n[0], [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_ADD_AERO_NODE, 0, n[1], [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),
            rec(CMD_SET_AERO_FRAME, 0, n[0], [n[1] as Real, n[2] as Real, n[3] as Real, 0.0, 0.0, 0.0]),
        ],
        &mut r,
    );
    assert!(r.iter().all(|&x| x != u32::MAX), "{r:?}");
    w
}

#[test]
fn a_strip_deflection_command_shifts_alpha_by_tau_delta_and_lift_by_the_slope() {
    let (v, tau, delta) = (40.0, 0.5, 0.1);
    let wind = Vec3::new(-v, 0.0, 0.0);
    let mut w = strip_world(wind, tau);
    let mut r = Vec::new();
    apply_commands(&mut w, &[rec(CMD_SET_AERO_DEFLECTION, 0, 0, [delta, 0.0, 0.0, 0.0, 0.0, 0.0])], &mut r);
    assert_eq!(r, [1]);
    apply_aero(&mut w);
    let f = total_env(&w);
    let strip = Strip { s: 2.0, aspect: 6.0, cd0: 0.02, tau, cf: 0.0 };
    let (cl, cd) = strip_coefficients(&strip, tau * delta, 0.0);
    let q = 0.5 * 1.225 * v * v;
    // The air runs along -x. Lift is span x u_p = z x (-x) = -y for a positive angle (a positive
    // deflection turns the strip's lift toward -y here); drag is along the stream, toward -x.
    assert!(rel(-f.y, q * 2.0 * cl) < 1e-9, "lift {} against {}", -f.y, q * 2.0 * cl);
    assert!(rel(-f.x, q * 2.0 * cd) < 1e-9, "drag {} against {}", -f.x, q * 2.0 * cd);
    // Linear below stall: the lift ratio against a larger deflection is the ratio of the angles.
    let mut w2 = strip_world(wind, tau);
    apply_commands(&mut w2, &[rec(CMD_SET_AERO_DEFLECTION, 0, 0, [2.0 * delta, 0.0, 0.0, 0.0, 0.0, 0.0])], &mut r);
    apply_aero(&mut w2);
    assert!(rel(total_env(&w2).y, 2.0 * f.y) < 1e-9);
}

#[test]
fn a_deflection_mid_run_acts_from_the_next_step_and_replays_to_the_same_hash() {
    let run = |with_command: bool| {
        let mut w = strip_world(Vec3::new(-40.0, 0.0, 0.0), 0.5);
        let mut r = Vec::new();
        for s in 0..120 {
            if s == 60 && with_command {
                apply_commands(&mut w, &[rec(CMD_SET_AERO_DEFLECTION, 0, 0, [0.2, 0.0, 0.0, 0.0, 0.0, 0.0])], &mut r);
                assert_eq!(r[0], 1);
            }
            step(&mut w);
        }
        (state_hash(&w), physics_hash(&w))
    };
    assert_eq!(run(true), run(true));
    assert_ne!(run(true).0, run(false).0);
    println!("deflection run hash {:#018x}", run(true).0);
    // Before the command the two runs are identical: step 59 is the same in both.
    let mut a = strip_world(Vec3::new(-40.0, 0.0, 0.0), 0.5);
    let mut b = strip_world(Vec3::new(-40.0, 0.0, 0.0), 0.5);
    for _ in 0..60 {
        step(&mut a);
        step(&mut b);
    }
    assert_eq!(state_hash(&a), state_hash(&b));
    // The command lands between steps and the very next step already carries it.
    let mut r = Vec::new();
    apply_commands(&mut a, &[rec(CMD_SET_AERO_DEFLECTION, 0, 0, [0.2, 0.0, 0.0, 0.0, 0.0, 0.0])], &mut r);
    assert_eq!(state_hash(&a) != state_hash(&b), true, "the deflection is hashed at once");
    step(&mut a);
    step(&mut b);
    assert_ne!(a.vel[0].y, b.vel[0].y, "the next step carries the new deflection");
}

#[test]
fn bad_deflection_records_are_rejected_and_the_rest_of_the_batch_applies() {
    let mut w = World::new();
    let n: Vec<u32> = (0..4).map(|i| w.add_node(Vec3::new(i as Real, 0.0, 0.0), 1.0, 0.05).index).collect();
    let mut r = Vec::new();
    apply_commands(
        &mut w,
        &[
            rec(CMD_ADD_AERO_ELEMENT, AERO_STATION, 0, [1.0, 0.8, 0.0, 1.0, 0.0, 0.0]), // 0: station
            rec(CMD_ADD_AERO_ELEMENT, AERO_STRIP, 0, [2.0, 6.0, 0.02, 0.5, 0.0, 0.0]), //  1: strip
            rec(CMD_ADD_AERO_ELEMENT, AERO_PLATE, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]), //   2: plate
            rec(CMD_SET_AERO_DEFLECTION, 0, 0, [0.1, 0.0, 0.0, 0.0, 0.0, 0.0]), // station: rejected
            rec(CMD_SET_AERO_DEFLECTION, 9, 0, [0.1, 0.0, 0.0, 0.0, 0.0, 0.0]), // unknown element
            rec(CMD_SET_AERO_DEFLECTION, 1, 0, [Real::NAN, 0.0, 0.0, 0.0, 0.0, 0.0]), // NaN
            rec(CMD_SET_AERO_DEFLECTION, 1, 0, [Real::INFINITY, 0.0, 0.0, 0.0, 0.0, 0.0]), // infinite
            rec(CMD_SET_AERO_DEFLECTION, 2, 0, [1.5, 0.0, 0.0, 0.0, 0.0, 0.0]), // plate above 1
            rec(CMD_SET_AERO_DEFLECTION, 2, 0, [-0.1, 0.0, 0.0, 0.0, 0.0, 0.0]), // plate below 0
            rec(CMD_SET_AERO_DEFLECTION, 1, 0, [-0.3, 0.0, 0.0, 0.0, 0.0, 0.0]), // good (strip, negative ok)
            rec(CMD_SET_AERO_DEFLECTION, 2, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]), // good (plate)
        ],
        &mut r,
    );
    let rej = u32::MAX;
    assert_eq!(r[3..], [rej, rej, rej, rej, rej, rej, 1, 1], "{r:?}");
    assert_eq!(w.aero_el.deflection, [0.0, -0.3, 1.0]);
    // A plate frame needs all four nodes, the second pair distinct.
    apply_commands(
        &mut w,
        &[
            rec(CMD_SET_AERO_FRAME, 2, n[0], [n[1] as Real, NONE, NONE, 0.0, 0.0, 0.0]),
            rec(CMD_SET_AERO_FRAME, 2, n[0], [n[1] as Real, n[2] as Real, n[2] as Real, 0.0, 0.0, 0.0]),
            rec(CMD_SET_AERO_FRAME, 2, n[0], [n[1] as Real, n[2] as Real, n[3] as Real, 0.0, 0.0, 0.0]),
        ],
        &mut r,
    );
    assert_eq!(r, [rej, rej, 1]);
}
