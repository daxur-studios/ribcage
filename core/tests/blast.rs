//! Plan 022, phase 22.1: the blast command. Free nodes at 30 distances take the impulse of the
//! frozen law (and that law is within 2% of the Kingery-Bulmash source it was fitted to); the
//! momentum the nodes gain is the impulse the blast row reports; the speed clip, pinned and far
//! nodes, refused records, the event, a save between the command and its step, the wake of a
//! sleeping craft, and a blast that reaches nothing leaving the world's hash as it was.

use beam_core::blast::{impulse_per_area, scaled_impulse, BLAST_ROW, COEF, WAKE_BLAST, Z_FLOOR, Z_MAX};
use beam_core::command::*;
use beam_core::event::{EVENT_EXPLOSION, EVENT_WAKE};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::sleep::WAKE_NEIGHBOUR;
use beam_core::world::World;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn blast(c: [Real; 3], yield_kg: Real, radius: Real) -> Command {
    rec(CMD_BLAST, u32::MAX, 0, [c[0], c[1], c[2], yield_kg, radius, 0.0])
}

const CENTRE: [Real; 3] = [0.0, 100.0, 0.0];
const YIELD: Real = 2.0;
const MASS: Real = 50.0;
const RADIUS: Real = 0.1;

/// Kingery-Bulmash positive-phase scaled impulse, hemispherical surface burst, in Swisdak's
/// (1994) metric pieces: `ln i_s = A + B L + C L² + D L³ + E L⁴`, `L = ln Z`, Pa·s/kg^(1/3). The
/// same table `scripts/fit-blast-law.mjs` fits; library maths is fine in a test.
fn source(z: f64) -> f64 {
    const P: [[f64; 7]; 4] = [
        [0.2, 0.96, 5.522, 1.117, 0.6, -0.292, -0.087],
        [0.96, 2.38, 5.465, -0.308, -1.464, 1.362, -0.432],
        [2.38, 33.7, 5.2749, -0.4677, -0.2499, 0.0588, -0.00554],
        [33.7, 158.3, 5.9825, -1.062, 0.0, 0.0, 0.0],
    ];
    let l = z.ln();
    let p = P.iter().find(|p| z >= p[0] && z < p[1]).expect("in the table");
    (p[2] + p[3] * l + p[4] * l * l + p[5] * l * l * l + p[6] * l * l * l * l).exp()
}

/// The frozen law with the library's `ln` and `exp`.
fn law_f64(z: f64) -> f64 {
    let l = z.max(Z_FLOOR).ln();
    COEF.iter().rev().fold(0.0, |p, &c| p * l + c).exp()
}

/// Thirty distances from the law's floor to just inside its reach, spread evenly in `ln r`, each
/// along its own direction so the nodes stay well apart.
fn spots() -> Vec<Vec3> {
    let w3 = YIELD.cbrt();
    let (lo, hi) = ((0.5 * w3).ln(), ((Z_MAX - 0.5) * w3).ln());
    (0..30)
        .map(|k| {
            let r = (lo + (hi - lo) * k as f64 / 29.0).exp();
            let (a, b) = (0.7 * k as f64, 0.3 + 0.11 * k as f64);
            let d = Vec3::new(a.cos() * b.sin(), b.cos(), a.sin() * b.sin());
            Vec3::new(CENTRE[0], CENTRE[1], CENTRE[2]) + d * r
        })
        .collect()
}

fn free_nodes(spots: &[Vec3]) -> World {
    let mut w = World::new();
    let cmds: Vec<Command> = spots.iter().map(|p| rec(CMD_ADD_NODE, 0, 0, [p.x, p.y, p.z, 1.0 / MASS, RADIUS, 0.0])).collect();
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    w
}

#[test]
fn the_frozen_law_is_within_two_percent_of_its_source() {
    let mut worst: f64 = 0.0;
    for k in 0..=4000 {
        let z = Z_FLOOR * (Z_MAX / Z_FLOOR).powf(k as f64 / 4000.0) * (1.0 - 1e-12);
        worst = worst.max((law_f64(z) / source(z.max(Z_FLOOR)) - 1.0).abs());
        // The core's own maths gives the same law to rounding.
        assert!((scaled_impulse(z) / law_f64(z) - 1.0).abs() < 1e-13, "Z {z}");
    }
    assert!(worst < 0.02, "worst {worst}");
    assert_eq!(scaled_impulse(Z_MAX * 1.001), 0.0);
    assert_eq!(scaled_impulse(0.1), scaled_impulse(Z_FLOOR));
}

/// Each node's momentum change over the step (against the same world stepped with no blast)
/// is the frozen law times its footprint, along the line from the centre; the sum is the row's.
#[test]
fn free_nodes_at_thirty_distances_take_the_law_and_the_row_adds_up() {
    let spots = spots();
    let mut w = free_nodes(&spots);
    let mut calm = free_nodes(&spots);
    let r = apply(&mut w, &[blast(CENTRE, YIELD, 1000.0)]);
    assert_eq!(r, vec![30], "every node reached");
    w.events.clear();
    step(&mut w);
    step(&mut calm);
    let c = Vec3::new(CENTRE[0], CENTRE[1], CENTRE[2]);
    let w3 = YIELD.cbrt();
    let area = std::f64::consts::PI * RADIUS * RADIUS;
    let mut sum = Vec3::ZERO;
    let mut worst: f64 = 0.0;
    for (i, p) in spots.iter().enumerate() {
        let dp = (w.vel[i] - calm.vel[i]) * MASS;
        let d = *p - c;
        let rr = d.length();
        let want = d * (w3 * law_f64(rr / w3) * area / rr);
        worst = worst.max((dp - want).length() / want.length());
        // Against the source too: the phase's observable.
        let z = (rr / w3).max(Z_FLOOR);
        let src = w3 * source(z) * area;
        assert!((dp.length() / src - 1.0).abs() < 0.02, "node {i} at Z {z}: {} vs source {src}", dp.length());
        sum = sum + dp;
    }
    assert!(worst < 1e-8, "against the frozen law: worst {worst:e}");
    let row = &w.blast.last;
    assert_eq!(row.len(), BLAST_ROW);
    assert_eq!(&row[0..6], &[CENTRE[0], CENTRE[1], CENTRE[2], YIELD, 1000.0, u32::MAX as Real]);
    assert_eq!((row[6], row[7]), (30.0, 0.0));
    let given = Vec3::new(row[8], row[9], row[10]);
    assert!((given - sum).length() <= 1e-9 * row[11], "row {given:?} vs nodes {sum:?}");
    let ev: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_EXPLOSION).collect();
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].index, ev[0].value, ev[0].step), (0, YIELD, 1));
    // The row lasts one step.
    step(&mut w);
    assert!(w.blast.last.is_empty());
}

#[test]
fn a_clip_a_pin_the_cut_off_and_bad_records() {
    let mut w = World::new();
    let cmds = [
        // Light node at the floor: its speed change is far past the clip.
        rec(CMD_ADD_NODE, 0, 0, [0.5, 100.0, 0.0, 1.0 / 0.01, RADIUS, 0.0]),
        // Pinned.
        rec(CMD_ADD_NODE, 0, 0, [0.0, 100.5, 0.0, 0.0, RADIUS, 0.0]),
        // Beyond the cut-off.
        rec(CMD_ADD_NODE, 0, 0, [0.0, 100.0, 5.0, 1.0 / MASS, RADIUS, 0.0]),
    ];
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    w.max_speed = 50.0;
    for bad in [
        blast([Real::NAN, 0.0, 0.0], 1.0, 1.0),
        blast(CENTRE, 0.0, 1.0),
        blast(CENTRE, -1.0, 1.0),
        blast(CENTRE, Real::INFINITY, 1.0),
        blast(CENTRE, 1.0, 0.0),
        blast(CENTRE, 1.0, Real::NAN),
    ] {
        assert_eq!(apply(&mut w, &[bad]), vec![REJECTED]);
    }
    assert!(w.blast.rows.is_empty() && w.blast.pending.is_empty(), "a refused record changes nothing");
    assert_eq!(apply(&mut w, &[blast(CENTRE, 1.0, 3.0)]), vec![1]);
    step(&mut w);
    assert_eq!(w.vel[1], Vec3::ZERO, "pinned");
    assert_eq!(w.blast.last[7], 1.0, "one clip");
    let v = w.vel[0];
    assert!((v.x - 50.0).abs() < 0.01 && v.z == 0.0, "clipped to the max speed along +x (gravity aside): {v:?}");
    assert!(w.vel[2].x == 0.0 && w.vel[2].z == 0.0, "beyond the cut-off");
}

/// A save between the command and its step carries the pending blast: both step to one hash and
/// one event list.
#[test]
fn a_save_between_the_command_and_its_step_keeps_the_blast() {
    let spots = spots();
    let mut w = free_nodes(&spots);
    apply(&mut w, &[blast(CENTRE, YIELD, 1000.0)]);
    let mut back = World::load(&w.save()).expect("load");
    step(&mut w);
    step(&mut back);
    assert_eq!(state_hash(&w), state_hash(&back));
    assert_eq!(w.events.len(), back.events.len());
    assert_eq!(w.blast.last, back.blast.last);
}

/// A blast that reaches no node leaves the motion as it was: same hash as a world with none.
#[test]
fn a_blast_that_reaches_nothing_hashes_as_no_blast() {
    let spots = spots();
    let mut w = free_nodes(&spots);
    let mut calm = free_nodes(&spots);
    assert_eq!(apply(&mut w, &[blast([0.0, -500.0, 0.0], YIELD, 1.0)]), vec![0]);
    for _ in 0..5 {
        step(&mut w);
        step(&mut calm);
    }
    assert_eq!(state_hash(&w), state_hash(&calm));
}

/// The sleep scene of `tests/sleep.rs` (a cube and a tetrahedron, one craft, a thruster on the
/// cube, sleeping on) asleep as one body; a blast beside the cube wakes the cube with
/// `WAKE_BLAST` and the tetrahedron, out of its reach, as the cube's neighbour.
#[test]
fn a_blast_wakes_a_sleeping_craft() {
    let beam = |a, b, rest| rec(CMD_ADD_BEAM, a, b, [rest, 1e-5, 20.0, 5.0, 10.0, 0.0]);
    let mut cmds = Vec::new();
    for k in 0..8u32 {
        let x = if k & 1 != 0 { 0.5 } else { -0.5 };
        let y = if k & 2 != 0 { 50.5 } else { 49.5 };
        let z = if k & 4 != 0 { 0.5 } else { -0.5 };
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, y, z, 0.1, 0.1, 0.0]));
    }
    for [x, y, z] in [[2.0, 50.0, 0.0], [3.0, 50.0, 0.0], [2.5, 50.0, 0.8660254037844386], [2.5, 50.816496580927726, 0.28867513459481287]] {
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [x, y, z, 0.2, 0.1, 0.0]));
    }
    for i in 0..8u32 {
        for bit in [1u32, 2, 4] {
            if i & bit == 0 {
                cmds.push(beam(i, i | bit, 1.0));
            }
        }
    }
    for (a, b) in [(8, 9), (8, 10), (8, 11), (9, 10), (9, 11), (10, 11)] {
        cmds.push(beam(a, b, 1.0));
    }
    cmds.push(beam(1, 8, 1.5));
    cmds.push(rec(CMD_ADD_SEGMENT, u32::MAX, 0, [0.0; 6]));
    cmds.push(rec(CMD_ADD_SEGMENT, 0, 0, [0.01, 1e-5, 0.0, 0.0, 0.0, 0.0]));
    for n in 0..12u32 {
        cmds.push(rec(CMD_SET_NODE_SEGMENT, n, if n < 8 { 0 } else { 1 }, [0.0; 6]));
    }
    cmds.push(rec(CMD_ADD_THRUSTER, 0, 1, [300.0, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(rec(CMD_SET_THROTTLE, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(rec(CMD_SET_SLEEPING, 1, 0, [0.0; 6]));
    let mut w = World::new();
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    for _ in 0..149 {
        step(&mut w);
    }
    assert!(w.sleep.asleep.iter().all(|&a| a == 1), "asleep before the blast");
    // Beside the cube, out of reach of the tetrahedron's nodes: the craft rule wakes it anyway.
    let cube = w.pos[0];
    let r = apply(&mut w, &[blast([cube.x - 1.0, cube.y, cube.z], 0.1, 1.2)]);
    assert!(r[0] >= 1 && r[0] < 12, "some of the cube reached: {r:?}");
    w.events.clear();
    step(&mut w);
    let mut woke = [false; 2];
    for e in &w.events {
        if e.kind == EVENT_WAKE {
            let why = if e.index == 0 { WAKE_BLAST } else { WAKE_NEIGHBOUR };
            assert_eq!(e.value, why as Real, "segment {} woken by the blast or its neighbour", e.index);
            woke[e.index as usize] = true;
        }
    }
    assert_eq!(woke, [true, true]);
    assert_eq!(w.body_count(), 0);
    // A check of the helper the host reads.
    assert!(impulse_per_area(1.0, 1.0) > 0.0);
}
