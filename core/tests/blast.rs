//! Plan 022, phases 22.1 and 22.2b: the blast command and its travelling front. Free nodes at 30
//! distances take the impulse of the frozen law (and that law is within 2% of the Kingery-Bulmash
//! source it was fitted to), each from when the front reaches it; the momentum the nodes gain is
//! the impulse the blast rows report; a node at 60 m from 100 kg is hit about a tenth of a second
//! after one at 6 m; 500 t at a kilometre gives its whole impulse over many steps, through a save
//! mid-front; the speed clip, pinned and far nodes, refused records, the event, a save between the
//! command and its step, the wake of a sleeping craft, and a blast that reaches nothing leaving
//! the world's hash as it was once its front has passed.
//! Plan 028, phase 28.9: a node of a segment flagged `SEG_BLAST_OWN_RADIUS` takes the blast by its
//! own radius, under the 5 cm footprint floor; above the floor the flag changes nothing.

use beam_core::blast::{
    arrival_time, impulse_per_area, positive_duration, scaled_arrival, scaled_impulse, share_by, BLAST_ROW, COEF, WAKE_BLAST,
    Z_ARRIVAL_FLOOR, Z_FLOOR, Z_MAX,
};
use beam_core::command::*;
use beam_core::event::{Event, EVENT_EXPLOSION, EVENT_WAKE};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::sleep::WAKE_NEIGHBOUR;
use beam_core::world::World;
use beam_core::STEP_SECONDS;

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

fn centre() -> Vec3 {
    Vec3::new(CENTRE[0], CENTRE[1], CENTRE[2])
}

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
            centre() + d * r
        })
        .collect()
}

fn free_nodes(spots: &[Vec3]) -> World {
    let mut w = World::new();
    let cmds: Vec<Command> = spots.iter().map(|p| rec(CMD_ADD_NODE, 0, 0, [p.x, p.y, p.z, 1.0 / MASS, RADIUS, 0.0])).collect();
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    w
}

/// What a run of `w` beside `calm` (the same world, no blast) until every front has passed shows.
struct Run {
    /// Per node, the step (`step_count` after it) it first moved apart from the calm world, and
    /// where it was just before that step: where the front reached it.
    first: Vec<Option<(u64, Vec3)>>,
    /// Every row of every step, in order, and the explosion events.
    rows: Vec<Vec<Real>>,
    explosions: Vec<Event>,
}

fn run_until_passed(w: &mut World, calm: &mut World) -> Run {
    let n = w.pos.len();
    let mut out = Run { first: vec![None; n], rows: Vec::new(), explosions: Vec::new() };
    loop {
        let before = w.pos.clone();
        step(w);
        step(calm);
        for i in 0..n {
            if out.first[i].is_none() && w.vel[i] != calm.vel[i] {
                out.first[i] = Some((w.step_count, before[i]));
            }
        }
        out.explosions.extend(w.events.iter().filter(|e| e.kind == EVENT_EXPLOSION).copied());
        out.rows.push(w.blast.last.clone());
        if w.blast.fronts.is_empty() {
            return out;
        }
        assert!(w.step_count < 2000, "the front passes");
    }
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

/// The front's times (phase 22.2b): the arrival time rises from zero at the centre, joins its
/// straight start without a step, and far out runs at about the speed of sound; the scene numbers
/// of the plan; and the share of a falling pressure.
#[test]
fn the_front_arrives_and_pushes_by_the_source_tables() {
    assert_eq!(scaled_arrival(0.0), 0.0);
    let mut last = 0.0;
    for k in 1..=4000 {
        let z = Z_MAX * k as Real / 4000.0;
        let t = scaled_arrival(z);
        assert!(t > last, "rises at Z {z}");
        last = t;
    }
    let below = scaled_arrival(Z_ARRIVAL_FLOOR * (1.0 - 1e-12));
    assert!((below / scaled_arrival(Z_ARRIVAL_FLOOR) - 1.0).abs() < 1e-9, "the straight start joins the table");
    // Far out the front slows to sound, 1 / 340 m/s = 2.94 ms per m/kg^(1/3).
    let slope = (scaled_arrival(30.5) - scaled_arrival(29.5)) / 1.0;
    assert!((slope / 2.94 - 1.0).abs() < 0.03, "far slope {slope} ms per m/kg^(1/3)");
    // The plan's scenes, as `scripts/fit-blast-times.mjs` prints them from the source tables.
    let near = |a: Real, b: Real| (a / b - 1.0).abs() < 1e-3;
    assert!(near(arrival_time(6.0, 100.0), 0.003475), "100 kg at 6 m: {}", arrival_time(6.0, 100.0));
    assert!(near(positive_duration(6.0, 100.0), 0.010340), "100 kg at 6 m lasts {}", positive_duration(6.0, 100.0));
    assert!(near(arrival_time(60.0, 100.0), 0.138317), "100 kg at 60 m: {}", arrival_time(60.0, 100.0));
    assert!(near(positive_duration(60.0, 100.0), 0.024129), "100 kg at 60 m lasts {}", positive_duration(60.0, 100.0));
    assert!(near(arrival_time(1000.0, 500e3), 2.292417), "500 t at 1 km: {}", arrival_time(1000.0, 500e3));
    assert!(near(positive_duration(1000.0, 500e3), 0.409168), "500 t at 1 km lasts {}", positive_duration(1000.0, 500e3));
    // A linearly falling pressure: three quarters by half its duration.
    assert_eq!(share_by(1.0, 1.0, 0.5), 0.0);
    assert!((share_by(1.25, 1.0, 0.5) - 0.75).abs() < 1e-15);
    assert_eq!(share_by(1.5, 1.0, 0.5), 1.0);
    assert_eq!(share_by(9.0, 1.0, 0.5), 1.0);
}

/// Each node's momentum change over the front's passing (against the same world stepped with no
/// blast) is the frozen law times its footprint, along the line from the centre, at where the
/// front reached it; it starts moving in the step its arrival time falls in; the sum is the last
/// row's.
#[test]
fn free_nodes_at_thirty_distances_take_the_law_and_the_row_adds_up() {
    let spots = spots();
    let mut w = free_nodes(&spots);
    let mut calm = free_nodes(&spots);
    let r = apply(&mut w, &[blast(CENTRE, YIELD, 1000.0)]);
    assert_eq!(r, vec![30], "every node within reach");
    w.events.clear();
    let run = run_until_passed(&mut w, &mut calm);
    let c = centre();
    let w3 = YIELD.cbrt();
    let area = std::f64::consts::PI * RADIUS * RADIUS;
    let mut sum = Vec3::ZERO;
    let mut worst: f64 = 0.0;
    for i in 0..spots.len() {
        let (s, at) = run.first[i].expect("every node reached");
        let dp = (w.vel[i] - calm.vel[i]) * MASS;
        let d = at - c;
        let rr = d.length();
        let want = d * (w3 * law_f64(rr / w3) * area / rr);
        worst = worst.max((dp - want).length() / want.length());
        // Against the source too: the phase's observable.
        let z = (rr / w3).max(Z_FLOOR);
        let src = w3 * source(z) * area;
        assert!((dp.length() / src - 1.0).abs() < 0.02, "node {i} at Z {z}: {} vs source {src}", dp.length());
        // It moves in the step its arrival falls in (gravity moved it a little before).
        let t = arrival_time(rr, YIELD);
        assert!(t < s as Real * STEP_SECONDS && t > (s - 1) as Real * STEP_SECONDS - 1e-3, "node {i}: arrives {t} s, first moves in step {s}");
        sum = sum + dp;
    }
    assert!(worst < 1e-8, "against the frozen law: worst {worst:e}");
    assert!(run.rows.len() > 5, "the front takes {} steps to pass", run.rows.len());
    let row = run.rows.last().unwrap();
    assert_eq!(row.len(), BLAST_ROW);
    assert_eq!(&row[0..6], &[CENTRE[0], CENTRE[1], CENTRE[2], YIELD, 1000.0, u32::MAX as Real]);
    assert_eq!((row[6], row[7]), (30.0, 0.0));
    let given = Vec3::new(row[8], row[9], row[10]);
    assert!((given - sum).length() <= 1e-9 * row[11], "row {given:?} vs nodes {sum:?}");
    assert!((row[12] / (Z_MAX * w3) - 1.0).abs() < 1e-12, "the front ends at its reach: {}", row[12]);
    assert!((row[13] - run.rows.len() as Real * STEP_SECONDS).abs() < 1e-12);
    assert_eq!(run.explosions.len(), 1, "one event a blast");
    let ev = run.explosions[0];
    assert_eq!((ev.index, ev.value, ev.step), (0, YIELD, 1));
    // The row lasts while the front does.
    step(&mut w);
    assert!(w.blast.last.is_empty());
}

/// The phase's observable: a node at 60 m from 100 kg takes its impulse about a tenth of a second
/// later than one at 6 m, within one step of the curve.
#[test]
fn a_node_at_sixty_metres_is_hit_a_tenth_of_a_second_after_one_at_six() {
    let c = centre();
    let spots = [c + Vec3::new(6.0, 0.0, 0.0), c + Vec3::new(0.0, 0.0, -60.0)];
    let mut w = free_nodes(&spots);
    let mut calm = free_nodes(&spots);
    assert_eq!(apply(&mut w, &[blast(CENTRE, 100.0, 1000.0)]), vec![2]);
    let run = run_until_passed(&mut w, &mut calm);
    let (s6, s60) = (run.first[0].unwrap().0, run.first[1].unwrap().0);
    let (t6, t60) = (arrival_time(6.0, 100.0), arrival_time(60.0, 100.0));
    assert!(t60 - t6 > 0.12 && t60 - t6 < 0.15, "the source: {} s apart", t60 - t6);
    let seen = (s60 - s6) as Real * STEP_SECONDS;
    assert!((seen - (t60 - t6)).abs() < STEP_SECONDS, "{} steps apart, {seen} s, against {} s", s60 - s6, t60 - t6);
    assert_eq!(s6, 1, "the near node in the front's first step");
    // The front's radius grows each step and is reported to the host.
    let radii: Vec<Real> = run.rows.iter().map(|r| r[12]).collect();
    let reach = Z_MAX * 100.0_f64.cbrt();
    assert!(radii.windows(2).all(|p| p[1] > p[0] || p[1] == p[0] && (p[1] / reach - 1.0).abs() < 1e-12), "the front grows to its reach: {radii:?}");
    assert!((radii[radii.len() - 1] / reach - 1.0).abs() < 1e-12);
    assert!(radii[0] > 6.0 && radii[0] < 60.0, "after one step the front is between the nodes: {}", radii[0]);
}

/// 500 t at a kilometre: the front gets there in 2.3 s and pushes for 0.4 s, over many steps; the
/// whole impulse adds up to the source's within 2%; a save in the middle of the push carries on to
/// the same hashes and rows; and the front's radius grows to its reach and stops there.
#[test]
fn five_hundred_tonnes_at_a_kilometre_push_over_many_steps_through_a_save() {
    const BIG: Real = 500e3;
    let c = centre();
    let spots = [c + Vec3::new(1000.0, 0.0, 0.0), c + Vec3::new(0.0, 0.0, 400.0)];
    let mut w = free_nodes(&spots);
    let mut calm = free_nodes(&spots);
    assert_eq!(apply(&mut w, &[blast(CENTRE, BIG, 1100.0)]), vec![2]);
    // To the middle of the far node's push.
    let mid = (arrival_time(1000.0, BIG) / STEP_SECONDS) as u64 + 10;
    let mut pushed = 0;
    let mut dv = Vec3::ZERO;
    while w.step_count < mid {
        step(&mut w);
        step(&mut calm);
        let now = w.vel[0] - calm.vel[0];
        if now != dv {
            pushed += 1;
            dv = now;
        }
    }
    assert!(!w.blast.fronts.is_empty() && pushed >= 5, "mid-push after {pushed} steps of push");
    let mut back = World::load(&w.save()).expect("load");
    let mut calm_back = World::load(&calm.save()).expect("load");
    assert_eq!(state_hash(&w), state_hash(&back));
    let run = run_until_passed(&mut w, &mut calm);
    let again = run_until_passed(&mut back, &mut calm_back);
    assert_eq!(state_hash(&w), state_hash(&back), "a save mid-front steps on to one hash");
    assert_eq!(run.rows, again.rows);
    let w3 = BIG.cbrt();
    let area = std::f64::consts::PI * RADIUS * RADIUS;
    let dp = ((w.vel[0] - calm.vel[0]) * MASS).length();
    let src = w3 * source(1000.0 / w3) * area;
    assert!((dp / src - 1.0).abs() < 0.02, "1 km: {dp} N·s against the source's {src}");
    let pushes = (positive_duration(1000.0, BIG) / STEP_SECONDS) as usize;
    assert!(pushes > 20, "a push of {pushes} steps");
    let row = run.rows.last().unwrap();
    assert_eq!(row[12], 1100.0, "the front stops at its cut-off radius");
    assert_eq!(row[6], 2.0);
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
    assert!(w.blast.fronts.is_empty() && w.blast.last.is_empty(), "a refused record changes nothing");
    assert_eq!(apply(&mut w, &[blast(CENTRE, 1.0, 3.0)]), vec![1]);
    step(&mut w);
    assert_eq!(w.vel[1], Vec3::ZERO, "pinned");
    assert_eq!(w.blast.last[7], 1.0, "one clip");
    let v = w.vel[0];
    assert!((v.x - 50.0).abs() < 0.01 && v.z == 0.0, "clipped to the max speed along +x (gravity aside): {v:?}");
    assert!(w.vel[2].x == 0.0 && w.vel[2].z == 0.0, "beyond the cut-off");
    assert!(w.blast.fronts.is_empty(), "a 3 m front from 1 kg has passed within its first step");
}

/// A save between the command and its step carries the blast: both step to one hash and one
/// event list, and on until the front has passed.
#[test]
fn a_save_between_the_command_and_its_step_keeps_the_blast() {
    let spots = spots();
    let mut w = free_nodes(&spots);
    apply(&mut w, &[blast(CENTRE, YIELD, 1000.0)]);
    let mut back = World::load(&w.save()).expect("load");
    step(&mut w);
    step(&mut back);
    assert_eq!(state_hash(&w), state_hash(&back));
    assert_eq!(w.events, back.events);
    assert_eq!(w.blast.last, back.blast.last);
    while !w.blast.fronts.is_empty() {
        step(&mut w);
        step(&mut back);
        assert_eq!(state_hash(&w), state_hash(&back));
        assert_eq!(w.blast.last, back.blast.last);
    }
    assert!(back.blast.fronts.is_empty());
}

/// A blast that reaches no node leaves the motion as it was: while its front travels it is state
/// (hashed), and once it has passed the world hashes as one with no blast.
#[test]
fn a_blast_that_reaches_nothing_hashes_as_no_blast_once_passed() {
    let spots = spots();
    let mut w = free_nodes(&spots);
    let mut calm = free_nodes(&spots);
    // 500 kg reaches 317 m; the nodes are 600 m away.
    assert_eq!(apply(&mut w, &[blast([0.0, -500.0, 0.0], 500.0, 1000.0)]), vec![0]);
    let mut live = 0;
    loop {
        step(&mut w);
        step(&mut calm);
        if w.blast.fronts.is_empty() {
            break;
        }
        live += 1;
        assert_ne!(state_hash(&w), state_hash(&calm), "a live front is state");
        assert_eq!(w.blast.last[6], 0.0);
    }
    assert!(live > 10, "the front travelled for {live} steps");
    assert_eq!(state_hash(&w), state_hash(&calm));
    assert_eq!(w.pos, calm.pos);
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

#[test]
fn a_flagged_segment_takes_the_blast_by_its_own_radius() {
    use beam_core::segment::SEG_BLAST_OWN_RADIUS;
    use beam_core::terrain::MIN_FOOTPRINT_RADIUS;
    // Four nodes 2 m from the centre along four directions: small and large, unflagged and flagged.
    let dirs = [Vec3::new(1.0, 0.0, 0.0), Vec3::new(-1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0), Vec3::new(0.0, 0.0, -1.0)];
    let radii = [0.02, 0.02, 0.08, 0.08];
    let mut cmds = vec![rec(CMD_ADD_SEGMENT, u32::MAX, SEG_BLAST_OWN_RADIUS, [0.01, 1e-5, 0.0, 0.0, 0.0, 0.0])];
    for (d, r) in dirs.iter().zip(radii) {
        let p = centre() + *d * 2.0;
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [p.x, p.y, p.z, 1.0 / MASS, r, 0.0]));
    }
    cmds.push(rec(CMD_SET_NODE_SEGMENT, 1, 0, [0.0; 6]));
    cmds.push(rec(CMD_SET_NODE_SEGMENT, 3, 0, [0.0; 6]));
    let mut w = World::new();
    assert!(!apply(&mut w, &cmds).contains(&REJECTED));
    let mut calm = World::new();
    assert!(!apply(&mut calm, &cmds).contains(&REJECTED));
    assert!(!apply(&mut w, &[blast(CENTRE, YIELD, 30.0)]).contains(&REJECTED));
    run_until_passed(&mut w, &mut calm);
    let dv: Vec<Real> = (0..4).map(|i| (w.vel[i] - calm.vel[i]).length()).collect();
    assert!(dv.iter().all(|&v| v > 0.0), "every node is pushed: {dv:?}");
    let floored = (0.02 / MIN_FOOTPRINT_RADIUS) * (0.02 / MIN_FOOTPRINT_RADIUS);
    assert!((dv[1] / dv[0] - floored).abs() < 1e-9, "the flagged small node takes (r / 5 cm)²: {dv:?}");
    assert!((dv[3] / dv[2] - 1.0).abs() < 1e-9, "above the floor the flag changes nothing: {dv:?}");
}
