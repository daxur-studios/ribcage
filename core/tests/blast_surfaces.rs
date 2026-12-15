//! Plan 022, phase 22.2: a blast against surfaces. A plate square on to the blast takes
//! `I · A` along its normal away from the centre, one at 60° half that, one edge on nothing; a
//! one-sided plate takes nothing from behind; a plate that is not deployed takes nothing; the
//! impulse is split over the plate's nodes by weight; and the blast row's total is the momentum
//! the nodes gained. Each case runs until the blast's front has passed (phase 22.2b).

use beam_core::aero::{AERO_PLATE, BLAST_ONE_SIDED};
use beam_core::blast::scaled_impulse;
use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::world::World;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

const MASS: Real = 1000.0;
const AREA: Real = 4.0;
const YIELD: Real = 8.0;
const DIST: Real = 5.0;

/// Four free nodes on a 2 m square in the `z = 0` plane around the origin, and, with `plate`, a
/// plate on them with node weights `weights`, frame normal `+z`, deployed `deploy`, one-sided or
/// not. In a vacuum: the front takes several steps to pass, and the plate's drag in those steps
/// is not the blast's.
fn square(plate: bool, weights: [Real; 4], deploy: Real, one_sided: bool) -> World {
    let mut w = World::new();
    let corners = [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]];
    let mut cmds = vec![rec(CMD_SET_AIR, 0, 0, [0.0, 0.0, 0.0, 0.0, 0.0, 340.0])];
    cmds.extend(corners.iter().map(|c| rec(CMD_ADD_NODE, 0, 0, [c[0], c[1], 0.0, 1.0 / MASS, 0.1, 0.0])));
    if plate {
        let side = if one_sided { BLAST_ONE_SIDED } else { 0.0 };
        cmds.push(rec(CMD_ADD_AERO_ELEMENT, AERO_PLATE, 0, [AREA, 0.0, side, 0.0, 0.0, 0.0]));
        for (n, &wt) in weights.iter().enumerate() {
            cmds.push(rec(CMD_ADD_AERO_NODE, 0, n as u32, [wt, 0.0, 0.0, 0.0, 0.0, 0.0]));
        }
        // (n1 − n0) × (n3 − n0) = (2, 0, 0) × (0, 2, 0): +z.
        cmds.push(rec(CMD_SET_AERO_FRAME, 0, 0, [1.0, 0.0, 3.0, 0.0, 0.0, 0.0]));
        cmds.push(rec(CMD_SET_AERO_DEFLECTION, 0, 0, [deploy, 0.0, 0.0, 0.0, 0.0, 0.0]));
    }
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    w
}

/// The momentum each node gains from a blast at `centre`, the plate's share alone: the same blast
/// on the same nodes without the plate is taken away. Also the blast row's total, from the front's
/// last step.
fn plate_share(weights: [Real; 4], deploy: Real, one_sided: bool, centre: Vec3) -> ([Vec3; 4], Vec3, Vec3) {
    let mut with = square(true, weights, deploy, one_sided);
    let mut bare = square(false, weights, deploy, one_sided);
    let mut calm = square(true, weights, deploy, one_sided);
    let b = rec(CMD_BLAST, u32::MAX, 0, [centre.x, centre.y, centre.z, YIELD, 100.0, 0.0]);
    apply(&mut with, &[b]);
    apply(&mut bare, &[b]);
    let mut row = Vec::new();
    while row.is_empty() || !with.blast.fronts.is_empty() {
        step(&mut with);
        step(&mut bare);
        step(&mut calm);
        row = with.blast.last.clone();
        assert!(with.step_count < 1000, "the front passes");
    }
    assert!(bare.blast.fronts.is_empty());
    let mut out = [Vec3::ZERO; 4];
    let mut gained = Vec3::ZERO;
    for i in 0..4 {
        out[i] = (with.vel[i] - bare.vel[i]) * MASS;
        gained = gained + (with.vel[i] - calm.vel[i]) * MASS;
    }
    (out, gained, Vec3::new(row[8], row[9], row[10]))
}

fn sum(v: [Vec3; 4]) -> Vec3 {
    v.iter().fold(Vec3::ZERO, |a, &b| a + b)
}

/// The law's impulse on area `a` at distance `r`.
fn law(r: Real, a: Real) -> Real {
    let w3 = YIELD.cbrt();
    w3 * scaled_impulse(r / w3) * a
}

fn close(a: Vec3, b: Vec3, what: &str) {
    let scale = b.length().max(1.0);
    assert!((a - b).length() <= 1e-9 * scale, "{what}: {a:?} vs {b:?}");
}

#[test]
fn square_on_sixty_degrees_and_edge_on() {
    let even = [1.0; 4];
    // Square on from −z: the whole area, along +z.
    let (n, gained, row) = plate_share(even, 1.0, false, Vec3::new(0.0, 0.0, -DIST));
    close(sum(n), Vec3::new(0.0, 0.0, law(DIST, AREA)), "square on");
    for k in 0..4 {
        close(n[k], sum(n) * 0.25, "an even split");
    }
    close(row, gained, "the row is the momentum gained");
    // From +z, two-sided: the same, along −z.
    let (n, _, _) = plate_share(even, 1.0, false, Vec3::new(0.0, 0.0, DIST));
    close(sum(n), Vec3::new(0.0, 0.0, -law(DIST, AREA)), "square on from the other side");
    // At 60° off the normal: half the area.
    let (s, c) = ((60.0 as Real).to_radians().sin(), (60.0 as Real).to_radians().cos());
    let (n, _, _) = plate_share(even, 1.0, false, Vec3::new(DIST * s, 0.0, -DIST * c));
    let got = sum(n);
    assert!(got.x.abs() < 1e-9 && got.y.abs() < 1e-9, "along the normal only: {got:?}");
    assert!((got.z / law(DIST, AREA) - c).abs() < 1e-9, "60°: {} of the square-on impulse", got.z / law(DIST, AREA));
    // Edge on: nothing.
    let (n, _, _) = plate_share(even, 1.0, false, Vec3::new(DIST, 0.0, 0.0));
    close(sum(n), Vec3::ZERO, "edge on");
}

#[test]
fn one_sided_deploy_and_weights() {
    let even = [1.0; 4];
    // One-sided, normal +z: takes the blast from +z (its outer face), not from −z.
    let (n, _, _) = plate_share(even, 1.0, true, Vec3::new(0.0, 0.0, DIST));
    close(sum(n), Vec3::new(0.0, 0.0, -law(DIST, AREA)), "one-sided, outer face");
    let (n, _, _) = plate_share(even, 1.0, true, Vec3::new(0.0, 0.0, -DIST));
    close(sum(n), Vec3::ZERO, "one-sided, from behind");
    // Not deployed: nothing; half deployed: half the area.
    let (n, _, _) = plate_share(even, 0.0, false, Vec3::new(0.0, 0.0, -DIST));
    close(sum(n), Vec3::ZERO, "not deployed");
    let (n, _, _) = plate_share(even, 0.5, false, Vec3::new(0.0, 0.0, -DIST));
    close(sum(n), Vec3::new(0.0, 0.0, law(DIST, 0.5 * AREA)), "half deployed");
    // Weights 1, 1, 1, 3: the weighted point is (−1/3, 1/3, 0); the distance and the facing are
    // taken there, and the impulse is split 1/6, 1/6, 1/6, 1/2.
    let weights = [1.0, 1.0, 1.0, 3.0];
    let centre = Vec3::new(0.0, 0.0, -DIST);
    let (n, gained, row) = plate_share(weights, 1.0, false, centre);
    let p = Vec3::new(-1.0, 1.0, 0.0) * (1.0 / 3.0);
    let d = p - centre;
    let r = d.length();
    let want = law(r, AREA) * (d.z / r);
    close(sum(n), Vec3::new(0.0, 0.0, want), "weighted point");
    for k in 0..4 {
        close(n[k], Vec3::new(0.0, 0.0, want * weights[k] / 6.0), "split by weight");
    }
    close(row, gained, "the row is the momentum gained");
}
